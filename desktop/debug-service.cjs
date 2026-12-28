'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { describeSchoolResult } = require('./school-api.cjs');

const SELFTEST_DOWNLOAD_LIMIT = 5 * 1024 * 1024;

const HELP_LINES = [
  '可用命令：',
  '  help | ?                             查看命令列表',
  '  status | info                        应用、资源目录、注册表和 GitHub 源等信息',
  '  env | environment                    查看环境注册表（capabilities / services）',
  '  index | resource-index               查看资源索引',
  '  api list [过滤词]                    列出已登记的 API 操作（可按能力或 ID 过滤）',
  '  api show <操作ID>                    查看单个 API 操作定义',
  '  api call <操作ID> [key=value ...]    按注册表调用接口（受 capability 限制；POST 可用 ?key=value 传 query）',
  '  state sync                           同步用户状态（账号/学期/本周课表/作业/附件）到 JSON',
  '  state show | list                    查看本地用户状态 JSON 摘要',
  '  state open                           打开用户状态数据目录',
  '  selftest [all|local|github|school]   自动运行连通性自检（默认 all）',
  '  github list                          读取 GitHub Release 文件列表',
  '  github download all|<文件名...>       下载到应用资源目录并校验 SHA-256',
  '  school status                        检测校宝页面可达性和登录会话',
  '  school semesters                     读取学期接口（只读）',
  '  school assignments                   读取当前学期作业列表（只读）',
  '  login | school login                 切换到校宝原站登录视图',
  '  resources | dir                      显示本地资源目录',
  '  open                                 打开本地资源目录',
  '  clear                                清空调试台输出（仅界面）'
];

function tokenize(input) {
  const tokens = [];
  let current = '';
  let quote = null;
  let hadToken = false;
  for (const character of String(input ?? '')) {
    if (quote) {
      if (character === quote) quote = null;
      else current += character;
      hadToken = true;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      hadToken = true;
      continue;
    }
    if (/\s/.test(character)) {
      if (current || hadToken) {
        tokens.push(current);
        current = '';
        hadToken = false;
      }
      continue;
    }
    current += character;
    hadToken = true;
  }
  if (quote) throw new Error('命令中的引号没有闭合。');
  if (current || hadToken) tokens.push(current);
  return tokens;
}

