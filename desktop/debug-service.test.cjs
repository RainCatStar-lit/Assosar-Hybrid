'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createDebugService, parseCommand, pickCurrentSemester } = require('./debug-service.cjs');
const { loadRegistry } = require('./registry.cjs');
const { createSchoolApi } = require('./school-api.cjs');

const SOURCE = { owner: 'RainCatStar-lit', repo: 'Assosar-Sendelta_Extention' };
const SITE = 'https://sendeltastudent.schoolis.cn';

function fakeResourcesClient({ release, failList = false } = {}) {
  const downloads = [];
  const client = {
    source: SOURCE,
    directoryFor: (tag) => path.join('RESOURCE_ROOT', tag),
    async listLatestRelease() {
      if (failList) throw new Error('网络不可用');
      return release || {
        repo: `${SOURCE.owner}/${SOURCE.repo}`,
        release: { tag: 'v0.9.0', name: 'Test', prerelease: false, publishedAt: '2026-12-24T00:00:00Z' },
        files: [
          { name: 'large.zip', size: 5000, digest: 'sha256:' + 'a'.repeat(64), url: 'https://github.com/x/y/releases/download/v0.9.0/large.zip' },
          { name: 'small.sha256', size: 91, digest: 'sha256:' + 'b'.repeat(64), url: 'https://github.com/x/y/releases/download/v0.9.0/small.sha256' }
        ],
        totalBytes: 5091
      };
    },
    async downloadFile({ file, version }) {
      downloads.push({ name: file.name, version });
      return { name: file.name, path: path.join('RESOURCE_ROOT', version, file.name), bytes: file.size, sha256: 'b'.repeat(64), shaVerified: true };
    }
  };
  return { client, downloads };
}

function fakeSchoolFetch(handler) {
  return async (url, options) => {
    if (handler) return handler(url, options);
    return new Response('ok', { status: 200 });
  };
}

const accountResponse = (state, data) => new Response(JSON.stringify(state === 0 ? { state: 0, data } : { state, msg: '请先登录' }), { status: 200 });

async function tempRoot(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'assosar-debug-test-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  return root;
}

function buildService({ root, client, schoolFetch, openSchool, openFolder, stateService }) {
  const registry = loadRegistry();
  const schoolApi = createSchoolApi({ registry, schoolFetch: schoolFetch || fakeSchoolFetch() });
  const service = createDebugService({
    resourcesClient: client, resourceRoot: root, schoolApi, registry, stateService,
    appInfo: { name: 'Assosar Desktop', version: '0.1.0', electron: '44.13.3', node: '24.24.0' },
    openSchool, openFolder
  });
  return { service, registry, schoolApi };
}

test('parses quoted command arguments and reports unclosed quotes', () => {
  assert.deepEqual(parseCommand('github download all'), { name: 'github', args: ['download', 'all'] });
  assert.deepEqual(parseCommand('github download "my file.zip"'), { name: 'github', args: ['download', 'my file.zip'] });
  assert.equal(parseCommand('   '), null);
  assert.throws(() => parseCommand('echo "unclosed'), /引号/);
});

test('help and status expose the debug commands, registry and resource root', async (t) => {
  const root = await tempRoot(t);
  const { client } = fakeResourcesClient();
  const { service } = buildService({ root, client });
  const help = await service.run('help');
  assert.equal(help.ok, true);
  assert.ok(help.lines.some(line => line.includes('selftest')));
  assert.ok(help.lines.some(line => line.includes('env')));
  assert.ok(help.lines.some(line => line.includes('api list')));
  const status = await service.run('status');
  assert.equal(status.ok, true);
  assert.ok(status.lines.some(line => line.includes(root)));
  assert.ok(status.lines.some(line => line.includes('环境注册表')));
  const unknown = await service.run('not-a-command');
  assert.equal(unknown.ok, false);
  assert.match(unknown.lines[0], /未知命令/);
});

