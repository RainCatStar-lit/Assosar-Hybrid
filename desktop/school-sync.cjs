'use strict';

const crypto = require('node:crypto');
const { describeSchoolResult } = require('./school-api.cjs');

const ASSIGNMENT_PAGE_SIZE = 500;
const MAX_ASSIGNMENT_PAGES = 20;
const DETAIL_CONCURRENCY = 4;
const OFFLINE_INDEX_MODULE = 'offline-index';
const OFFLINE_INDEX_VERSION = 1;
const DETAIL_FULL_VERIFY_MS = 12 * 60 * 60 * 1000;
const DETAIL_ROLLING_BATCH = 24;
const DETAIL_ROLLING_MAX_AGE_MS = 30 * 60 * 1000;
const DAY = 86400000;
const CST = 8 * 3600000;
const DEFAULT_SITE_BASE = 'https://sendeltastudent.schoolis.cn';
const ATTACHMENT_FIELDS = [
  ['learningTaskDocuments', '任务附件'],
  ['learningTaskStudentDocuments', '学生附件'],
  ['teacherCommentDocuments', '教师评语附件']
];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isPlainObject(value)) {
    const result = {};
    for (const key of Object.keys(value).sort()) result[key] = canonicalize(value[key]);
    return result;
  }
  return value;
}

function hashValue(value) {
  const text = JSON.stringify(canonicalize(value));
  return crypto.createHash('sha256').update(text === undefined ? 'undefined' : text, 'utf8').digest('hex');
}

function dateOnly(value) {
  const text = typeof value === 'string' ? value : '';
  const day = text.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  const time = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day ? day : '';
}

function pickCurrentSemester(semesters, nowMs) {
  if (!Array.isArray(semesters)) return null;
  const today = new Date(nowMs + CST).toISOString().slice(0, 10);
  const current = semesters.find(item => item?.isNow === true || item?.isNow === 1) ?? semesters.find(item => {
    const begin = dateOnly(item?.startDate);
    const end = dateOnly(item?.endDate);
    return begin && end && begin <= today && today <= end;
  });
  if (!current) return null;
  const id = current.id === undefined || current.id === null ? '' : String(current.id);
  const begin = dateOnly(current.startDate);
  const end = dateOnly(current.endDate);
  if (!id || !begin || !end) return null;
  return { id, name: typeof current.name === 'string' ? current.name : '', begin, end };
}

function currentWeekRange(nowMs) {
  const local = new Date(nowMs + CST);
  const day = local.getUTCDay();
  const daysFromMonday = (day + 6) % 7;
  const start = Math.floor((nowMs + CST) / DAY) * DAY - CST - daysFromMonday * DAY;
  const endExclusive = start + 7 * DAY;
  const startDate = new Date(start + CST).toISOString().slice(0, 10);
  const endDate = new Date(endExclusive - 1 + CST).toISOString().slice(0, 10);
  return { startDate, endDate, beginTime: `${startDate} 00:00:00`, endTime: `${endDate} 23:59:59` };
}