function parseCommand(input) {
  const tokens = tokenize(input);
  if (tokens.length === 0) return null;
  return { name: tokens[0].toLowerCase(), args: tokens.slice(1) };
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(2)} MB`;
}

function shortDigest(digest) {
  if (typeof digest !== 'string') return '';
  const match = /^sha256:([0-9a-f]+)$/i.exec(digest);
  return match ? `sha256:${match[1].slice(0, 16)}…` : '';
}

function dateOnly(value) {
  const text = typeof value === 'string' ? value : '';
  const day = text.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  const time = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day ? day : '';
}

function pickCurrentSemester(semesters, now = Date.now()) {
  if (!Array.isArray(semesters)) return null;
  const today = new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const pick = semesters.find(item => item?.isNow === true || item?.isNow === 1) ?? semesters.find(item => {
    const begin = dateOnly(item?.startDate);
    const end = dateOnly(item?.endDate);
    return begin && end && begin <= today && today <= end;
  });
  if (!pick || !pick.id) return null;
  const begin = dateOnly(pick.startDate);
  const end = dateOnly(pick.endDate);
  return begin && end ? { id: String(pick.id), begin, end, name: String(pick.name || '') } : null;
}

function cacheReasonLabel(reason) {
  if (reason === 'rate_limited') return 'GitHub API 请求受限';
  if (reason === 'network') return 'GitHub API 不可达';
  if (reason === 'not_modified') return '列表未变更';
  return '缓存';
}

function describeData(data) {
  if (data === null) return 'null';
  if (Array.isArray(data)) return `数组，${data.length} 项`;
  if (typeof data === 'object') {
    const keys = Object.keys(data);
    return `对象，${keys.length} 个字段${keys.length ? '：' + keys.slice(0, 12).join(', ') + (keys.length > 12 ? '…' : '') : ''}`;
  }
  return String(data).slice(0, 200);
}

function createDebugService({ resourcesClient, resourceRoot, schoolApi, registry, stateService = null, appInfo = {}, openFolder, openSchool } = {}) {
  if (!resourcesClient || typeof resourcesClient.listLatestRelease !== 'function' || typeof resourcesClient.downloadFile !== 'function') {
    throw new TypeError('resourcesClient is required');
  }
  if (typeof resourceRoot !== 'string' || !resourceRoot) throw new TypeError('resourceRoot is required');
  if (!registry || typeof registry.listOperations !== 'function' || typeof registry.capability !== 'function') {
    throw new TypeError('registry is required');
  }
  if (!schoolApi || typeof schoolApi.call !== 'function' || typeof schoolApi.checkPage !== 'function') {
    throw new TypeError('schoolApi is required');
  }

  async function readAssignmentsSummary() {
    const semesters = await schoolApi.call('school.semesters.list');
    if (semesters.kind !== 'ok') return semesters;
    if (!Array.isArray(semesters.data)) return { kind: 'format', message: '学期列表格式异常' };
    const current = pickCurrentSemester(semesters.data);
    if (!current) return { kind: 'format', message: '未找到当前学期' };
    const result = await schoolApi.call('school.assignments.list', {
      query: {
        semesterId: current.id, subjectId: 'null', typeId: 'null', key: '',
        beginTime: current.begin, endTime: current.end, mode: 'null', pageIndex: 1, pageSize: 1
      }
    });
    if (result.kind !== 'ok') return result;
    if (!result.data || !Array.isArray(result.data.list)) return { kind: 'format', message: '作业列表格式异常' };
    return { kind: 'ok', totalCount: result.data.totalCount, count: result.data.list.length };
  }

  async function githubListLines() {
    const release = await resourcesClient.listLatestRelease();
    const lines = [];
    const repo = resourcesClient.source ? `${resourcesClient.source.owner}/${resourcesClient.source.repo}` : 'GitHub';
    if (release.cached) {
      const reason = cacheReasonLabel(release.cacheReason);
      lines.push(release.cacheReason === 'not_modified'
        ? `[INFO] GitHub API：${reason}，使用缓存列表。`
        : `[WARN] GitHub API：${reason}，使用本地缓存列表。`);
    }
    lines.push(`[${release.cached && release.cacheReason !== 'not_modified' ? 'WARN' : 'PASS'}] GitHub Release：${repo} @ ${release.release.tag}${release.release.prerelease ? '（预发布）' : ''}`);
    if (release.release.publishedAt) {
      const published = new Date(release.release.publishedAt);
      lines.push(`发布时间：${Number.isNaN(published.getTime()) ? release.release.publishedAt : published.toLocaleString('zh-CN', { hourCycle: 'h23' })}`);
    }
    lines.push(`文件（${release.files.length}）：`);
    for (const file of release.files) {
      const digest = shortDigest(file.digest);
      lines.push(`  - ${file.name}  [${formatBytes(file.size)}]${digest ? `  ${digest}` : ''}`);
    }
    return { release, lines };
  }

  async function commandStatus() {
    const lines = [
      'Assosar 调试台',
      `应用：${appInfo.name || 'AssosarHybrid'} ${appInfo.version || '未知版本'}${appInfo.packaged ? '（安装版）' : '（开发运行）'}`,
      `运行环境：Electron ${appInfo.electron || '?'} / Node ${appInfo.node || '?'}`,
      `资源目录：${resourceRoot}`,
      ...(stateService?.dataRoot ? [`用户状态目录：${stateService.dataRoot}`] : []),
      `环境注册表：${registry.environment.id} · ${registry.capabilities().filter(item => item.enabled).length}/${registry.capabilities().length} 项 capability 开启`,
      `资源索引：${registry.resources.length} 个资源 · ${registry.operations.length} 个 API 操作`
    ];
    try {
      const stat = await fsp.stat(resourceRoot);
      lines.push(`资源目录状态：${stat.isDirectory() ? '存在' : '不是目录'}`);
    } catch {
      lines.push('资源目录状态：尚未创建');
    }
    if (resourcesClient.source) lines.push(`GitHub 源：${resourcesClient.source.owner}/${resourcesClient.source.repo}`);
    lines.push('校宝会话：使用「校宝原站登录」视图的独立 profile；不读取浏览器登录态。');
    lines.push('输入 env 查看环境注册表，index 查看资源索引，state sync 同步用户状态 JSON，help 查看全部命令。');
    return { ok: true, lines };
  }

  async function commandEnvironment() {
    const environment = registry.environment;
    const lines = [
      `环境注册表：${environment.schema} · ${environment.id} v${environment.version}`,
      `宿主：${environment.host?.kind || 'unknown'}${environment.host?.note ? '（' + environment.host.note + '）' : ''}`,
      `文件：desktop/registry/environment.json`,
      '能力（capabilities）：'
    ];
    for (const capability of registry.capabilities()) {
      const notes = [];
      if (capability.requiresUserConsent) notes.push('需用户同意');
      if (Array.isArray(capability.requires) && capability.requires.length) notes.push('requires=' + capability.requires.join(','));
      lines.push(`  [${capability.enabled ? 'ON ' : 'OFF'}] ${capability.id}${notes.length ? '（' + notes.join('；') + '）' : ''} — ${capability.description || ''}`);
    }
    lines.push('服务（services）：');
    for (const service of registry.services()) {
      const details = [];
      if (service.baseUrl) details.push(service.baseUrl);
      if (service.root) details.push('root=' + service.root);
      lines.push(`  [${service.enabled ? 'ON ' : 'OFF'}] ${service.id} · ${service.kind} · ${service.provider}${details.length ? ' · ' + details.join(' · ') : ''}`);
    }
    return { ok: true, lines };
  }

  async function commandResourceIndex() {
    const index = registry.resourceIndex;
    const lines = [
      `资源索引：${index.schema} · ${index.id} v${index.version}`,
      `文件：desktop/registry/resources.json`,
      `资源（${registry.resources.length}）：`
    ];
    for (const resource of registry.resources) {
      const tags = [];
      if (resource.kind) tags.push(resource.kind);
      if (resource.status) tags.push('status=' + resource.status);
      if (resource.enabled === true) tags.push('enabled');
      if (Array.isArray(resource.requires) && resource.requires.length) tags.push('requires=' + resource.requires.join(','));
      let extra = '';
      if (resource.manifest) extra += ` → ${resource.manifest}`;
      if (resource.source) extra += ` → ${resource.source.owner}/${resource.source.repo} (${resource.source.selector || 'source'})`;
      lines.push(`  [${tags.join('; ')}] ${resource.id}${extra}`);
    }
    const summary = {};
    for (const operation of registry.operations) summary[operation.capability] = (summary[operation.capability] || 0) + 1;
    lines.push(`API 注册表：${registry.operations.length} 个操作（${Object.entries(summary).map(([key, value]) => `${key}=${value}`).join('，')}）`);
    lines.push('提示：api list 查看接口，api show <操作ID> 查看定义，api call 调用受 capability 授权的接口。');
    return { ok: true, lines };
  }

  async function commandApi(args) {
    const sub = (args[0] || 'list').toLowerCase();
    if (sub === 'list') {
      const filter = (args[1] || '').toLowerCase();
      const operations = registry.listOperations().filter(operation =>
        !filter || operation.id.toLowerCase().includes(filter) ||
        operation.capability.toLowerCase().includes(filter) || operation.method.toLowerCase() === filter);
      const lines = [`API 操作（${operations.length}）：`];
      for (const operation of operations) {
        const enabled = registry.capability(operation.capability)?.enabled === true;
        const aliases = operation.aliases?.length ? `（别名：${operation.aliases.join(', ')}）` : '';
        lines.push(`  [${enabled ? 'ON ' : 'OFF'}] ${operation.capability} · ${operation.id}${aliases} · ${operation.method} ${operation.path}`);
      }
      if (operations.length === 0) lines.push('  （没有匹配的操作）');
      return { ok: true, lines };
    }
    if (sub === 'show') {
      const operationId = args[1];
      if (!operationId) return { ok: false, lines: ['[FAIL] 用法：api show <操作ID>'] };
      const operation = registry.findOperation(operationId);
      if (!operation) return { ok: false, lines: [`[FAIL] 未登记的接口：${operationId}`] };
      const capability = registry.capability(operation.capability);
      const lines = [
        `操作：${operation.id}`,
        `别名：${(operation.aliases || []).join(', ') || '无'}`,
        `请求：${operation.method} ${operation.baseUrl}${operation.path}`,
        `能力：${operation.capability}（${capability?.enabled ? '已授权' : '未授权'}）${capability?.description ? ' — ' + capability.description : ''}`,
        `来源分类：${operation.classification}`,
        `query 字段：${(operation.queryParams || []).join(', ') || '无'}`,
        `body 字段：${(operation.bodyFields || []).join(', ') || '无'}`
      ];
      return { ok: true, lines };
    }
    if (sub === 'call') {
      const operationId = args[1];
      if (!operationId) return { ok: false, lines: ['[FAIL] 用法：api call <操作ID> [key=value ...]'] };
      const operation = registry.findOperation(operationId);
      if (!operation) return { ok: false, lines: [`[FAIL] 未登记的接口：${operationId}`] };
      const query = {};
      const body = {};
      for (const token of args.slice(2)) {
        let target = operation.method === 'GET' ? query : body;
        let expression = token;
        if (operation.method === 'POST' && expression.startsWith('?')) {
          target = query;
          expression = expression.slice(1);
        }
        const separator = expression.indexOf('=');
        if (separator <= 0) return { ok: false, lines: [`[FAIL] 参数必须是 key=value：${token}`] };
        const key = expression.slice(0, separator);
        const raw = expression.slice(separator + 1);
        if (operation.method === 'GET' || target === query) {
          target[key] = raw;
        } else {
          try {
            target[key] = JSON.parse(raw);
          } catch {
            target[key] = raw;
          }
        }
      }
      const input = {};
      if (Object.keys(query).length) input.query = query;
      if (operation.method === 'POST') input.body = body;
      const result = await schoolApi.call(operation.id, input);
      if (result.kind === 'ok') {
        return {
          ok: true,
          lines: [
            `[PASS] 调用成功：${operation.id}（${operation.method} ${operation.path}）`,
            `返回：${describeData(result.data)}`
          ]
        };
      }
      if (result.kind === 'auth') {
        return { ok: true, lines: ['[WARN] 校宝会话未登录；运行 login 完成官方登录后重试。'] };
      }
      return { ok: false, lines: [`[FAIL] ${describeSchoolResult(result)}`] };
    }
    return { ok: false, lines: ['[FAIL] 用法：api list [过滤词] | api show <操作ID> | api call <操作ID> [key=value ...]'] };
  }

  async function commandGithub(args) {
    const sub = (args[0] || 'list').toLowerCase();
    if (sub === 'list') {
      try {
        const { lines } = await githubListLines();
        return { ok: true, lines };
      } catch (error) {
        return { ok: false, lines: [`[FAIL] 读取 GitHub 文件列表：${error?.message || '未知错误'}`] };
      }
    }
    if (sub === 'download') {
      const requested = args.slice(1);
      if (requested.length === 0) {
        return { ok: false, lines: ['[FAIL] 用法：github download all 或 github download <文件名...>'] };
      }
      let release;
      try {
        release = (await githubListLines()).release;
      } catch (error) {
        return { ok: false, lines: [`[FAIL] 读取 GitHub 文件列表：${error?.message || '未知错误'}`] };
      }
      const selected = requested[0].toLowerCase() === 'all'
        ? release.files
        : requested.map(name => release.files.find(file => file.name.toLowerCase() === name.toLowerCase())).filter(Boolean);
      if (selected.length === 0 || (requested[0].toLowerCase() !== 'all' && selected.length !== new Set(requested.map(name => name.toLowerCase())).size)) {
        return { ok: false, lines: ['[FAIL] 未找到指定文件。可用文件：', ...release.files.map(file => `  - ${file.name}`)] };
      }
      const lines = [`目标目录：${resourcesClient.directoryFor(release.release.tag)}`];
      let allOk = true;
      for (const file of selected) {
        try {
          const result = await resourcesClient.downloadFile({ file, version: release.release.tag });
          lines.push(`[PASS] 已下载 ${file.name} → ${result.path}（${formatBytes(result.bytes)}，${result.shaVerified ? 'SHA-256 校验通过' : '未提供摘要'}）`);
        } catch (error) {
          allOk = false;
          lines.push(`[FAIL] 下载 ${file.name}：${error?.message || '未知错误'}`);
        }
      }
      return { ok: allOk, lines };
    }
    return { ok: false, lines: ['[FAIL] 用法：github list 或 github download all|<文件名...>'] };
  }

  async function commandSchoolStatus() {
    const lines = ['== 校宝连通性 =='];
    let failed = false;
    const page = await schoolApi.checkPage();
    if (page.ok) lines.push(`[PASS] 校宝官网首页可达：${page.detail}`);
    else { failed = true; lines.push(`[FAIL] 校宝官网首页不可达：${page.detail}`); }
    if (page.ok) {
      const account = await schoolApi.call('school.account.get');
      if (account.kind === 'ok' && account.data && account.data.studentInfoId != null) {
        lines.push('[PASS] 校宝登录会话：已登录，可读取当前学生标识');
      } else if (account.kind === 'auth') {
        lines.push('[WARN] 校宝登录会话：网络可达，但尚未登录。运行 login 并完成校宝官方登录后再试。');
      } else {
        failed = true;
        lines.push(`[FAIL] 校宝登录会话：${describeSchoolResult(account)}`);
      }
    } else {
      lines.push('[WARN] 已跳过校宝 API 检查：官网首页不可达');
    }
    return { ok: !failed, lines };
  }

  async function commandSchoolSemesters() {
    const result = await schoolApi.call('school.semesters.list');
    if (result.kind === 'auth') return { ok: true, lines: ['[WARN] 尚未登录校宝，无法读取学期。先运行 login。'] };
    if (result.kind !== 'ok' || !Array.isArray(result.data)) {
      return { ok: false, lines: [`[FAIL] 读取学期接口：${describeSchoolResult(result.kind === 'ok' ? { kind: 'format', message: '学期列表格式异常' } : result)}`] };
    }
    const current = pickCurrentSemester(result.data);
    return {
      ok: true,
      lines: [`[PASS] 学期接口：${result.data.length} 个学期；当前学期：${current ? '已识别' : '未识别'}`]
    };
  }

  async function commandSchoolAssignments() {
    const result = await readAssignmentsSummary();
    if (result.kind === 'auth') return { ok: true, lines: ['[WARN] 尚未登录校宝，无法读取作业。先运行 login。'] };
    if (result.kind !== 'ok') return { ok: false, lines: [`[FAIL] 读取作业列表接口：${describeSchoolResult(result)}`] };
    return {
      ok: true,
      lines: [`[PASS] 作业列表接口：第 1 页读取成功；totalCount=${result.totalCount ?? '未知'}，本页 ${result.count} 条`]
    };
  }

  async function commandSchool(args) {
    const sub = (args[0] || 'status').toLowerCase();
    if (sub === 'status') return commandSchoolStatus();
    if (sub === 'semesters') return commandSchoolSemesters();
    if (sub === 'assignments') return commandSchoolAssignments();
    if (sub === 'login') return commandLogin();
    return { ok: false, lines: ['[FAIL] 用法：school status|semesters|assignments|login'] };
  }

  async function commandLogin() {
    if (typeof openSchool === 'function') {
      try {
        openSchool();
        return { ok: true, lines: ['已切换到「校宝原站登录」视图。完成官方登录后点击顶部「调试台」返回，再运行 school status 或 selftest。'] };
      } catch (error) {
        return { ok: false, lines: [`[FAIL] 无法切换视图：${error?.message || '未知错误'}`] };
      }
    }
    return { ok: false, lines: ['[FAIL] 当前环境不能切换视图，请点击顶部「校宝原站登录」。'] };
  }

  async function commandResources() {
    const lines = [`资源目录：${resourceRoot}`];
    try {
      const entries = await fsp.readdir(resourceRoot, { withFileTypes: true });
      if (entries.length === 0) lines.push('（目录为空）');
      else {
        for (const entry of entries.slice(0, 20)) lines.push(`  ${entry.isDirectory() ? '[目录]' : '[文件]'} ${entry.name}`);
        if (entries.length > 20) lines.push(`  … 其余 ${entries.length - 20} 项，请运行 open 查看`);
      }
    } catch (error) {
      if (error?.code === 'ENOENT') lines.push('（目录尚未创建）');
      else lines.push(`读取目录失败：${error?.message || '未知错误'}`);
    }
    return { ok: true, lines };
  }

  async function commandOpen() {
    if (typeof openFolder !== 'function') return { ok: false, lines: ['[FAIL] 当前环境不能打开资源目录。'] };
    try {
      const failure = await openFolder(resourceRoot);
      if (failure) return { ok: false, lines: [`[FAIL] 无法打开资源目录：${failure}`] };
      return { ok: true, lines: [`已打开资源目录：${resourceRoot}`] };
    } catch (error) {
      return { ok: false, lines: [`[FAIL] 无法打开资源目录：${error?.message || '未知错误'}`] };
    }
  }

  async function commandSelftest(args) {
    const filter = (args[0] || 'all').toLowerCase();
    if (!['all', 'local', 'github', 'school'].includes(filter)) {
      return { ok: false, lines: ['[FAIL] 用法：selftest [all|local|github|school]'] };
    }
    const sections = filter === 'all' ? ['local', 'github', 'school'] : [filter];
    const counts = { pass: 0, warn: 0, fail: 0 };
    const lines = [];
    const add = (level, name, detail = '') => {
      if (level === 'PASS') counts.pass += 1;
      else if (level === 'WARN') counts.warn += 1;
      else if (level === 'FAIL') counts.fail += 1;
      lines.push(`[${level}] ${name}${detail ? '：' + detail : ''}`);
    };

    if (sections.includes('local')) {
      lines.push('== 本地资源目录 ==');
      try {
        await fsp.mkdir(resourceRoot, { recursive: true });
        await fsp.access(resourceRoot, fs.constants.W_OK);
        add('PASS', '资源目录可写', resourceRoot);
      } catch (error) {
        add('FAIL', '资源目录可写', error?.message || resourceRoot);
      }
    }

    if (sections.includes('github')) {
      lines.push('== GitHub 资源 ==');
      let release = null;
      try {
        release = await resourcesClient.listLatestRelease();
        const repo = resourcesClient.source ? `${resourcesClient.source.owner}/${resourcesClient.source.repo}` : 'GitHub';
        const detail = `${repo}@${release.release.tag}，${release.files.length} 个文件`;
        if (release.cached && release.cacheReason !== 'not_modified') {
          add('WARN', 'GitHub Release 列表（本地缓存）', `${detail}；${cacheReasonLabel(release.cacheReason)}`);
        } else {
          add('PASS', 'GitHub Release 列表可读', release.cached ? `${detail}；${cacheReasonLabel(release.cacheReason)}` : detail);
        }
      } catch (error) {
        add('FAIL', 'GitHub Release 列表可读', error?.message || '未知错误');
      }
      if (release) {
        const sorted = release.files.slice().sort((a, b) => a.size - b.size);
        const smallest = sorted[0];
        if (!smallest) add('FAIL', 'GitHub 文件下载', 'Release 没有文件');
        else if (smallest.size > SELFTEST_DOWNLOAD_LIMIT) add('WARN', 'GitHub 文件下载', `最小文件 ${smallest.name} 超过 ${formatBytes(SELFTEST_DOWNLOAD_LIMIT)}，跳过自动下载`);
        else {
          try {
            const result = await resourcesClient.downloadFile({ file: smallest, version: release.release.tag });
            add('PASS', 'GitHub 文件下载与校验', `${smallest.name}（${formatBytes(result.bytes)}）`);
          } catch (error) {
            add('FAIL', 'GitHub 文件下载与校验', error?.message || '未知错误');
          }
        }
      }
    }

    if (sections.includes('school')) {
      lines.push('== 校宝接口 ==');
      const page = await schoolApi.checkPage();
      let pageOk = false;
      if (page.ok) {
        pageOk = true;
        add('PASS', '校宝官网首页可达', page.detail);
      } else {
        add('FAIL', '校宝官网首页可达', page.detail);
      }
      if (pageOk) {
        const account = await schoolApi.call('school.account.get');
        if (account.kind === 'ok' && account.data && account.data.studentInfoId != null) {
          add('PASS', '校宝登录会话', '已登录，可读取当前学生标识');
          const semesters = await schoolApi.call('school.semesters.list');
          if (semesters.kind === 'ok' && Array.isArray(semesters.data)) add('PASS', '校宝学期接口', `${semesters.data.length} 个学期`);
          else add('FAIL', '校宝学期接口', describeSchoolResult(semesters));
          const assignments = await readAssignmentsSummary();
          if (assignments.kind === 'ok') add('PASS', '校宝作业列表接口', `第 1 页读取成功，totalCount=${assignments.totalCount ?? '未知'}`);
          else add('FAIL', '校宝作业列表接口', describeSchoolResult(assignments));
        } else if (account.kind === 'auth') {
          add('WARN', '校宝登录会话', '网络可达，但尚未登录；运行 login 完成官方登录后重试');
        } else {
          add('FAIL', '校宝登录会话', describeSchoolResult(account));
        }
      } else {
        add('WARN', '校宝 API 检查', '官网首页不可达，已跳过');
      }
    }

    lines.push('---');
    lines.push(`[${counts.fail ? 'FAIL' : 'INFO'}] 自检结果：通过 ${counts.pass}，警告 ${counts.warn}，失败 ${counts.fail}`);
    return { ok: counts.fail === 0, lines, summary: counts };
  }

  async function commandState(args) {
    if (!stateService) return { ok: false, lines: ['[FAIL] 用户状态服务尚未准备就绪。'] };
    const sub = (args[0] || 'show').toLowerCase();
    if (sub === 'sync') return await stateService.sync({ full: args.slice(1).some(arg => arg === 'full' || arg === '--full') });
    if (sub === 'show' || sub === 'list') return await stateService.summary();
    if (sub === 'open') {
      if (typeof openFolder !== 'function') return { ok: false, lines: ['[FAIL] 当前环境不能打开用户状态目录。'] };
      try {
        const failure = await openFolder(stateService.dataRoot);
        if (failure) return { ok: false, lines: [`[FAIL] 无法打开用户状态目录：${failure}`] };
        return { ok: true, lines: [`已打开用户状态目录：${stateService.dataRoot}`] };
      } catch (error) {
        return { ok: false, lines: [`[FAIL] 无法打开用户状态目录：${error?.message || '未知错误'}`] };
      }
    }
    return { ok: false, lines: ['[FAIL] 用法：state sync [full] | show | list | open'] };
  }

  async function run(input) {
    let parsed;
    try {
      parsed = parseCommand(input);
    } catch (error) {
      return { ok: false, lines: [`[FAIL] ${error?.message || '命令格式错误'}`] };
    }
    if (!parsed) return { ok: true, lines: [] };
    try {
      switch (parsed.name) {
        case 'help':
        case '?':
          return { ok: true, lines: [...HELP_LINES] };
        case 'status':
        case 'info':
          return await commandStatus();
        case 'env':
        case 'environment':
          return await commandEnvironment();
        case 'index':
        case 'resource-index':
          return await commandResourceIndex();
        case 'api':
          return await commandApi(parsed.args);
        case 'state':
        case 'userstate':
          return await commandState(parsed.args);
        case 'selftest':
        case 'test':
          return await commandSelftest(parsed.args);
        case 'github':
          return await commandGithub(parsed.args);
        case 'school':
          return await commandSchool(parsed.args);
        case 'login':
          return await commandLogin();
        case 'resources':
        case 'dir':
          return await commandResources();
        case 'open':
          return await commandOpen();
        default:
          return { ok: false, lines: [`未知命令：${parsed.name}。输入 help 查看可用命令。`] };
      }
    } catch (error) {
      return { ok: false, lines: [`[FAIL] 命令执行异常：${error?.message || '未知错误'}`] };
    }
  }

  return { run };
}

module.exports = {
  HELP_LINES,
  SELFTEST_DOWNLOAD_LIMIT,
  tokenize,
  parseCommand,
  formatBytes,
  pickCurrentSemester,
  createDebugService
};
