'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createUserStateService } = require('./user-state-service.cjs');

test('state service delegates sync and summarizes user indexes without raw data', async () => {
  let synced = 0;
  const store = {
    dataRoot: '/tmp/assosar-data',
    async listUsers() { return ['u-aaaaaaaaaaaaaaaaaaaaaaaa', 'u-bbbbbbbbbbbbbbbbbbbbbbbb']; },
    async readIndex(key) {
      if (key.endsWith('a')) return {
        activeSemester: { name: '2026 秋' },
        updatedAt: '2026-12-28T10:00:00.000Z',
        modules: { account: { status: 'ok' }, assignments: { status: 'ok', count: 4 } },
        lastSync: { ok: true, finishedAt: '2026-12-28T10:00:00.000Z' }
      };
      return { activeSemester: null, updatedAt: '2026-12-27T10:00:00.000Z', modules: {}, lastSync: { ok: false, finishedAt: '2026-12-27T10:00:00.000Z' } };
    }
  };
  const service = createUserStateService({ store, schoolSync: { async sync() { synced += 1; return { ok: true, lines: ['done'] }; } } });
  assert.equal(service.dataRoot, '/tmp/assosar-data');
  const result = await service.sync();
  assert.equal(synced, 1);
  assert.deepEqual(result.lines, ['done']);
  const summary = await service.summary();
  assert.equal(summary.ok, true);
  assert.match(summary.lines[0], /用户状态目录/);
  assert.match(summary.lines[1], /用户数：2/);
  assert.ok(summary.lines.some(line => line.includes('2026 秋') && line.includes('assignments:ok(4)')));
  assert.equal(summary.lines.join('\n').includes('student-fixture'), false);
});
