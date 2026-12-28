'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createUserStateStore, resolveUserKey } = require('./user-state-store.cjs');
const { createSchoolSync, currentWeekRange, safeAttachmentUrl } = require('./school-sync.cjs');

const NOW = new Date('2026-12-28T02:00:00.000Z'); // Monday 10:00 in China Standard Time
const ACCOUNT = {
  schoolId: 3, orgId: 7, studentInfoId: 42, orgUserId: 99, loginName: 'student-fixture',
  cName: '示例学生', schoolName: '示例学校'
};
const SEMESTERS = [{ id: 12, name: '2026 秋', isNow: true, startDate: '2026-09-01', endDate: '2027-01-31' }];

function fakeApi({ account = { kind: 'ok', data: ACCOUNT }, semesters = { kind: 'ok', data: SEMESTERS }, grades = { kind: 'ok', data: { studentSemesterDynamicScoreBasicDtos: [] } }, schedule = { kind: 'ok', data: [] }, list = null, detail = null } = {}) {
  const calls = [];
  const listPages = list || { 1: { kind: 'ok', data: { totalCount: 0, list: [] } } };
  const details = detail || {};
  return {
    calls,
    async call(operationId, input) {
      calls.push({ operationId, input });
      if (operationId === 'school.account.get') return account;
      if (operationId === 'school.semesters.list') return semesters;
      if (operationId === 'school.DynamicScore.GetStuSemesterDynamicScore') return grades;
      if (operationId === 'school.Schedule.ListScheduleByParent') return schedule;
      if (operationId === 'school.assignments.list') return listPages[input?.query?.pageIndex] || { kind: 'ok', data: { totalCount: 0, list: [] } };
      if (operationId === 'school.assignments.detail') return details[String(input?.query?.learningTaskId)] || { kind: 'ok', data: {} };
      return { kind: 'unknown_operation' };
    }
  };
}

async function tempRoot(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'assosar-sync-test-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  return root;
}

test('currentWeekRange uses the school China Standard Time week', () => {
  assert.deepEqual(currentWeekRange(NOW.getTime()), {
    startDate: '2026-12-28',
    endDate: '2027-01-03',
    beginTime: '2026-12-28 00:00:00',
    endTime: '2027-01-03 23:59:59'
  });
});

test('safeAttachmentUrl accepts https and root-relative URLs and rejects unsafe schemes', () => {
  assert.equal(safeAttachmentUrl('/files/a.pdf'), 'https://sendeltastudent.schoolis.cn/files/a.pdf');
  assert.equal(safeAttachmentUrl('https://cdn.example.test/b.pdf'), 'https://cdn.example.test/b.pdf');
  for (const value of ['javascript:alert(1)', 'data:text/html,x', '//evil.example/x', 'http://example.test/x', 'https://user:pass@example.test/x', '']) {
    assert.equal(safeAttachmentUrl(value), null);
  }
});

