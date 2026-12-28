'use strict';

const SCHOOL_LOGIN_HINT = /(?:请\s*(?:先|重新)?\s*登[录陆]|未\s*登[录陆]|登[录陆].{0,12}(?:失效|过期|超时)|会话.{0,12}(?:失效|过期|超时)|\b(?:unauthori[sz]ed|unauthenticated|not logged in|session expired|login required|sign[ -]?in|log[ -]?in)\b)/i;

function describeSchoolResult(result) {
  switch (result?.kind) {
    case 'auth': return '需要登录校宝';
    case 'network': return `网络失败：${result.message || '无法连接'}`;
    case 'http': return `HTTP ${result.status}`;
    case 'api': return `校宝状态 ${result.state}：${result.message || '请求被拒绝'}`;
    case 'format': return result.message || '响应格式异常';
    case 'capability': return `能力未授权：${result.capability}（${result.message || 'disabled'}）`;
    case 'unknown_operation': return result.message || '接口未登记';
    case 'invalid': return result.message || '请求参数无效';
    default: return '未知结果';
  }
}

function createSchoolApi({ registry, schoolFetch } = {}) {
  if (!registry || typeof registry.findOperation !== 'function' || typeof registry.capability !== 'function') {
    throw new TypeError('registry is required');
  }
  if (typeof schoolFetch !== 'function') throw new TypeError('schoolFetch is required');

  async function execute(operation, input = {}) {
    const query = input?.query;
    if (query !== undefined && (typeof query !== 'object' || query === null || Array.isArray(query))) {
      return { kind: 'invalid', message: 'query 必须是键值对象' };
    }
    const body = input?.body;
    if (operation.method === 'GET' && body !== undefined) {
      return { kind: 'invalid', message: 'GET 接口不接受请求体' };
    }
    if (body !== undefined && typeof body !== 'string' && (typeof body !== 'object' || body === null)) {
      return { kind: 'invalid', message: '请求体必须是对象或字符串' };
    }

    const url = new URL(operation.path, operation.baseUrl);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
      }
    }
    const init = { method: operation.method, headers: { Accept: 'application/json' } };
    if (body !== undefined) {
      init.body = typeof body === 'string' ? body : JSON.stringify(body);
      init.headers['Content-Type'] = 'application/json';
    }

    let response;
    try {
      response = await schoolFetch(url.href, init);
    } catch (error) {
      return { kind: 'network', message: error?.message || '无法连接校宝' };
    }
    if (!response) return { kind: 'network', message: '没有响应' };
    if (response.status === 401 || response.status === 403 || response.type === 'opaqueredirect' ||
        response.redirected || (response.status >= 300 && response.status < 400)) {
      return { kind: 'auth' };
    }
    if (!response.ok) return { kind: 'http', status: response.status };
    let raw;
    try {
      raw = await response.text();
    } catch (error) {
      return { kind: 'network', message: error?.message || '读取响应失败' };
    }
    let result;
    try {
      result = JSON.parse(raw);
    } catch {
      if (SCHOOL_LOGIN_HINT.test(raw.slice(0, 4096)) || /\btype\s*=\s*["']?password\b/i.test(raw.slice(0, 4096))) {
        return { kind: 'auth' };
      }
      return { kind: 'format', message: '响应不是 JSON' };
    }
    if (!result || typeof result !== 'object' || Array.isArray(result)) return { kind: 'format', message: '响应结构无法识别' };
    if ([401, '401', 403, '403'].includes(result.state)) return { kind: 'auth' };
    if (result.state !== 0 && result.state !== '0') {
      const message = [result.msgCN, result.msg, result.msgEN].filter(Boolean).join(' ');
      if (SCHOOL_LOGIN_HINT.test(message)) return { kind: 'auth' };
      return { kind: 'api', state: result.state, message: message || '校宝返回了错误状态' };
    }
    return {
      kind: 'ok',
      data: result.data,
      operation: { id: operation.id, method: operation.method, path: operation.path, capability: operation.capability }
    };
  }

  async function call(operationId, input = {}) {
    const operation = registry.findOperation(operationId);
    if (!operation) return { kind: 'unknown_operation', message: `未登记的接口：${operationId}` };
    const capability = registry.capability(operation.capability);
    if (!capability || capability.enabled !== true) {
      return {
        kind: 'capability',
        capability: operation.capability,
        message: capability?.description || '该能力未在环境注册表中启用'
      };
    }
    return execute(operation, input);
  }

  async function callLoginFlow(operationId, input = {}) {
    const operation = registry.findOperation(operationId);
    if (!operation) return { kind: 'unknown_operation', message: `未登记的接口：${operationId}` };
    if (operation.capability !== 'session.login.flow') {
      return { kind: 'capability', capability: operation.capability, message: '该操作不属于宿主登录流程' };
    }
    return execute(operation, input);
  }

  async function checkPage() {
    const service = registry.service('school.session');
    const baseUrl = service?.baseUrl;
    if (!baseUrl) return { ok: false, detail: '环境注册表没有配置 school.session.baseUrl' };
    try {
      const response = await schoolFetch(`${baseUrl}/`, { method: 'GET', headers: { Accept: 'text/html' } });
      if (!response) return { ok: false, detail: '没有响应' };
      if (response.status >= 500) return { ok: false, detail: `HTTP ${response.status}` };
      return { ok: true, detail: response.status ? `HTTP ${response.status}` : '已重定向' };
    } catch (error) {
      return { ok: false, detail: error?.message || '连接失败' };
    }
  }

  return { call, callLoginFlow, checkPage, registry };
}

module.exports = { SCHOOL_LOGIN_HINT, describeSchoolResult, createSchoolApi };