function safeAttachmentUrl(value, baseUrl = DEFAULT_SITE_BASE) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f\\]/.test(value)) return null;
  const raw = value.trim();
  if (!/^https:\/\//i.test(raw) && !/^\/(?!\/)/.test(raw)) return null;
  try {
    const url = new URL(raw, baseUrl);
    return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function parseTotal(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function identityFromAccount(account) {
  const pick = key => account?.[key] === undefined || account?.[key] === null ? null : account[key];
  return {
    schoolId: pick('schoolId'),
    orgId: pick('orgId'),
    studentInfoId: pick('studentInfoId'),
    orgUserId: pick('orgUserId')
  };
}

function extractAttachments(item, detail, siteBase) {
  const attachments = [];
  const seen = new Set();
  const assignmentId = String(item.id);
  const assignmentName = typeof item.name === 'string' ? item.name : '';
  const subjectName = typeof item.subjectName === 'string' ? item.subjectName : '';
  for (const [field, kind] of ATTACHMENT_FIELDS) {
    const documents = detail[field];
    if (!Array.isArray(documents)) continue;
    for (const document of documents) {
      if (!document || typeof document !== 'object') continue;
      const url = safeAttachmentUrl(document.url, siteBase);
      if (!url) continue;
      const name = typeof document.name === 'string' && document.name.trim() ? document.name.trim() : '未命名附件';
      const dedupeKey = `${kind}|${url}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      attachments.push({ assignmentId, assignmentName, subjectName, kind, name, url });
    }
  }
  return attachments;
}

function sortAttachments(items) {
  return items.sort((left, right) =>
    left.assignmentId.localeCompare(right.assignmentId) ||
    left.kind.localeCompare(right.kind) ||
    left.name.localeCompare(right.name) ||
    left.url.localeCompare(right.url));
}

function createSchoolSync({
  schoolApi,
  store,
  now = () => new Date(),
  siteBase = DEFAULT_SITE_BASE,
  pageSize = ASSIGNMENT_PAGE_SIZE,
  maxPages = MAX_ASSIGNMENT_PAGES,
  detailConcurrency = DETAIL_CONCURRENCY,
  fullVerifyIntervalMs = DETAIL_FULL_VERIFY_MS,
  rollingRevalidateBatch = DETAIL_ROLLING_BATCH,
  rollingMaxAgeMs = DETAIL_ROLLING_MAX_AGE_MS
} = {}) {
  if (!schoolApi || typeof schoolApi.call !== 'function') throw new TypeError('schoolApi is required');
  if (!store || typeof store.resolveUserKey !== 'function' || typeof store.writeModule !== 'function') {
    throw new TypeError('user state store is required');
  }

  const stamp = () => {
    const value = now();
    return (value instanceof Date ? value : new Date(value)).toISOString();
  };

  async function sync(options = {}) {
    const { onProgress = null, full: forceFull = false } = isPlainObject(options) ? options : {};
    const startedAt = stamp();
    const nowMs = (() => {
      const value = now();
      return (value instanceof Date ? value : new Date(value)).getTime();
    })();
    const lines = [];
    const operations = {};
    const errors = [];
    const writtenModules = [];
    const unchangedModules = [];
    let ok = true;

    const report = progress => {
      if (typeof onProgress !== 'function') return;
      try {
        onProgress({ ...progress, at: stamp() });
      } catch {
        // A renderer progress callback must never break persistence.
      }
    };
    const markFailure = (label, result) => {
      ok = false;
      const message = describeSchoolResult(result);
      errors.push({ label, message });
      lines.push(`[FAIL] ${label}：${message}`);
    };
    const markWarning = (label, message) => {
      ok = false;
      errors.push({ label, message });
      lines.push(`[WARN] ${label}：${message}`);
    };

    async function callRead(operationId, input) {
      const operation = operations[operationId] || (operations[operationId] = {
        lastAttemptAt: null, lastSuccessAt: null, status: 'pending', lastError: null
      });
      operation.lastAttemptAt = stamp();
      if (input !== undefined) operation.lastParams = input;
      let result;
      try {
        result = await schoolApi.call(operationId, input);
      } catch (error) {
        result = { kind: 'network', message: error?.message || '调用失败' };
      }
      if (result.kind === 'ok') {
        operation.lastSuccessAt = stamp();
        operation.status = 'ok';
        operation.lastError = null;
      } else {
        operation.status = result.kind;
        operation.lastError = describeSchoolResult(result);
      }
      return result;
    }

    report({ stage: 'prepare', label: '读取账号、学期、成绩与课表', percent: 3 });
    const account = await callRead('school.account.get');
    if (account.kind === 'auth') {
      return {
        ok: false,
        authRequired: true,
        lines: ['[WARN] 尚未登录校宝，无法同步用户状态。先完成「前往认证」登录。'],
        summary: { authRequired: true, operations }
      };
    }
    if (account.kind !== 'ok' || !isPlainObject(account.data)) {
      const result = account.kind === 'ok' ? { kind: 'format', message: '账号数据结构异常' } : account;
      return {
        ok: false,
        lines: [`[FAIL] 读取账号：${describeSchoolResult(result)}`],
        summary: { operations }
      };
    }
    let userKey;
    try {
      userKey = store.resolveUserKey(account.data);
    } catch (error) {
      return {
        ok: false,
        lines: [`[FAIL] 无法确定用户身份：${error?.message || '缺少账号标识'}`],
        summary: { operations }
      };
    }

    const existing = await store.readIndex(userKey).catch(() => null);
    const index = {
      userKey,
      identity: identityFromAccount(account.data),
      updatedAt: startedAt,
      activeSemester: existing?.activeSemester || null,
      modules: { ...(existing?.modules || {}) },
      lastSync: null
    };
    const saveModule = async (name, data, meta) => {
      const hash = hashValue(data);
      const previous = index.modules[name];
      if (previous && previous.hash === hash && previous.status === meta.status) {
        unchangedModules.push(name);
        return 'unchanged';
      }
      try {
        await store.writeModule(userKey, name, { data, meta });
        index.modules[name] = {
          file: `${name}.json`,
          updatedAt: meta.updatedAt,
          source: meta.source,
          status: meta.status,
          hash,
          ...(meta.count !== undefined ? { count: meta.count } : {}),
          ...(meta.pages !== undefined ? { pages: meta.pages } : {})
        };
        writtenModules.push(name);
        return 'written';
      } catch (error) {
        markFailure(`写入 ${name}.json`, { kind: 'format', message: error?.message || '写入失败' });
        return null;
      }
    };
    const moduleLine = (label, status, writtenText) => {
      if (status === 'written') lines.push(writtenText);
      else if (status === 'unchanged') lines.push(`[INFO] ${label}：无变化`);
    };

    const accountStatus = await saveModule('account', account.data, {
      updatedAt: stamp(), source: 'school.account.get', status: 'ok'
    });
    moduleLine('账号', accountStatus, '[PASS] 账号：已写入 account.json');

    let currentSemester = null;
    const semesters = await callRead('school.semesters.list');
    if (semesters.kind === 'ok' && Array.isArray(semesters.data)) {
      currentSemester = pickCurrentSemester(semesters.data, nowMs);
      const semestersStatus = await saveModule('semesters', {
        semesters: semesters.data,
        currentSemesterId: currentSemester?.id || null
      }, {
        updatedAt: stamp(), source: 'school.semesters.list', status: 'ok', count: semesters.data.length
      });
      if (currentSemester) {
        if (semestersStatus !== null) {
          index.activeSemester = currentSemester;
          moduleLine('学期', semestersStatus, `[PASS] 学期：${semesters.data.length} 个；当前学期已识别`);
        }
      } else {
        markWarning('学期', `${semesters.data.length} 个学期，但未识别当前学期`);
      }
    } else {
      markFailure('读取学期', semesters.kind === 'ok' ? { kind: 'format', message: '学期列表格式异常' } : semesters);
    }

    if (currentSemester) {
      const grades = await callRead('school.DynamicScore.GetStuSemesterDynamicScore', {
        query: { semesterId: currentSemester.id }
      });
      const rawRows = grades.kind === 'ok' && isPlainObject(grades.data)
        ? (Array.isArray(grades.data.studentSemesterDynamicScoreBasicDtos)
          ? grades.data.studentSemesterDynamicScoreBasicDtos
          : (Array.isArray(grades.data.list) ? grades.data.list : null))
        : null;
      if (grades.kind === 'ok' && rawRows) {
        const items = rawRows.map((row, index) => {
          const pick = (...values) => values.find(value => typeof value === 'string' && value.trim()) || '';
          return {
            id: row?.id !== undefined && row?.id !== null ? String(row.id) : String(row?.subjectId ?? index),
            subjectName: pick(row?.subjectName, row?.subjectEName, row?.className, row?.classEName) || '未命名科目',
            score: row?.subjectScore ?? null,
            totalScore: row?.subjectTotalScore ?? null,
            level: pick(row?.levelString),
            updated: pick(row?.updateDate),
            raw: row
          };
        });
        const gradesStatus = await saveModule('grades', { semester: currentSemester, items, raw: grades.data }, {
          updatedAt: stamp(), source: 'school.DynamicScore.GetStuSemesterDynamicScore', status: 'ok', count: items.length
        });
        moduleLine('成绩', gradesStatus, `[PASS] 成绩：${items.length} 条`);
      } else {
        markFailure('读取成绩', grades.kind === 'ok' ? { kind: 'format', message: '成绩数据结构异常' } : grades);
      }
    } else {
      lines.push('[WARN] 成绩：跳过（当前学期未识别）');
    }

    const week = currentWeekRange(nowMs);
    const schedule = await callRead('school.Schedule.ListScheduleByParent', {
      body: { beginTime: week.beginTime, endTime: week.endTime }
    });
    if (schedule.kind === 'ok' && Array.isArray(schedule.data)) {
      const scheduleStatus = await saveModule('schedule', { range: week, items: schedule.data }, {
        updatedAt: stamp(), source: 'school.Schedule.ListScheduleByParent', status: 'ok', count: schedule.data.length
      });
      moduleLine('课表', scheduleStatus, `[PASS] 课表：${week.startDate} ~ ${week.endDate}，${schedule.data.length} 条`);
    } else {
      markFailure('读取课表', schedule.kind === 'ok' ? { kind: 'format', message: '课表数据格式异常' } : schedule);
    }

    report({ stage: 'list', label: '读取作业列表', percent: 8 });
    let assignmentItems = [];
    let assignmentsComplete = false;
    if (!currentSemester) {
      lines.push('[WARN] 作业/附件：跳过（当前学期未识别）');
    } else {
      const seen = new Set();
      let totalCount = null;
      let pages = 0;
      let failure = null;
      for (let page = 1; page <= maxPages; page += 1) {
        const params = {
          semesterId: currentSemester.id, subjectId: 'null', typeId: 'null', key: '',
          beginTime: currentSemester.begin, endTime: currentSemester.end, mode: 'null',
          pageIndex: page, pageSize
        };
        const result = await callRead('school.assignments.list', { query: params });
        const operation = operations['school.assignments.list'];
        operation.lastParams = params;
        if (result.kind !== 'ok' || !isPlainObject(result.data) || !Array.isArray(result.data.list)) {
          failure = result.kind === 'ok' ? { kind: 'format', message: '作业列表格式异常' } : result;
          break;
        }
        pages += 1;
        if (result.data.totalCount !== undefined && result.data.totalCount !== null) {
          const parsed = parseTotal(result.data.totalCount);
          if (parsed === null) {
            failure = { kind: 'format', message: '作业总数格式异常' };
            break;
          }
          totalCount = parsed;
        }
        const before = assignmentItems.length;
        for (const row of result.data.list) {
          const id = row && row.id !== undefined && row.id !== null ? String(row.id) : '';
          if (!id || seen.has(id)) continue;
          seen.add(id);
          assignmentItems.push(row);
        }
        operation.pages = pages;
        operation.totalCount = totalCount;
        operation.itemCount = assignmentItems.length;
        if (totalCount !== null) {
          if (assignmentItems.length >= totalCount) {
            assignmentsComplete = true;
            break;
          }
          if (assignmentItems.length > totalCount || assignmentItems.length === before) {
            failure = { kind: 'format', message: '作业列表分页没有推进' };
            break;
          }
        } else if (result.data.list.length < pageSize) {
          assignmentsComplete = true;
          break;
        } else if (assignmentItems.length === before) {
          failure = { kind: 'format', message: '作业列表分页没有推进' };
          break;
        }
      }
      if (!assignmentsComplete && !failure) failure = { kind: 'format', message: `作业列表超过 ${maxPages} 页仍未读完` };
      if (failure) {
        const operation = operations['school.assignments.list'];
        operation.pages = pages;
        operation.totalCount = totalCount;
        operation.itemCount = assignmentItems.length;
        operation.status = failure.kind;
        operation.lastError = describeSchoolResult(failure);
        markFailure('读取作业列表', failure);
        assignmentItems = [];
      } else {
        const assignmentsStatus = await saveModule('assignments', {
          semester: currentSemester,
          items: assignmentItems,
          totalCount: totalCount ?? assignmentItems.length
        }, {
          updatedAt: stamp(), source: 'school.assignments.list', status: 'ok',
          count: assignmentItems.length, pages
        });
        moduleLine('作业', assignmentsStatus, `[PASS] 作业：${assignmentItems.length} 条（${pages} 页）`);
      }
    }

    let detailsSummary = { total: 0, selected: 0, skipped: 0, succeeded: 0, failed: 0, fullVerify: false, mode: 'skipped' };
    if (assignmentsComplete) {
      const previousOfflineDocument = await store.readModule(userKey, OFFLINE_INDEX_MODULE).catch(() => null);
      const previousOffline = isPlainObject(previousOfflineDocument?.data) ? previousOfflineDocument.data : null;
      const previousDetails = isPlainObject(previousOffline?.details) ? previousOffline.details : {};
      const previousAttachmentDocument = await store.readModule(userKey, 'attachments').catch(() => null);
      const fallbackAttachments = new Map();
      if (isPlainObject(previousAttachmentDocument?.data) && previousAttachmentDocument.data.semester?.id === currentSemester.id &&
        Array.isArray(previousAttachmentDocument.data.items)) {
        for (const attachment of previousAttachmentDocument.data.items) {
          if (!attachment || typeof attachment !== 'object') continue;
          const id = String(attachment.assignmentId ?? '');
          if (!id) continue;
          if (!fallbackAttachments.has(id)) fallbackAttachments.set(id, []);
          fallbackAttachments.get(id).push(attachment);
        }
      }
      const itemById = new Map(assignmentItems.map(item => [String(item.id), item]));
      const currentIds = assignmentItems.map(item => String(item.id));
      const listHashById = new Map(currentIds.map(id => [id, hashValue(itemById.get(id))]));
      const sameSemester = previousOffline?.semesterId === currentSemester.id;
      const previousFullMs = Date.parse(previousOffline?.lastFullVerifyAt || '');
      const fullVerify = Boolean(forceFull) || !sameSemester || !Number.isFinite(previousFullMs) ||
        (nowMs - previousFullMs) >= fullVerifyIntervalMs;

      const selected = new Set();
      if (fullVerify) {
        for (const id of currentIds) selected.add(id);
      } else {
        for (const id of currentIds) {
          const previous = previousDetails[id];
          const missingStoredAttachments = previous && Number(previous.attachmentCount) > 0 && !fallbackAttachments.has(id);
          if (!previous || previous.listHash !== listHashById.get(id) || previous.status !== 'ok' ||
            !previous.detailHash || missingStoredAttachments) {
            selected.add(id);
          }
        }
        const rollingCandidates = currentIds
          .filter(id => !selected.has(id))
          .map(id => ({ id, previous: previousDetails[id] }))
          .filter(({ previous }) => previous && previous.status === 'ok' &&
            (!previous.verifiedAt || nowMs - Date.parse(previous.verifiedAt) >= rollingMaxAgeMs))
          .sort((left, right) => {
            const leftTime = Date.parse(left.previous?.verifiedAt || '') || 0;
            const rightTime = Date.parse(right.previous?.verifiedAt || '') || 0;
            return leftTime - rightTime;
          });
        const room = Math.max(0, rollingRevalidateBatch - selected.size);
        for (const candidate of rollingCandidates.slice(0, room)) selected.add(candidate.id);
      }
      const skippedCount = currentIds.length - selected.size;
      const mode = fullVerify ? 'full' : 'incremental';
      const detailLabel = fullVerify ? '完整核对作业详情' : '增量核对作业详情';
      detailsSummary = { total: currentIds.length, selected: selected.size, skipped: skippedCount, succeeded: 0, failed: 0, fullVerify, mode };

      report({
        stage: 'details', label: detailLabel, current: 0, total: selected.size,
        percent: selected.size > 0 ? 10 : 92, mode, skipped: skippedCount
      });

      const queue = currentIds.filter(id => selected.has(id));
      const freshAttachments = new Map();
      const nextDetails = {};
      for (const id of currentIds) {
        if (!selected.has(id)) nextDetails[id] = previousDetails[id];
      }
      let succeeded = 0;
      let failed = 0;
      let lastDetailError = null;
      let authLost = false;
      let lastReported = 0;
      const reportDetails = () => {
        const done = succeeded + failed;
        if (done === lastReported) return;
        lastReported = done;
        report({
          stage: 'details', label: detailLabel, current: done, total: selected.size,
          percent: selected.size > 0 ? 10 + Math.round(80 * done / selected.size) : 92,
          mode, skipped: skippedCount
        });
      };
      const worker = async () => {
        while (queue.length > 0 && !authLost) {
          const id = queue.shift();
          const item = itemById.get(id);
          const result = await callRead('school.assignments.detail', { query: { learningTaskId: id } });
          const previous = previousDetails[id];
          if (result.kind === 'auth') {
            authLost = true;
            failed += 1;
            lastDetailError = describeSchoolResult(result);
            nextDetails[id] = {
              ...(isPlainObject(previous) ? previous : {}),
              listHash: listHashById.get(id), status: 'error', lastError: lastDetailError, lastAttemptAt: stamp()
            };
            reportDetails();
            break;
          }
          if (result.kind !== 'ok' || !isPlainObject(result.data)) {
            failed += 1;
            lastDetailError = describeSchoolResult(result.kind === 'ok' ? { kind: 'format', message: '作业详情格式异常' } : result);
            nextDetails[id] = {
              ...(isPlainObject(previous) ? previous : {}),
              listHash: listHashById.get(id), status: 'error', lastError: lastDetailError, lastAttemptAt: stamp()
            };
            reportDetails();
            continue;
          }
          succeeded += 1;
          const attachments = extractAttachments(item, result.data, siteBase);
          freshAttachments.set(id, attachments);
          nextDetails[id] = {
            listHash: listHashById.get(id),
            detailHash: hashValue(result.data),
            attachmentsHash: hashValue(attachments),
            attachmentCount: attachments.length,
            verifiedAt: stamp(),
            lastAttemptAt: stamp(),
            status: 'ok'
          };
          reportDetails();
        }
      };
      if (queue.length > 0) {
        await Promise.all(Array.from({ length: Math.min(detailConcurrency, queue.length) }, () => worker()));
      }
      if (authLost) {
        for (const id of queue) {
          const previous = previousDetails[id];
          nextDetails[id] = {
            ...(isPlainObject(previous) ? previous : {}),
            listHash: listHashById.get(id), status: 'error',
            lastError: lastDetailError || '登录会话已失效', lastAttemptAt: stamp()
          };
        }
        failed += queue.length;
        queue.length = 0;
      }
      detailsSummary.succeeded = succeeded;
      detailsSummary.failed = failed;
      detailsSummary.skipped = skippedCount;

      const detailOperation = operations['school.assignments.detail'];
      if (selected.size > 0) {
        detailOperation.total = selected.size;
        detailOperation.succeeded = succeeded;
        detailOperation.failed = failed;
        detailOperation.skipped = skippedCount;
        detailOperation.fullVerify = fullVerify;
        detailOperation.mode = mode;
        detailOperation.truncated = false;
        detailOperation.status = failed === 0 ? 'ok' : (succeeded > 0 ? 'partial' : 'error');
        detailOperation.lastError = lastDetailError;
        if (authLost) detailOperation.status = 'auth';
      } else {
        operations['school.assignments.detail'] = {
          lastAttemptAt: null, lastSuccessAt: null, status: 'skipped', lastError: null,
          total: 0, succeeded: 0, failed: 0, skipped: skippedCount, fullVerify: false, mode, truncated: false
        };
      }

      const seenAttachments = new Set();
      const attachments = [];
      for (const item of assignmentItems) {
        const id = String(item.id);
        const fresh = freshAttachments.get(id);
        if (fresh) {
          for (const attachment of fresh) {
            const key = `${attachment.assignmentId}|${attachment.kind}|${attachment.url}`;
            if (seenAttachments.has(key)) continue;
            seenAttachments.add(key);
            attachments.push(attachment);
          }
          continue;
        }
        const previous = fallbackAttachments.get(id) || [];
        for (const attachment of previous) {
          const key = `${id}|${attachment.kind}|${attachment.url}`;
          if (seenAttachments.has(key)) continue;
          seenAttachments.add(key);
          attachments.push({
            ...attachment,
            assignmentId: id,
            assignmentName: typeof item.name === 'string' ? item.name : (attachment.assignmentName || ''),
            subjectName: typeof item.subjectName === 'string' ? item.subjectName : (attachment.subjectName || '')
          });
        }
      }
      sortAttachments(attachments);
      const verifiedCount = currentIds.filter(id => nextDetails[id]?.status === 'ok').length;
      const attachmentsData = {
        semester: currentSemester,
        items: attachments,
        processedAssignments: verifiedCount,
        totalAssignments: currentIds.length,
        truncated: false
      };
      const attachmentsStatus = await saveModule('attachments', attachmentsData, {
        updatedAt: stamp(), source: 'school.assignments.detail',
        status: failed === 0 ? 'ok' : 'partial', count: attachments.length
      });
      if (failed > 0) {
        markWarning('附件', `写入 ${attachments.length} 个；${failed} 个作业详情请求失败${lastDetailError ? '（' + lastDetailError + '）' : ''}`);
      } else if (attachmentsStatus === 'written') {
        const scope = fullVerify ? '完整核对' : `增量核对 ${selected.size}/${currentIds.length}`;
        lines.push(`[PASS] 附件：${attachments.length} 个（${scope}${skippedCount > 0 && !fullVerify ? `，跳过 ${skippedCount} 个无变化` : ''}）`);
      } else if (attachmentsStatus === 'unchanged') {
        lines.push(`[INFO] 附件：无变化（${fullVerify ? '完整核对' : `增量核对 ${selected.size}/${currentIds.length}`}${skippedCount > 0 && !fullVerify ? `，跳过 ${skippedCount} 个无变化` : ''}）`);
      }

      const offlineIndexData = {
        version: OFFLINE_INDEX_VERSION,
        semesterId: currentSemester.id,
        semester: currentSemester,
        listFingerprint: hashValue(assignmentItems),
        lastListAt: stamp(),
        lastFullVerifyAt: fullVerify && failed === 0 ? stamp() : (previousOffline?.lastFullVerifyAt || null),
        lastDetailsAt: stamp(),
        details: nextDetails,
        stats: {
          total: currentIds.length,
          selected: selected.size,
          skipped: skippedCount,
          succeeded,
          failed,
          verified: verifiedCount
        }
      };
      const offlineStatus = await saveModule(OFFLINE_INDEX_MODULE, offlineIndexData, {
        updatedAt: stamp(), source: 'school.assignments.detail',
        status: failed === 0 ? 'ok' : 'partial', count: verifiedCount
      });
      if (offlineStatus === 'written') {
        lines.push(`[PASS] 离线索引：${currentIds.length} 条（本次核对 ${selected.size}，跳过 ${skippedCount}，${mode === 'full' ? '完整' : '增量'}）`);
      }
    } else {
      lines.push('[WARN] 附件：跳过（作业未完整读取）');
    }

    try {
      const apiState = await store.writeApiState(userKey, operations, { updatedAt: stamp() });
      index.modules['api-state'] = {
        file: 'api-state.json', updatedAt: apiState.updatedAt, source: 'user-state-sync',
        status: 'ok', count: Object.keys(operations).length
      };
    } catch (error) {
      markFailure('写入 api-state.json', { kind: 'format', message: error?.message || '写入失败' });
    }

    const finishedAt = stamp();
    index.updatedAt = finishedAt;
    index.lastSync = {
      startedAt, finishedAt, ok, errors,
      changedModules: [...writtenModules],
      unchangedModules: [...unchangedModules],
      details: detailsSummary
    };
    try {
      await store.writeIndex(userKey, index);
    } catch (error) {
      markFailure('写入 state.json', { kind: 'format', message: error?.message || '写入失败' });
    }

    lines.push(`[INFO] 用户目录：${store.userDirectory(userKey)}`);
    lines.push(`[INFO] 本次写入模块：${writtenModules.length ? writtenModules.join(', ') : '无'}`);
    lines.push(`[${ok ? 'PASS' : 'WARN'}] 用户状态同步${ok ? '完成' : '部分完成'}。`);
    report({
      stage: 'done', label: ok ? '同步完成' : '同步结束（有未完成项）', percent: 100,
      total: detailsSummary.total, current: detailsSummary.selected, mode: detailsSummary.mode
    });
    return {
      ok,
      lines,
      summary: {
        userKey,
        directory: store.userDirectory(userKey),
        writtenModules,
        unchangedModules,
        errors,
        operations,
        details: detailsSummary
      }
    };
  }

  return { sync };
}

module.exports = {
  ASSIGNMENT_PAGE_SIZE,
  MAX_ASSIGNMENT_PAGES,
  DETAIL_CONCURRENCY,
  OFFLINE_INDEX_MODULE,
  OFFLINE_INDEX_VERSION,
  DETAIL_FULL_VERIFY_MS,
  DETAIL_ROLLING_BATCH,
  DETAIL_ROLLING_MAX_AGE_MS,
  hashValue,
  extractAttachments,
  pickCurrentSemester,
  currentWeekRange,
  safeAttachmentUrl,
  createSchoolSync
};