test('sync writes account, semester, schedule, assignments, attachments and api-state JSON', async (t) => {
  const root = await tempRoot(t);
  const store = createUserStateStore({ dataRoot: root });
  const list = {
    1: { kind: 'ok', data: { totalCount: 2, list: [
      { id: 101, name: '数学作业', subjectName: '数学', endTime: '2027-01-05 23:59:59', learningTaskState: 1, extra: 'keep-me' },
      { id: 102, name: '英语作文', subjectName: '英语', endTime: '2027-01-06 23:59:59', learningTaskState: 0 }
    ] } }
  };
  const detail = {
    101: { kind: 'ok', data: {
      learningTaskDocuments: [{ name: '题目.pdf', url: '/files/q.pdf' }],
      learningTaskStudentDocuments: [{ name: '附件.docx', url: 'https://cdn.example.test/a.docx' }],
      teacherCommentDocuments: []
    } },
    102: { kind: 'ok', data: {
      learningTaskDocuments: [{ name: 'bad.pdf', url: 'javascript:alert(1)' }],
      learningTaskStudentDocuments: [],
      teacherCommentDocuments: [{ name: '评语.pdf', url: 'https://cdn.example.test/comment.pdf' }]
    } }
  };
  const api = fakeApi({
    grades: { kind: 'ok', data: { studentSemesterDynamicScoreBasicDtos: [
      { subjectId: 1, subjectName: '数学', subjectScore: 91, subjectTotalScore: 100, levelString: 'A', updateDate: '2026-12-20' }
    ] } },
    schedule: { kind: 'ok', data: [{ id: 's1', name: '数学', beginTime: '2026-12-28 08:00:00', endTime: '2026-12-28 09:00:00' }] },
    list, detail
  });
  const sync = createSchoolSync({ schoolApi: api, store, now: () => NOW });
  const result = await sync.sync();
  assert.equal(result.ok, true);
  assert.ok(result.lines.some(line => line.includes('账号：已写入 account.json')));
  assert.ok(result.lines.some(line => line.includes('学期：1 个')));
  assert.ok(result.lines.some(line => line.includes('成绩：1 条')));
  assert.ok(result.lines.some(line => line.includes('课表：2026-12-28 ~ 2027-01-03，1 条')));
  assert.ok(result.lines.some(line => line.includes('作业：2 条（1 页）')));
  assert.ok(result.lines.some(line => line.includes('附件：3 个')));
  assert.equal(result.lines.join('\n').includes(ACCOUNT.loginName), false);

  const key = resolveUserKey(ACCOUNT);
  const index = await store.readIndex(key);
  assert.equal(index.schema, 'assosar.user-state/1');
  assert.equal(index.userKey, key);
  assert.equal(index.activeSemester.id, '12');
  assert.equal(index.activeSemester.name, '2026 秋');
  assert.deepEqual(Object.keys(index.modules).sort(), ['account', 'api-state', 'assignments', 'attachments', 'grades', 'offline-index', 'schedule', 'semesters']);
  assert.equal(index.lastSync.ok, true);
  assert.equal(index.identity.studentInfoId, 42);

  const account = await store.readModule(key, 'account');
  assert.equal(account.data.cName, '示例学生');
  const semesters = await store.readModule(key, 'semesters');
  assert.equal(semesters.data.currentSemesterId, '12');
  const grades = await store.readModule(key, 'grades');
  assert.equal(grades.data.items.length, 1);
  assert.equal(grades.data.items[0].subjectName, '数学');
  assert.equal(grades.data.items[0].score, 91);
  const schedule = await store.readModule(key, 'schedule');
  assert.equal(schedule.data.range.startDate, '2026-12-28');
  assert.equal(schedule.data.items[0].name, '数学');
  const assignments = await store.readModule(key, 'assignments');
  assert.equal(assignments.data.items.length, 2);
  assert.equal(assignments.data.items[0].extra, 'keep-me');
  assert.equal(assignments.data.semester.id, '12');
  const attachments = await store.readModule(key, 'attachments');
  assert.equal(attachments.data.items.length, 3);
  assert.deepEqual(attachments.data.items.map(item => item.name).sort(), ['评语.pdf', '附件.docx', '题目.pdf'].sort());
  assert.ok(attachments.data.items.some(item => item.url === 'https://cdn.example.test/comment.pdf'));
  assert.ok(attachments.data.items.some(item => item.url === 'https://sendeltastudent.schoolis.cn/files/q.pdf'));
  assert.equal(attachments.data.items.some(item => item.url.includes('javascript')), false);
  const apiState = await store.readApiState(key);
  assert.equal(apiState.operations['school.account.get'].status, 'ok');
  assert.equal(apiState.operations['school.assignments.list'].pages, 1);
  assert.equal(apiState.operations['school.Schedule.ListScheduleByParent'].lastParams.body.beginTime, '2026-12-28 00:00:00');
  const scheduleCall = api.calls.find(call => call.operationId === 'school.Schedule.ListScheduleByParent');
  assert.equal(scheduleCall.input.body.endTime, '2027-01-03 23:59:59');
});