test('environment, resource index and API commands reflect the registry', async (t) => {
  const root = await tempRoot(t);
  const { client } = fakeResourcesClient();
  const calls = [];
  const { service } = buildService({
    root, client,
    schoolFetch: fakeSchoolFetch(async (url, init) => {
      calls.push({ url, method: init.method });
      if (url.includes('/api/MemberShip/GetCurrentStudentInfo')) return accountResponse(0, { studentInfoId: 42 });
      return new Response('{}', { status: 404 });
    })
  });
  const env = await service.run('env');
  assert.ok(env.lines.some(line => line.includes('[OFF] school.write')));
  assert.ok(env.lines.some(line => line.includes('credential.store')));
  assert.ok(env.lines.some(line => line.includes('session.auto')));
  assert.ok(env.lines.some(line => line.includes('ui.host')));
  const index = await service.run('index');
  assert.ok(index.lines.some(line => line.includes('school.api')));
  assert.ok(index.lines.some(line => line.includes('ui.background')));
  assert.ok(index.lines.some(line => line.includes('ui.home')));
  assert.ok(index.lines.some(line => line.includes('plugin.market')));
  assert.ok(index.lines.some(line => line.includes('ui.workbench')));
  assert.ok(index.lines.some(line => line.includes('plugins.dynamic')));
  assert.ok(index.lines.some(line => line.includes('auth.auto-login')));
  assert.ok(index.lines.some(line => line.includes('API 注册表：45 个操作')));
  const list = await service.run('api list school.write');
  assert.ok(list.lines.some(line => line.includes('school.LearningTask.Save')));
  assert.ok(list.lines.some(line => line.includes('[OFF]')));
  const show = await service.run('api show school.assignments.list');
  assert.ok(show.lines.some(line => line.includes('school.LearningTask.GetList')));
  assert.ok(show.lines.some(line => line.includes('GET')));
  const ok = await service.run('api call school.account.get');
  assert.equal(ok.ok, true);
  assert.ok(ok.lines.some(line => line.includes('调用成功')));
  const before = calls.length;
  const denied = await service.run('api call school.LearningTask.Save learningTaskId=1');
  assert.equal(denied.ok, false);
  assert.ok(denied.lines.some(line => line.includes('能力未授权')));
  assert.equal(calls.length, before);
  const unknown = await service.run('api call school.NoSuch.Operation');
  assert.equal(unknown.ok, false);
  assert.match(unknown.lines[0], /未登记/);
});

test('state commands delegate to the user-state service and expose the data directory', async (t) => {
  const root = await tempRoot(t);
  const { client } = fakeResourcesClient();
  let openedDirectory = null;
  const stateService = {
    dataRoot: 'DATA_ROOT',
    async sync() { return { ok: true, lines: ['[PASS] synced'] }; },
    async summary() { return { ok: true, lines: ['DATA_ROOT users'] }; }
  };
  const { service } = buildService({
    root, client, stateService,
    openFolder: async directory => { openedDirectory = directory; return ''; }
  });
  const help = await service.run('help');
  assert.ok(help.lines.some(line => line.includes('state sync')));
  const sync = await service.run('state sync');
  assert.deepEqual(sync.lines, ['[PASS] synced']);
  const show = await service.run('state show');
  assert.deepEqual(show.lines, ['DATA_ROOT users']);
  const open = await service.run('state open');
  assert.equal(open.ok, true);
  assert.equal(openedDirectory, 'DATA_ROOT');
  const status = await service.run('status');
  assert.ok(status.lines.some(line => line.includes('用户状态目录：DATA_ROOT')));
});

test('github list and download select assets by name or all', async (t) => {
  const root = await tempRoot(t);
  const { client, downloads } = fakeResourcesClient();
  const { service } = buildService({ root, client });
  const listed = await service.run('github list');
  assert.equal(listed.ok, true);
  assert.ok(listed.lines.some(line => line.includes('large.zip')));
  assert.ok(listed.lines.some(line => line.includes('small.sha256')));
  const one = await service.run('github download SMALL.SHA256');
  assert.equal(one.ok, true);
  assert.deepEqual(downloads.map(item => item.name), ['small.sha256']);
  const all = await service.run('github download all');
  assert.equal(all.ok, true);
  assert.deepEqual(downloads, [
    { name: 'small.sha256', version: 'v0.9.0' },
    { name: 'large.zip', version: 'v0.9.0' },
    { name: 'small.sha256', version: 'v0.9.0' }
  ]);
  const missing = await service.run('github download missing.zip');
  assert.equal(missing.ok, false);
  assert.match(missing.lines[0], /未找到指定文件/);
});

test('selftest reports an unauthenticated school session as a warning, not a failure', async (t) => {
  const root = await tempRoot(t);
  const { client } = fakeResourcesClient();
  const calls = [];
  const { service } = buildService({
    root, client,
    schoolFetch: fakeSchoolFetch(async (url) => {
      calls.push(url);
      if (url === `${SITE}/`) return new Response('<html>login</html>', { status: 200 });
      if (url.includes('/api/')) return accountResponse(401);
      return new Response('{}', { status: 200 });
    })
  });
  const result = await service.run('selftest');
  assert.equal(result.ok, true);
  assert.deepEqual(result.summary, { pass: 4, warn: 1, fail: 0 });
  assert.ok(result.lines.some(line => line.startsWith('[WARN] 校宝登录会话')));
  assert.ok(calls.every(url => url.startsWith(SITE)));
  const school = await service.run('school status');
  assert.equal(school.ok, true);
  assert.ok(school.lines.some(line => line.startsWith('[WARN] 校宝登录会话')));
  const semesters = await service.run('school semesters');
  assert.equal(semesters.ok, true);
  assert.match(semesters.lines[0], /尚未登录/);
});

