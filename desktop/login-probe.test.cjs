'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLoginProbe, passwordHash, isWeakPassword } = require('./login-probe.cjs');

const PASSWORD = 'CorrectHorse1!';
const CONFIG_ENABLED = { enabled: true, sceneId: 'test-scene', prefix: 'test-prefix', region: 'cn' };

function fakeApi({ config = CONFIG_ENABLED, loginResult = { kind: 'ok', data: true }, accountResult = { kind: 'ok', data: { studentInfoId: 42 } } } = {}) {
  const calls = [];
  return {
    calls,
    api: {
      async callLoginFlow(operationId, input) {
        calls.push({ operationId, input });
        if (operationId === 'school.MemberShip.GetLoginCaptchaConfig') return { kind: 'ok', data: config };
        if (operationId === 'school.MemberShip.Login') return loginResult;
        return { kind: 'unknown_operation' };
      },
      async call(operationId, input) {
        calls.push({ operationId, input });
        if (operationId === 'school.account.get') return accountResult;
        return { kind: 'unknown_operation' };
      }
    }
  };
}

test('password hash matches the login page formula', () => {
  assert.equal(passwordHash(PASSWORD, 1700000000).hash, '7AC6ECCBAEE21252E0EA37ED2B3491D9');
  assert.equal(passwordHash(PASSWORD, 1700000000).timestamp, 1700000000);
});

test('weak-password flag follows the login page rules', () => {
  assert.equal(isWeakPassword(PASSWORD), false);
  assert.equal(isWeakPassword('short1!'), true);
  assert.equal(isWeakPassword('alllowercase'), true);
  assert.equal(isWeakPassword('lower123456'), false);
  assert.equal(isWeakPassword('CorrectHorse1!'), false);
  assert.equal(isWeakPassword('Password_123'), true);
});

test('config reports the current Aliyun human-verification setting', async () => {
  const { api, calls } = fakeApi();
  const probe = createLoginProbe({ schoolApi: api });
  const result = await probe.config();
  assert.equal(result.ok, true);
  assert.equal(result.config.enabled, true);
  assert.ok(result.lines.some(line => line.includes('开启（阿里云验证码）')));
  assert.ok(result.lines.some(line => line.includes('test-scene')));
  assert.deepEqual(calls.map(call => call.operationId), ['school.MemberShip.GetLoginCaptchaConfig']);
});

test('direct login sends the hashed password without a captcha token and verifies the session', async () => {
  const { api, calls } = fakeApi();
  const probe = createLoginProbe({ schoolApi: api });
  const result = await probe.login({ name: ' student1 ', password: PASSWORD });
  assert.equal(result.ok, true);
  assert.ok(result.lines.some(line => line.startsWith('[PASS] 直接登录请求成功')));
  assert.ok(result.lines.some(line => line.startsWith('[PASS] 当前校宝会话')));
  assert.equal(JSON.stringify(result).includes(PASSWORD), false);
  const loginCall = calls.find(call => call.operationId === 'school.MemberShip.Login');
  assert.ok(loginCall);
  assert.equal(loginCall.input.query.captcha, '');
  assert.equal(loginCall.input.body.name, 'student1');
  assert.equal(loginCall.input.body.captchaVerifyParam, '');
  assert.equal(loginCall.input.body.LanguageType, 1);
  assert.equal(loginCall.input.body.isWeekPassword, 0);
  assert.equal(loginCall.input.body.password, passwordHash(PASSWORD, loginCall.input.body.timestamp).hash);
  assert.equal(JSON.stringify(loginCall.input).includes(PASSWORD), false);
});

test('a human-verification rejection is reported clearly and suggests the official login page', async () => {
  const { api } = fakeApi({ loginResult: { kind: 'api', state: 1234567, message: '请完成人机验证后重试' } });
  const probe = createLoginProbe({ schoolApi: api });
  const result = await probe.login({ name: 'student1', password: PASSWORD });
  assert.equal(result.ok, false);
  assert.ok(result.lines.some(line => line.includes('人机验证')));
  assert.ok(result.lines.some(line => line.includes('前往认证')));
  assert.equal(JSON.stringify(result).includes(PASSWORD), false);
});

test('invalid credentials are not misreported as a human-verification failure', async () => {
  const { api } = fakeApi({ loginResult: { kind: 'api', state: 1010076, message: '账号或密码输入错误' } });
  const probe = createLoginProbe({ schoolApi: api });
  const result = await probe.login({ name: 'student1', password: 'WrongPass1!' });
  assert.equal(result.ok, false);
  assert.ok(result.lines.some(line => line.includes('不是人机验证结果')));
  assert.equal(JSON.stringify(result).includes('WrongPass1!'), false);
});

test('empty credentials are rejected before any network request', async () => {
  const { api, calls } = fakeApi();
  const probe = createLoginProbe({ schoolApi: api });
  const result = await probe.login({ name: '', password: '' });
  assert.equal(result.ok, false);
  assert.equal(result.lines[0], '[FAIL] 请输入账号和密码。');
  assert.equal(calls.length, 0);
});

test('session status distinguishes logged in from logged out', async () => {
  const inApi = fakeApi().api;
  const loggedIn = await createLoginProbe({ schoolApi: inApi }).session();
  assert.equal(loggedIn.ok, true);
  assert.match(loggedIn.lines[0], /已登录/);
  const outApi = fakeApi({ accountResult: { kind: 'auth' } }).api;
  const loggedOut = await createLoginProbe({ schoolApi: outApi }).session();
  assert.equal(loggedOut.ok, true);
  assert.match(loggedOut.lines[0], /未登录/);
});