test('sync paginates until totalCount is reached', async (t) => {
  const root = await tempRoot(t);
  const store = createUserStateStore({ dataRoot: root });
  const api = fakeApi({
    list: {
      1: { kind: 'ok', data: { totalCount: 2, list: [{ id: 1, name: 'A' }] } },
      2: { kind: 'ok', data: { totalCount: 2, list: [{ id: 2, name: 'B' }] } }
    }
  });
  const sync = createSchoolSync({ schoolApi: api, store, now: () => NOW });
  const result = await sync.sync();
  assert.equal(result.ok, true);
  const listCalls = api.calls.filter(call => call.operationId === 'school.assignments.list');
  assert.deepEqual(listCalls.map(call => call.input.query.pageIndex), [1, 2]);
  const key = resolveUserKey(ACCOUNT);
  const assignments = await store.readModule(key, 'assignments');
  assert.deepEqual(assignments.data.items.map(item => item.id), [1, 2]);
  assert.equal(assignments.data.totalCount, 2);
  assert.equal((await store.readApiState(key)).operations['school.assignments.list'].pages, 2);
});

test('an unauthenticated session stops before creating user files', async (t) => {
  const root = await tempRoot(t);
  const store = createUserStateStore({ dataRoot: root });
  const sync = createSchoolSync({ schoolApi: fakeApi({ account: { kind: 'auth' } }), store, now: () => NOW });
  const result = await sync.sync();
  assert.equal(result.ok, false);
  assert.equal(result.authRequired, true);
  assert.match(result.lines[0], /尚未登录校宝/);
  assert.deepEqual(await store.listUsers(), []);
});

test('sync fetches every assignment detail without a 200 cap and reports progress', async (t) => {
  const root = await tempRoot(t);
  const store = createUserStateStore({ dataRoot: root });
  const total = 205;
  const list = {
    1: { kind: 'ok', data: {
      totalCount: total,
      list: Array.from({ length: total }, (_, index) => ({ id: 1000 + index, name: `作业 ${index}`, subjectName: '数学' }))
    } }
  };
  const detail = Object.fromEntries(Array.from({ length: total }, (_, index) => [
    String(1000 + index),
    { kind: 'ok', data: { learningTaskDocuments: [{ name: `附件 ${index}.pdf`, url: `/files/${index}.pdf` }] } }
  ]));
  const api = fakeApi({ list, detail });
  const progress = [];
  const sync = createSchoolSync({ schoolApi: api, store, now: () => NOW, detailConcurrency: 8 });
  const result = await sync.sync({ onProgress: event => progress.push(event) });
  assert.equal(result.ok, true);
  assert.equal(api.calls.filter(call => call.operationId === 'school.assignments.detail').length, total);
  const key = resolveUserKey(ACCOUNT);
  const attachments = await store.readModule(key, 'attachments');
  assert.equal(attachments.data.items.length, total);
  assert.equal(attachments.data.processedAssignments, total);
  assert.equal(attachments.data.truncated, false);
  const offline = await store.readModule(key, 'offline-index');
  assert.equal(Object.keys(offline.data.details).length, total);
  assert.equal(offline.data.stats.selected, total);
  assert.ok(progress.some(event => event.stage === 'details' && event.total === total && event.current === total));
  assert.equal(result.lines.join('\n').includes('超过单次处理上限'), false);
  assert.match(result.lines.join('\n'), /\[PASS\] 附件：205 个/);
});

