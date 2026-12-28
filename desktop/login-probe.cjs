'use strict';

const crypto = require('node:crypto');
const { describeSchoolResult } = require('./school-api.cjs');

const LOGIN_OPERATION = 'school.MemberShip.Login';
const CAPTCHA_CONFIG_OPERATION = 'school.MemberShip.GetLoginCaptchaConfig';

function md5Upper(value) {
  return crypto.createHash('md5').update(String(value), 'utf8').digest('hex').toUpperCase();
}

// Mirrors the student login page: md5(md5(password).toUpperCase() + timestamp).toUpperCase().
function passwordHash(password, timestamp = Math.floor(Date.now() / 1000)) {
  return { hash: md5Upper(md5Upper(password) + timestamp), timestamp };
}

// Mirrors the page's weak-password flag closely enough for the login payload.
// The page additionally checks a server-provided common-password list; that check is not available here.
function isWeakPassword(password) {
  const text = String(password ?? '');
  let lowercase = 0;
  let uppercase = 0;
  let number = 0;
  let symbol = 0;
  for (const character of text) {
    if (/[a-z]/.test(character)) lowercase += 1;
    else if (/[A-Z]/.test(character)) uppercase += 1;
    else if (/\d/.test(character)) number += 1;
    else if (/\W/.test(character)) symbol += 1;
  }
  const other = text.length - number - lowercase - uppercase - symbol;
  return text.length < 8 || text.length > 20 ||
    [number, lowercase || uppercase, symbol].filter(Boolean).length <= 1 || other > 0;
}

function sanitizeMessage(message) {
  return String(message ?? '')
    .replace(/\{\{\s*(?:times|minutes)\s*\}\}/g, '*')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

function configSummary(config) {
  if (!config || typeof config !== 'object') return null;
  return {
    enabled: config.enabled === true,
    sceneId: typeof config.sceneId === 'string' ? config.sceneId : '',
    prefix: typeof config.prefix === 'string' ? config.prefix : '',
    region: typeof config.region === 'string' ? config.region : ''
  };
}

function verificationLabel(config) {
  if (!config) return '未知';
  return config.enabled ? '开启（阿里云验证码）' : '未开启';
}

function createLoginProbe({ schoolApi } = {}) {
  if (!schoolApi || typeof schoolApi.call !== 'function' || typeof schoolApi.callLoginFlow !== 'function') {
    throw new TypeError('schoolApi is required');
  }

  async function config() {
    const result = await schoolApi.callLoginFlow(CAPTCHA_CONFIG_OPERATION);
    if (result.kind !== 'ok' || !result.data || typeof result.data !== 'object') {
      return { ok: false, config: null, lines: [`[FAIL] 读取人机验证配置：${describeSchoolResult(result.kind === 'ok' ? { kind: 'format', message: '配置格式异常' } : result)}`] };
    }
    const data = configSummary(result.data);
    const lines = [
      `[INFO] 人机验证配置：${verificationLabel(data)}`,
      `[INFO] 验证区域：${data.region || '未知'}${data.sceneId ? `；场景：${data.sceneId}` : ''}`
    ];
    if (data.enabled) {
      lines.push('[INFO] 官方登录页会先要求完成人机验证；不带验证 token 的直接登录预计会被拒绝。');
    } else {
      lines.push('[PASS] 当前配置未要求人机验证。');
    }
    return { ok: true, config: data, lines };
  }

  async function session() {
    const account = await schoolApi.call('school.account.get');
    if (account.kind === 'ok' && account.data && account.data.studentInfoId != null) {
      return { ok: true, lines: ['[PASS] 当前校宝会话：已登录（学生标识存在）。'] };
    }
    if (account.kind === 'auth') return { ok: true, lines: ['[WARN] 当前校宝会话：未登录。'] };
    return { ok: false, lines: [`[FAIL] 检查校宝会话：${describeSchoolResult(account)}`] };
  }

  async function login({ name, password } = {}) {
    const accountName = typeof name === 'string' ? name.trim() : '';
    const secret = typeof password === 'string' ? password : '';
    if (!accountName || !secret) return { ok: false, lines: ['[FAIL] 请输入账号和密码。'] };
    if (accountName.length > 50) return { ok: false, lines: ['[FAIL] 账号长度超过 50。'] };
    if (secret.length > 256) return { ok: false, lines: ['[FAIL] 密码长度过长。'] };

    const configResult = await config();
    const lines = ['== 直接登录测试 ==', ...configResult.lines];
    const timestamp = Math.floor(Date.now() / 1000);
    const { hash } = passwordHash(secret, timestamp);
    const body = {
      captchaVerifyParam: '',
      name: accountName,
      password: hash,
      timestamp,
      isWeekPassword: isWeakPassword(secret) ? 1 : 0,
      LanguageType: 1
    };
    const result = await schoolApi.callLoginFlow(LOGIN_OPERATION, { query: { captcha: '' }, body });
    if (result.kind === 'ok') {
      lines.push('[PASS] 直接登录请求成功（state 0）。');
      const checked = await session();
      lines.push(...checked.lines);
      return { ok: checked.ok, lines, config: configResult.config };
    }
    if (result.kind === 'api') {
      const message = sanitizeMessage(result.message);
      if ([1010076, 1010082, 1010083].includes(Number(result.state))) {
        lines.push(`[WARN] 校宝拒绝登录（state ${result.state}）：${message || '账号或密码错误'}。`);
        lines.push('[INFO] 这是账号/密码或尝试次数问题，不是人机验证结果；请确认账号密码，必要时等账号保护解除后再试。');
      } else if (/(captcha|verify|验证|人机|滑块|风险|风控|安全校验)/i.test(message)) {
        lines.push(`[WARN] 校宝要求或未通过人机验证（state ${result.state}）：${message}。`);
        lines.push('[INFO] 本次请求没有携带人机验证 token。请点击“前往认证”在官方登录页完成验证，再检查会话。');
      } else {
        lines.push(`[WARN] 直接登录未成功（state ${result.state}）：${message || '校宝返回错误'}。`);
        if (configResult.config?.enabled) lines.push('[INFO] 当前登录配置启用了人机验证；本次请求未携带验证 token。请在官方登录页完成验证后检查会话。');
      }
      return { ok: false, lines, config: configResult.config };
    }
    lines.push(`[FAIL] 直接登录请求未完成：${describeSchoolResult(result)}`);
    return { ok: false, lines, config: configResult.config };
  }

  return { config, login, session };
}

module.exports = {
  LOGIN_OPERATION,
  CAPTCHA_CONFIG_OPERATION,
  passwordHash,
  isWeakPassword,
  createLoginProbe
};
