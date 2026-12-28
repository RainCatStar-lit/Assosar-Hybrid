'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createUserStateStore, resolveUserKey, INDEX_SCHEMA, MODULE_SCHEMA, API_STATE_SCHEMA } = require('./user-state-store.cjs');

async function tempRoot(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'assosar-state-test-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  return root;
}

test('resolveUserKey is stable, based on identity IDs, and hides them in the directory name', () => {
  const account = { studentInfoId: 42, orgId: 7, schoolId: 3, orgUserId: 99, loginName: 'student@example.test' };
  const key = resolveUserKey(account);
  assert.match(key, /^u-[0-9a-f]{24}$/);
  assert.equal(key, resolveUserKey({ ...account, loginName: 'changed' }));
  assert.notEqual(key, resolveUserKey({ ...account, studentInfoId: 43 }));
  assert.equal(key.includes('student'), false);
  assert.equal(key.includes('42'), false);
  assert.throws(() => resolveUserKey({}), /稳定用户标识/);
  assert.match(resolveUserKey({ loginName: 'someone' }), /^u-[0-9a-f]{24}$/);
});

test('store writes and reads per-user modules and index with the agreed schemas', async (t) => {
  const root = await tempRoot(t);
  const store = createUserStateStore({ dataRoot: root });
  const key = resolveUserKey({ studentInfoId: 42, orgId: 7, schoolId: 3 });
  const index = {
    identity: { studentInfoId: 42, orgId: 7, schoolId: 3 },
    activeSemester: { id: '12', name: '2026 秋', begin: '2026-09-01', end: '2027-01-31' },
    modules: {}
  };
  const writtenIndex = await store.writeIndex(key, index);
  assert.equal(writtenIndex.schema, INDEX_SCHEMA);
  assert.equal(writtenIndex.userKey, key);

  await store.writeModule(key, 'account', { data: { studentInfoId: 42 }, meta: { updatedAt: '2026-12-28T00:00:00.000Z', status: 'ok' } });
  await store.writeModule(key, 'assignments', { data: { items: [] }, meta: { updatedAt: '2026-12-28T00:00:00.000Z', source: 'school.assignments.list' } });
  await store.writeApiState(key, { 'school.account.get': { status: 'ok' } }, { updatedAt: '2026-12-28T00:00:00.000Z' });

  const account = await store.readModule(key, 'account');
  assert.equal(account.schema, MODULE_SCHEMA);
  assert.equal(account.module, 'account');
  assert.equal(account.data.studentInfoId, 42);
  const indexOnDisk = await store.readIndex(key);
  assert.equal(indexOnDisk.activeSemester.id, '12');
  const apiState = await store.readApiState(key);
  assert.equal(apiState.schema, API_STATE_SCHEMA);
  assert.equal(apiState.operations['school.account.get'].status, 'ok');
  assert.deepEqual(await store.listUsers(), [key]);
  assert.equal(await store.readIndex(resolveUserKey({ studentInfoId: 43 })), null);
});

test('store rejects unsafe user keys and module names', async (t) => {
  const root = await tempRoot(t);
  const store = createUserStateStore({ dataRoot: root });
  const key = resolveUserKey({ studentInfoId: 42 });
  assert.throws(() => store.userDirectory('../escape'), /用户状态键无效/);
  await assert.rejects(() => store.readModule(key, '../../escape'), /模块名无效/);
});

test('atomic writes leave no temporary files behind', async (t) => {
  const root = await tempRoot(t);
  const store = createUserStateStore({ dataRoot: root });
  const key = resolveUserKey({ studentInfoId: 42 });
  await store.writeIndex(key, { modules: {} });
  await store.writeModule(key, 'account', { data: { ok: true }, meta: {} });
  const files = await fsp.readdir(store.userDirectory(key));
  assert.deepEqual(files.sort(), ['account.json', 'state.json']);
});