test('incremental sync skips unchanged details, refetches changed rows, and forces a periodical full verify', async (t) => {
  const root = await tempRoot(t);
  const store = createUserStateStore({ dataRoot: root });
  let now = new Date(NOW);
  const list = { 1: { kind: 'ok', data: { totalCount: 2, list: [
    { id: 101, name: '数学作业', subjectName: '数学' },
    { id: 102, name: '英语作文', subjectName: '英语' }
  ] } } };
  const detail = {
    101: { kind: 'ok', data: { learningTaskDocuments: [{ name: '题目.pdf', url: '/files/q.pdf' }] } },
    102: { kind: 'ok', data: { learningTaskDocuments: [{ name: '作文.pdf', url: '/files/e.pdf' }] } }
  };
  const api = fakeApi({ list, detail });
  const sync = createSchoolSync({
    schoolApi: api, store, now: () => now,
    rollingRevalidateBatch: 0, fullVerifyIntervalMs: 12 * 60 * 60 * 1000
  });
  const first = await sync.sync();
  assert.equal(first.ok, true);
  const key = resolveUserKey(ACCOUNT);
  assert.equal(api.calls.filter(call => call.operationId === 'school.assignments.detail').length, 2);

  api.calls.length = 0;
  now = new Date(now.getTime() + 5 * 60 * 1000);
  const second = await sync.sync();
  assert.equal(second.ok, true);
  assert.equal(api.calls.filter(call => call.operationId === 'school.assignments.detail').length, 0);
  assert.equal(second.summary.details.selected, 0);
  assert.equal(second.summary.writtenModules.includes('attachments'), false);
  assert.ok(second.summary.unchangedModules.includes('assignments'));

  list[1].data.list[0].name = '数学作业（更新）';
  api.calls.length = 0;
  now = new Date(now.getTime() + 5 * 60 * 1000);
  const third = await sync.sync();
  assert.equal(third.ok, true);
  assert.deepEqual(
    api.calls.filter(call => call.operationId === 'school.assignments.detail').map(call => call.input.query.learningTaskId),
    ['101']
  );
  assert.equal(third.summary.details.selected, 1);
  const attachments = await store.readModule(key, 'attachments');
  assert.equal(attachments.data.items.find(item => item.assignmentId === '101').assignmentName, '数学作业（更新）');

  api.calls.length = 0;
  now = new Date(now.getTime() + 12 * 60 * 60 * 1000 + 60 * 1000);
  const fourth = await sync.sync();
  assert.equal(fourth.ok, true);
  assert.equal(fourth.summary.details.fullVerify, true);
  assert.equal(api.calls.filter(call => call.operationId === 'school.assignments.detail').length, 2);
});

test('rolling revalidation catches attachment-only updates while the list keyframe is unchanged', async (t) => {
  const root = await tempRoot(t);
  const store = createUserStateStore({ dataRoot: root });
  let now = new Date(NOW);
  const list = { 1: { kind: 'ok', data: { totalCount: 2, list: [
    { id: 101, name: '数学作业', subjectName: '数学' },
    { id: 102, name: '英语作文', subjectName: '英语' }
  ] } } };
  const detail = {
    101: { kind: 'ok', data: { learningTaskDocuments: [{ name: '题目.pdf', url: '/files/q.pdf' }] } },
    102: { kind: 'ok', data: { learningTaskDocuments: [{ name: '作文.pdf', url: '/files/e.pdf' }] } }
  };
  const api = fakeApi({ list, detail });
  const sync = createSchoolSync({
    schoolApi: api, store, now: () => now,
    rollingRevalidateBatch: 2, rollingMaxAgeMs: 30 * 60 * 1000,
    fullVerifyIntervalMs: 12 * 60 * 60 * 1000
  });
  await sync.sync();
  now = new Date(now.getTime() + 45 * 60 * 1000);
  detail[102] = { kind: 'ok', data: { learningTaskDocuments: [
    { name: '作文.pdf', url: '/files/e.pdf' },
    { name: '老师补充.pdf', url: '/files/extra.pdf' }
  ] } };
  api.calls.length = 0;
  const result = await sync.sync();
  assert.equal(result.ok, true);
  assert.equal(result.summary.details.fullVerify, false);
  assert.equal(api.calls.filter(call => call.operationId === 'school.assignments.detail').length, 2);
  const key = resolveUserKey(ACCOUNT);
  const attachments = await store.readModule(key, 'attachments');
  assert.ok(attachments.data.items.some(item => item.assignmentId === '102' && item.name === '老师补充.pdf'));
});

test('a failed module is recorded while successful modules are still written', async (t) => {
  const root = await tempRoot(t);
  const store = createUserStateStore({ dataRoot: root });
  const api = fakeApi({ schedule: { kind: 'http', status: 500 } });
  const sync = createSchoolSync({ schoolApi: api, store, now: () => NOW });
  const result = await sync.sync();
  assert.equal(result.ok, false);
  assert.ok(result.lines.some(line => line.startsWith('[FAIL] 读取课表')));
  const key = resolveUserKey(ACCOUNT);
  const index = await store.readIndex(key);
  assert.equal(index.modules.schedule, undefined);
  assert.ok(index.modules.account);
  assert.ok(index.modules.assignments);
  assert.equal(index.lastSync.ok, false);
  const apiState = await store.readApiState(key);
  assert.equal(apiState.operations['school.Schedule.ListScheduleByParent'].status, 'http');
  assert.match(apiState.operations['school.Schedule.ListScheduleByParent'].lastError, /HTTP 500/);
});
