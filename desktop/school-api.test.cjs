'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadRegistry } = require('./registry.cjs');
const { createSchoolApi } = require('./school-api.cjs');

const registry = loadRegistry();

test('registry loads the environment, resource index and all observed API operations', () => {
  assert.equal(registry.environment.schema, 'assosar.environment/1');
  assert.equal(registry.resourceIndex.schema, 'assosar.resource-index/1');
  assert.equal(registry.resources.length, 9);
  assert.equal(registry.resource('ui.home').status, 'available');
  assert.equal(registry.resource('ui.home').manifest, '../home-widgets.json');
  assert.equal(registry.resource('plugin.market').status, 'available');
  assert.equal(registry.resource('plugin.market').manifest, '../plugin-sources.json');
  assert.equal(registry.hasCapability('plugin.host'), true);
  assert.equal(registry.resource('auth.auto-login').status, 'available');
  assert.equal(registry.resource('ui.background').status, 'available');
  assert.equal(registry.resource('ui.background').manifest, '../theme.json');
  assert.equal(registry.hasCapability('credential.store'), true);
  assert.equal(registry.hasCapability('session.auto'), true);
  assert.equal(registry.operations.length, 45);
  assert.equal(registry.findOperation('school.MemberShip.GetLoginCaptchaConfig').capability, 'session.login.flow');
  assert.ok(registry.findOperation('school.MemberShip.Login').bodyFields.includes('password'));
  assert.ok(registry.findOperation('school.MemberShip.Login').bodyFields.includes('captchaVerifyParam'));
  assert.equal(registry.hasCapability('school.read'), true);
  assert.equal(registry.hasCapability('school.write'), false);
  assert.equal(registry.hasCapability('school.read.staff'), false);
  assert.equal(registry.hasCapability('school.unknown'), false);
  assert.equal(registry.resource('github.assets').source.owner, 'RainCatStar-lit');
  assert.equal(registry.resource('ui.workbench').status, 'deferred');
  const save = registry.findOperation('school.LearningTask.Save');
  assert.equal(save.capability, 'school.write');
  assert.equal(save.method, 'POST');
  assert.equal(registry.findOperation('school.assignments.list').path, '/api/LearningTask/GetList');
  assert.equal(registry.findOperation('school.account.get').capability, 'school.read');
  assert.equal(registry.findOperation('school.Schedule.ListScheduleByParent').method, 'POST');
});

test('capability gates write and login-flow operations without calling the transport', async () => {
  let called = 0;
  const api = createSchoolApi({ registry, schoolFetch: async () => { called += 1; return new Response('{}', { status: 200 }); } });
  const write = await api.call('school.LearningTask.Save', { body: { learningTaskId: 1 } });
  assert.equal(write.kind, 'capability');
  assert.equal(write.capability, 'school.write');
  const login = await api.call('school.MemberShip.Login');
  assert.equal(login.kind, 'capability');
  assert.equal(login.capability, 'session.login.flow');
  const unknown = await api.call('school.v2.clouddisk.File.Page');
  assert.equal(unknown.kind, 'capability');
  assert.equal(unknown.capability, 'school.unknown');
  const staff = await api.call('school.v2.questionnaire.MobileQuestionaire.ListForStudent');
  assert.equal(staff.kind, 'capability');
  assert.equal(staff.capability, 'school.read.staff');
  const missing = await api.call('school.NotRegistered');
  assert.equal(missing.kind, 'unknown_operation');
  assert.equal(called, 0);
});

test('host login-flow access does not open the generic API gate', async () => {
  const requests = [];
  const api = createSchoolApi({
    registry,
    schoolFetch: async (url, init) => {
      requests.push({ url, init });
      return new Response(JSON.stringify({ state: 0, data: { enabled: true, sceneId: 'fixture', region: 'cn' } }), { status: 200 });
    }
  });
  const generic = await api.call('school.MemberShip.GetLoginCaptchaConfig');
  assert.equal(generic.kind, 'capability');
  assert.equal(requests.length, 0);
  const flow = await api.callLoginFlow('school.MemberShip.GetLoginCaptchaConfig');
  assert.equal(flow.kind, 'ok');
  assert.equal(flow.data.enabled, true);
  const notLoginFlow = await api.callLoginFlow('school.account.get');
  assert.equal(notLoginFlow.kind, 'capability');
  assert.equal(requests.length, 1);
});

test('GET operations build query strings and parse the school response envelope', async () => {
  const requests = [];
  const api = createSchoolApi({
    registry,
    schoolFetch: async (url, init) => {
      requests.push({ url, init });
      return new Response(JSON.stringify({ state: 0, data: { studentInfoId: 42 } }), { status: 200 });
    }
  });
  const result = await api.call('school.account.get');
  assert.equal(result.kind, 'ok');
  assert.equal(result.data.studentInfoId, 42);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.method, 'GET');
  assert.equal(requests[0].url, 'https://sendeltastudent.schoolis.cn/api/MemberShip/GetCurrentStudentInfo');
  const withQuery = await api.call('school.assignments.list', { query: { semesterId: 12, key: '', pageIndex: 1 } });
  assert.equal(withQuery.kind, 'ok');
  const queryUrl = new URL(requests[1].url);
  assert.equal(queryUrl.pathname, '/api/LearningTask/GetList');
  assert.equal(queryUrl.searchParams.get('semesterId'), '12');
  assert.equal(queryUrl.searchParams.get('pageIndex'), '1');
});

test('read-only POST operations accept a JSON body', async () => {
  const requests = [];
  const api = createSchoolApi({
    registry,
    schoolFetch: async (url, init) => {
      requests.push({ url, init });
      return new Response(JSON.stringify({ state: 0, data: [] }), { status: 200 });
    }
  });
  const result = await api.call('school.Schedule.ListScheduleByParent', {
    body: { beginTime: '2026-12-01 00:00:00', endTime: '2026-12-07 23:59:59' }
  });
  assert.equal(result.kind, 'ok');
  assert.equal(requests[0].init.method, 'POST');
  assert.equal(requests[0].url, 'https://sendeltastudent.schoolis.cn/api/Schedule/ListScheduleByParent');
  assert.equal(requests[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(requests[0].init.body), { beginTime: '2026-12-01 00:00:00', endTime: '2026-12-07 23:59:59' });
  const invalid = await api.call('school.account.get', { body: { a: 1 } });
  assert.equal(invalid.kind, 'invalid');
});

test('auth responses, HTML login pages and network failures are classified', async () => {
  let mode = 'redirect';
  const api = createSchoolApi({
    registry,
    schoolFetch: async () => {
      if (mode === 'throw') throw new Error('ECONNRESET');
      if (mode === 'redirect') return { status: 302, ok: false, type: 'opaqueredirect', redirected: false, text: async () => '' };
      if (mode === 'html') return new Response('<html>请先登录</html>', { status: 200 });
      if (mode === 'state') return new Response(JSON.stringify({ state: 401, msg: '未登录' }), { status: 200 });
      return new Response(JSON.stringify({ state: 0, data: [] }), { status: 200 });
    }
  });
  for (const [nextMode, expected] of [['redirect', 'auth'], ['html', 'auth'], ['state', 'auth'], ['throw', 'network']]) {
    mode = nextMode;
    const result = await api.call('school.account.get');
    assert.equal(result.kind, expected);
  }
});