test('selftest reads semester and assignment summaries through registry operations', async (t) => {
  const root = await tempRoot(t);
  const { client } = fakeResourcesClient();
  const urls = [];
  const { service } = buildService({
    root, client,
    schoolFetch: fakeSchoolFetch(async (url) => {
      urls.push(url);
      if (url === `${SITE}/`) return new Response('<html>ok</html>', { status: 200 });
      if (url.includes('/api/MemberShip/GetCurrentStudentInfo')) return accountResponse(0, { studentInfoId: 42 });
      if (url.includes('/api/School/GetSchoolSemesters')) {
        return accountResponse(0, [{ id: 12, name: '2026 秋', isNow: true, startDate: '2026-09-01', endDate: '2027-01-31' }]);
      }
      if (url.includes('/api/LearningTask/GetList')) return accountResponse(0, { totalCount: 7, list: [{ id: 1 }] });
      return new Response('{}', { status: 404 });
    })
  });
  const result = await service.run('selftest all');
  assert.equal(result.ok, true);
  assert.deepEqual(result.summary, { pass: 7, warn: 0, fail: 0 });
  assert.ok(result.lines.some(line => line.startsWith('[PASS] 校宝学期接口')));
  assert.ok(result.lines.some(line => line.startsWith('[PASS] 校宝作业列表接口')));
  const assignmentCall = urls.find(url => url.includes('/api/LearningTask/GetList'));
  assert.ok(assignmentCall);
  const query = new URL(assignmentCall).searchParams;
  assert.equal(query.get('semesterId'), '12');
  assert.equal(query.get('pageSize'), '1');
  assert.equal(query.get('beginTime'), '2026-09-01');
});

test('selftest marks an unreachable school site as a failure', async (t) => {
  const root = await tempRoot(t);
  const { client } = fakeResourcesClient();
  const { service } = buildService({
    root, client,
    schoolFetch: fakeSchoolFetch(async () => { throw new Error('ECONNREFUSED'); })
  });
  const result = await service.run('selftest all');
  assert.equal(result.ok, false);
  assert.deepEqual(result.summary, { pass: 3, warn: 1, fail: 1 });
  assert.ok(result.lines.some(line => line.startsWith('[FAIL] 校宝官网首页可达')));
});

test('selftest marks a GitHub list failure as a failure', async (t) => {
  const root = await tempRoot(t);
  const { client } = fakeResourcesClient({ failList: true });
  const { service } = buildService({
    root, client,
    schoolFetch: fakeSchoolFetch(async (url) => {
      if (url === `${SITE}/`) return new Response('<html>ok</html>', { status: 200 });
      if (url.includes('/api/')) return accountResponse(401);
      return new Response('{}', { status: 200 });
    })
  });
  const result = await service.run('selftest github');
  assert.equal(result.ok, false);
  assert.equal(result.summary.fail, 1);
  assert.ok(result.lines.some(line => line.startsWith('[FAIL] GitHub Release 列表可读')));
});

test('login and open commands call their host actions', async (t) => {
  const root = await tempRoot(t);
  const { client } = fakeResourcesClient();
  let openedSchool = 0;
  let openedFolder = null;
  const { service } = buildService({
    root, client,
    openSchool: () => { openedSchool += 1; },
    openFolder: async (directory) => { openedFolder = directory; return ''; }
  });
  const login = await service.run('login');
  assert.equal(login.ok, true);
  assert.equal(openedSchool, 1);
  const open = await service.run('open');
  assert.equal(open.ok, true);
  assert.equal(openedFolder, root);
  const resources = await service.run('resources');
  assert.ok(resources.lines[0].includes(root));
});

test('pickCurrentSemester prefers isNow and falls back to the date range', () => {
  const list = [
    { id: 1, name: 'old', startDate: '2026-01-01', endDate: '2026-06-30' },
    { id: 2, name: 'current', startDate: '2026-09-01', endDate: '2027-01-31', isNow: true }
  ];
  assert.equal(pickCurrentSemester(list, Date.parse('2026-12-24T00:00:00Z')).id, '2');
  assert.equal(pickCurrentSemester([{ id: 3, name: 'date', startDate: '2026-12-01', endDate: '2026-12-31' }], Date.parse('2026-12-24T00:00:00Z')).id, '3');
  assert.equal(pickCurrentSemester([], Date.now()), null);
});
