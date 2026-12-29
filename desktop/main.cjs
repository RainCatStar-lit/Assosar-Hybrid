'use strict';

const { app, BrowserWindow, WebContentsView, ipcMain, session, net, shell, Menu, safeStorage } = require('electron');
const { autoUpdater } = require('electron-updater');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { SITE, schoolURL } = require('./policy.cjs');
const { createGithubClient } = require('./github.cjs');
const { loadRegistry } = require('./registry.cjs');
const { createSchoolApi, describeSchoolResult } = require('./school-api.cjs');
const { createDebugService } = require('./debug-service.cjs');
const { createLoginProbe } = require('./login-probe.cjs');
const { createAuthWatcher } = require('./auth-watcher.cjs');
const { createUserStateStore } = require('./user-state-store.cjs');
const { createSchoolSync } = require('./school-sync.cjs');
const { createUserStateService } = require('./user-state-service.cjs');
const { createCredentialVault } = require('./credential-vault.cjs');
const { createPluginManager } = require('./plugin-manager.cjs');

const HEIGHT = 46;
const PAGE_ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const shellFile = path.join(__dirname, 'shell.html');
const homeFile = path.join(__dirname, 'home.html');
const debugFile = path.join(__dirname, 'debug.html');
const themeFile = path.join(__dirname, 'theme.json');
const homeWidgetsFile = path.join(__dirname, 'home-widgets.json');
const DEFAULT_THEME = { schema: 'assosar.ui-theme/1', background: { image: '../backgroundPIC/Dijiang.png' } };
const DEFAULT_HOME_WIDGETS = {
  schema: 'assosar.home-widgets/1',
  widgets: [{ id: 'clock', type: 'clock', enabled: true, locale: 'zh-CN' }]
};
const secure = { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true };
let win, homeView, school, schoolSession, debugView;
let resourcesClient, debugService, schoolApi, loginProbe, authWatcher, credentialVault, registry, resourceRoot, pluginManager;
let dataRoot, userStateStore, schoolSync, stateService;
let currentView = 'home';
let activeTab = 'home';
let authContext = null;
const smoke = !app.isPackaged && process.argv.includes('--desktop-smoke');
const themeSmoke = smoke && process.argv.find(arg => arg.startsWith('--theme-smoke='))?.split('=')[1];
if (smoke) {
  const tempRoot = themeSmoke && process.env.ASSOSAR_THEME_SMOKE_TEMP || app.getPath('temp');
  app.setPath('userData', fs.mkdtempSync(path.join(tempRoot, 'assosar-smoke-')));
}
const loginProbeConfigMode = !smoke && process.argv.includes('--login-probe-config');
const stateSyncMode = !smoke && process.argv.includes('--state-sync');
const selftestArg = process.argv.find(arg => arg === '--debug-selftest' || arg.startsWith('--debug-selftest='));
const selftestMode = Boolean(selftestArg) && !smoke;
const selftestFilter = selftestArg?.startsWith('--debug-selftest=')
  ? (selftestArg.slice('--debug-selftest='.length) || 'all')
  : 'all';
let updateReady = false;

function hasSignedUpdateFeed() {
  if (!app.isPackaged) return false;
  try {
    const file = path.join(process.resourcesPath, 'app-update.yml');
    const config = require('js-yaml').load(fs.readFileSync(file, 'utf8'));
    return Array.isArray(config?.publisherName) && config.publisherName.length > 0 &&
      config.publisherName.every(name => typeof name === 'string' && name.trim());
  } catch { return false; }
}
let updatesEnabled = false;

function trusted(event, contents, file) {
  return contents && event.sender === contents && event.senderFrame === contents.mainFrame &&
    event.senderFrame.url === pathToFileURL(file).href;
}
function homeTrusted(event) {
  return Boolean(homeView && trusted(event, homeView.webContents, homeFile));
}
function debugTrusted(event) {
  return Boolean(debugView && trusted(event, debugView.webContents, debugFile));
}
function lockLocal(contents) {
  contents.on('will-frame-navigate', event => event.preventDefault());
  contents.on('will-redirect', event => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
}
function bounds() {
  if (!win) return;
  const [width, height] = win.getContentSize();
  for (const view of [homeView, school, debugView]) {
    if (view) view.setBounds({ x: 0, y: HEIGHT, width, height: Math.max(0, height - HEIGHT) });
  }
}
function notify(message) { if (win && !win.isDestroyed()) win.webContents.send('shell:status', message, updateReady); }

function switchView(next, { load = true } = {}) {
  const target = next === 'school' || next === 'debug' ? next : 'home';
  if (target !== 'school' && authWatcher?.active) {
    authWatcher.stop();
    authContext = null;
  }
  currentView = target;
  if (homeView) homeView.setVisible(target === 'home');
  if (school) school.setVisible(target === 'school');
  if (debugView) debugView.setVisible(target === 'debug');
  win.webContents.send('shell:view', target);
  if (target === 'home') {
    if (homeView && !homeView.webContents.isDestroyed()) {
      homeView.webContents.send('ui:tab', activeTab);
      homeView.webContents.send('ui:home-shown');
    }
  }
  if (target === 'school' && load && !school.webContents.getURL()) {
    school.webContents.loadURL(SITE).catch(() => notify('校宝原站加载失败，请重新打开认证。'));
  }
}

function readDesktopSettings() {
  const appData = app.getPath('appData');
  const candidates = [
    path.join(app.getPath('userData'), 'desktop-settings.json'),
    path.join(appData, 'Assosar-Desktop', 'desktop-settings.json'),
    path.join(appData, 'assosar-desktop', 'desktop-settings.json')
  ];
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // Try the next (old-name) settings location.
    }
  }
  return {};
}
function resolveResourceRoot() {
  const override = process.env.ASSOSAR_RESOURCE_ROOT;
  if (override) return path.resolve(override);
  if (!app.isPackaged) return path.join(app.getAppPath(), 'resources');
  const settings = readDesktopSettings();
  if (typeof settings.resourceDir === 'string' && path.isAbsolute(settings.resourceDir)) return settings.resourceDir;
  return path.join(app.getPath('userData'), 'resources');
}
function resolveDataRoot() {
  const override = process.env.ASSOSAR_DATA_ROOT;
  if (override) return path.resolve(override);
  if (!app.isPackaged) return path.join(app.getAppPath(), 'data');
  const settings = readDesktopSettings();
  if (typeof settings.dataDir === 'string' && path.isAbsolute(settings.dataDir)) return settings.dataDir;
  return path.join(app.getPath('userData'), 'data');
}

function loadTheme() {
  try {
    const config = JSON.parse(fs.readFileSync(themeFile, 'utf8'));
    const image = config?.background?.image;
    return {
      schema: 'assosar.ui-theme/1',
      background: {
        image: typeof image === 'string' && image.trim() && image.length <= 500 ? image.trim() : DEFAULT_THEME.background.image
      }
    };
  } catch {
    return DEFAULT_THEME;
  }
}

function loadHomeWidgets() {
  try {
    const config = JSON.parse(fs.readFileSync(homeWidgetsFile, 'utf8'));
    const widgets = Array.isArray(config?.widgets)
      ? config.widgets.filter(widget => widget && typeof widget === 'object' && typeof widget.type === 'string' && widget.type.length <= 40).slice(0, 24)
      : [];
    return { schema: 'assosar.home-widgets/1', widgets };
  } catch {
    return DEFAULT_HOME_WIDGETS;
  }
}

function accountSummary(account) {
  const text = key => typeof account?.[key] === 'string' ? account[key] : '';
  return {
    displayName: text('cName') || text('eName') || text('loginName') || '学生',
    loginName: text('loginName'),
    schoolName: text('schoolName') || text('orgName'),
    orgName: text('orgName'),
    studentInfoId: account?.studentInfoId ?? null
  };
}

function buildLoginFillScript(name, password) {
  return `(() => {
    const inputs = [...document.querySelectorAll('input')];
    const textInputs = inputs.filter(input => input.type === 'text' || !input.type);
    const nameInput = textInputs.find(input => (input.getAttribute('ng-model') || '').includes('loginName')) || textInputs[0];
    const passInput = inputs.find(input => input.type === 'password');
    if (!nameInput || !passInput) return { ok: false };
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const set = (input, value) => {
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    set(nameInput, ${JSON.stringify(name)});
    set(passInput, ${JSON.stringify(password)});
    return { ok: nameInput.value === ${JSON.stringify(name)} && passInput.value === ${JSON.stringify(password)} };
  })()`;
}

async function prefillSchoolLogin(name, password) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (!school || school.webContents.isDestroyed() || currentView !== 'school' || !authWatcher?.active) return false;
    try {
      const result = await school.webContents.executeJavaScript(buildLoginFillScript(name, password));
      if (result?.ok) {
        notify('账号密码已填入校宝官方登录页，请完成人机验证。');
        return true;
      }
    } catch {
      // The official page may still be loading; retry briefly.
    }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  notify('未能自动填入账号密码，请在官方页面手动输入并完成人机验证。');
  return false;
}

function beginAuth({ name, password, returnView, pendingSave = null } = {}) {
  if (!win || !school || !authWatcher) return { ok: false, lines: ['[FAIL] 校宝认证窗口尚未准备就绪。'] };
  authWatcher.stop();
  authContext = { returnView: returnView === 'home' ? 'home' : 'debug', pendingSave };
  switchView('school', { load: false });
  const loaded = school.webContents.loadURL(SITE).catch(() => {
    notify('校宝原站加载失败，请重新打开认证。');
  });
  authWatcher.start();
  void loaded.then(() => {
    if (authWatcher?.active) return prefillSchoolLogin(name, password);
    return false;
  });
  notify('正在等待校宝登录…');
  return { ok: true, lines: ['[INFO] 已打开校宝官方登录页；账号密码会尝试填入，请完成人机验证。登录成功后将自动返回应用。'] };
}

async function buildHomeSnapshot() {
  const autoLogin = await credentialVault.getInfo();
  if (themeSmoke) return { ok: true, loggedIn: false, account: null, state: null, autoLogin, dataRoot };
  const account = await schoolApi.call('school.account.get');
  if (account.kind !== 'ok' || !account.data || account.data.studentInfoId == null) {
    return { ok: true, loggedIn: false, account: null, state: null, autoLogin, dataRoot };
  }
  let userKey;
  try {
    userKey = userStateStore.resolveUserKey(account.data);
  } catch {
    return { ok: true, loggedIn: false, account: null, state: null, autoLogin, dataRoot };
  }
  const index = await userStateStore.readIndex(userKey).catch(() => null);
  const modules = {};
  if (index) {
    for (const name of ['assignments', 'schedule', 'grades', 'attachments']) {
      const document = await userStateStore.readModule(userKey, name).catch(() => null);
      if (document?.data) modules[name] = document.data;
    }
  }
  return {
    ok: true,
    loggedIn: true,
    account: accountSummary(account.data),
    userKey,
    state: index ? { index, modules } : null,
    autoLogin,
    dataRoot
  };
}

// Debug console IPC
ipcMain.handle('debug:run', async (event, command) => {
  if (!debugTrusted(event)) return { ok: false, lines: ['[FAIL] 请求被拒绝。'] };
  if (typeof command !== 'string' || command.length > 4000) return { ok: false, lines: ['[FAIL] 命令无效或过长。'] };
  if (!debugService) return { ok: false, lines: ['[FAIL] 调试服务尚未准备就绪。'] };
  return debugService.run(command);
});

ipcMain.handle('login-probe:config', async event => {
  if (!debugTrusted(event)) return { ok: false, lines: ['[FAIL] 请求被拒绝。'] };
  if (!loginProbe) return { ok: false, lines: ['[FAIL] 登录测试服务尚未准备就绪。'] };
  return loginProbe.config();
});

ipcMain.handle('login-probe:session', async event => {
  if (!debugTrusted(event)) return { ok: false, lines: ['[FAIL] 请求被拒绝。'] };
  if (!loginProbe) return { ok: false, lines: ['[FAIL] 登录测试服务尚未准备就绪。'] };
  return loginProbe.session();
});

ipcMain.handle('login-probe:start-auth', async (event, payload) => {
  if (!debugTrusted(event)) return { ok: false, lines: ['[FAIL] 请求被拒绝。'] };
  if (!payload || typeof payload !== 'object' || typeof payload.name !== 'string' || typeof payload.password !== 'string') {
    return { ok: false, lines: ['[FAIL] 请输入账号和密码。'] };
  }
  const name = payload.name.trim();
  if (!name || !payload.password) return { ok: false, lines: ['[FAIL] 请输入账号和密码。'] };
  return beginAuth({ name, password: payload.password, returnView: 'debug' });
});

// Home UI IPC
ipcMain.handle('ui:theme', async event => {
  if (!homeTrusted(event)) return { ok: false, theme: DEFAULT_THEME };
  return { ok: true, theme: loadTheme() };
});

ipcMain.handle('ui:home-widgets', async event => {
  if (!homeTrusted(event)) return { ok: false, config: DEFAULT_HOME_WIDGETS };
  return { ok: true, config: loadHomeWidgets() };
});

ipcMain.handle('ui:logout', async event => {
  if (!homeTrusted(event)) return { ok: false, error: '请求被拒绝。' };
  if (authWatcher?.active) authWatcher.stop();
  authContext = null;
  try {
    await schoolSession.clearStorageData();
    await schoolSession.clearCache().catch(() => {});
    if (school && !school.webContents.isDestroyed()) {
      await school.webContents.loadURL('about:blank').catch(() => {});
    }
  } catch (error) {
    console.error('清除校宝会话失败：', error?.message || error);
  }
  activeTab = 'home';
  switchView('home');
  return { ok: true };
});

ipcMain.handle('ui:bootstrap', async event => {
  if (!homeTrusted(event)) return { ok: false, error: '请求被拒绝。', loggedIn: false, autoLogin: { available: false, hasStored: false, accountName: '' } };
  try {
    return await buildHomeSnapshot();
  } catch (error) {
    return { ok: false, error: error?.message || '无法读取用户状态', loggedIn: false, autoLogin: { available: false, hasStored: false, accountName: '' } };
  }
});

ipcMain.handle('ui:start-auth', async (event, payload) => {
  if (!homeTrusted(event)) return { ok: false, lines: ['[FAIL] 请求被拒绝。'] };
  if (!payload || typeof payload !== 'object') return { ok: false, lines: ['[FAIL] 登录参数无效。'] };
  const remember = payload.remember === true;
  const consent = payload.consent === true;
  const useSaved = payload.useSaved === true;
  if (remember && !consent) return { ok: false, lines: ['[FAIL] 请先同意自动登录协议。'] };
  if (remember && !credentialVault.available()) return { ok: false, lines: ['[FAIL] 当前系统安全存储不可用，无法保存自动登录凭据。'] };
  let name = typeof payload.name === 'string' ? payload.name.trim() : '';
  let password = typeof payload.password === 'string' ? payload.password : '';
  if (useSaved) {
    const saved = await credentialVault.loadCredentials();
    if (!saved) return { ok: false, lines: ['[FAIL] 没有可用的已保存凭据，请输入密码。'] };
    if (name && name !== saved.name) return { ok: false, lines: ['[FAIL] 账号与已保存凭据不一致，请输入密码。'] };
    name = saved.name;
    password = saved.password;
  }
  if (!name || !password) return { ok: false, lines: ['[FAIL] 请输入账号和密码。'] };
  if (name.length > 50 || password.length > 256) return { ok: false, lines: ['[FAIL] 账号或密码长度超出限制。'] };
  return beginAuth({
    name, password, returnView: 'home',
    pendingSave: { name, password, remember, consent }
  });
});

ipcMain.handle('ui:sync', async (event, payload) => {
  if (!homeTrusted(event)) return { ok: false, lines: ['[FAIL] 请求被拒绝。'] };
  if (!stateService) return { ok: false, lines: ['[FAIL] 用户状态服务尚未准备就绪。'] };
  const full = Boolean(payload && typeof payload === 'object' && payload.full === true);
  const onProgress = progress => {
    if (homeView && !homeView.webContents.isDestroyed()) {
      homeView.webContents.send('ui:sync-progress', progress);
    }
  };
  try {
    return await stateService.sync({ full, onProgress });
  } catch (error) {
    return { ok: false, lines: [`[FAIL] 同步失败：${error?.message || '未知错误'}`] };
  }
});

ipcMain.handle('ui:set-tab', async (event, tab) => {
  if (!homeTrusted(event)) return { ok: false, error: '请求被拒绝。' };
  if (typeof tab !== 'string' || !PAGE_ID_PATTERN.test(tab)) return { ok: false, error: '未知标签。' };
  activeTab = tab;
  return { ok: true };
});

function pluginDescriptorForRenderer(plugin) {
  if (!plugin || typeof plugin !== 'object') return null;
  const { entryPath, ...rest } = plugin;
  return { ...rest, entryUrl: entryPath ? pathToFileURL(entryPath).href : null };
}

let titlebarThemeRevision = 0;
async function publishTitlebarTheme() {
  const revision = ++titlebarThemeRevision;
  try {
    const shell = win;
    if (!shell || shell.isDestroyed() || !pluginManager) return;
    const contents = shell.webContents;
    const { tokens } = await pluginManager.getActiveTheme();
    if (revision === titlebarThemeRevision && win === shell && !contents.isDestroyed()
        && contents.getURL() === pathToFileURL(shellFile).href) {
      contents.send('shell:theme-titlebar', tokens.titlebar ?? null);
    }
  } catch (error) {
    console.error('无法同步标题栏主题：', error);
  }
}

ipcMain.handle('theme:get-active', async event => {
  if (!homeTrusted(event)) return { ok: false, message: '请求被拒绝。' };
  if (!pluginManager) return { ok: false, message: '插件管理器尚未准备就绪。' };
  try {
    return { ok: true, theme: await pluginManager.getActiveTheme() };
  } catch (error) {
    return { ok: false, message: error?.message || '读取主题失败。' };
  }
});

ipcMain.handle('theme:set-active', async (event, payload) => {
  if (!homeTrusted(event)) return { ok: false, message: '请求被拒绝。' };
  if (!pluginManager) return { ok: false, message: '插件管理器尚未准备就绪。' };
  try {
    const result = await pluginManager.setActiveTheme(payload?.id);
    if (result.ok) await publishTitlebarTheme();
    return result;
  } catch (error) {
    return { ok: false, message: error?.message || '应用主题失败。' };
  }
});

ipcMain.handle('plugin:list', async event => {
  if (!homeTrusted(event)) return { ok: false, message: '请求被拒绝。' };
  if (!pluginManager) return { ok: false, message: '插件管理器尚未准备就绪。' };
  try {
    const plugins = (await pluginManager.listPlugins()).map(pluginDescriptorForRenderer).filter(Boolean);
    const sources = await pluginManager.getSources();
    return { ok: true, plugins, sources: Array.isArray(sources) ? sources : [] };
  } catch (error) {
    return { ok: false, message: error?.message || '读取插件列表失败。' };
  }
});

ipcMain.handle('plugin:search', async (event, payload) => {
  if (!homeTrusted(event)) return { ok: false, items: [], errors: ['请求被拒绝。'], message: '请求被拒绝。' };
  if (!pluginManager) return { ok: false, items: [], errors: [], message: '插件管理器尚未准备就绪。' };
  const sourceId = typeof payload?.sourceId === 'string' ? payload.sourceId.slice(0, 40) : '';
  const query = typeof payload?.query === 'string' ? payload.query.trim().slice(0, 200) : '';
  try {
    return await pluginManager.search({ sourceId, query });
  } catch (error) {
    return { ok: false, items: [], errors: [], message: error?.message || '搜索插件失败。' };
  }
});

ipcMain.handle('plugin:install', async (event, payload) => {
  if (!homeTrusted(event)) return { ok: false, message: '请求被拒绝。' };
  if (!pluginManager) return { ok: false, message: '插件管理器尚未准备就绪。' };
  const sourceId = typeof payload?.sourceId === 'string' ? payload.sourceId.slice(0, 40) : '';
  const spec = typeof payload?.spec === 'string' ? payload.spec.trim().slice(0, 2000) : '';
  if (!sourceId || !spec) return { ok: false, message: '请选择插件源并填写包名或地址。' };
  try {
    const result = await pluginManager.install({ sourceId, spec });
    if (result?.plugin?.kind === 'theme') await publishTitlebarTheme();
    if (result?.plugin) result.plugin = pluginDescriptorForRenderer(result.plugin);
    return result;
  } catch (error) {
    return { ok: false, message: error?.message || '安装插件失败。' };
  }
});

ipcMain.handle('plugin:set-enabled', async (event, payload) => {
  if (!homeTrusted(event)) return { ok: false, message: '请求被拒绝。' };
  if (!pluginManager) return { ok: false, message: '插件管理器尚未准备就绪。' };
  const id = typeof payload?.id === 'string' ? payload.id.slice(0, 40) : '';
  if (!id || !PAGE_ID_PATTERN.test(id)) return { ok: false, message: '插件 ID 无效。' };
  try {
    const result = await pluginManager.setEnabled(id, payload?.enabled === true);
    if (result?.plugin?.kind === 'theme') await publishTitlebarTheme();
    if (result?.plugin) result.plugin = pluginDescriptorForRenderer(result.plugin);
    return result;
  } catch (error) {
    return { ok: false, message: error?.message || '修改插件状态失败。' };
  }
});

ipcMain.handle('plugin:uninstall', async (event, payload) => {
  if (!homeTrusted(event)) return { ok: false, message: '请求被拒绝。' };
  if (!pluginManager) return { ok: false, message: '插件管理器尚未准备就绪。' };
  const id = typeof payload?.id === 'string' ? payload.id.slice(0, 40) : '';
  if (!id || !PAGE_ID_PATTERN.test(id)) return { ok: false, message: '插件 ID 无效。' };
  try {
    const result = await pluginManager.uninstall(id);
    await publishTitlebarTheme();
    return result;
  } catch (error) {
    return { ok: false, message: error?.message || '卸载插件失败。' };
  }
});

ipcMain.handle('ui:open-debug', async event => {
  if (!homeTrusted(event)) return { ok: false, error: '请求被拒绝。' };
  switchView('debug');
  return { ok: true };
});

ipcMain.handle('ui:open-school', async event => {
  if (!homeTrusted(event)) return { ok: false, error: '请求被拒绝。' };
  switchView('school');
  return { ok: true };
});

ipcMain.handle('ui:open-data', async event => {
  if (!homeTrusted(event)) return { ok: false, error: '请求被拒绝。' };
  try {
    const failure = await shell.openPath(dataRoot);
    return failure ? { ok: false, error: failure } : { ok: true };
  } catch (error) {
    return { ok: false, error: error?.message || '无法打开数据目录' };
  }
});

ipcMain.handle('ui:forget-auto-login', async event => {
  if (!homeTrusted(event)) return { ok: false, error: '请求被拒绝。' };
  try {
    await credentialVault.clear();
    return { ok: true, autoLogin: await credentialVault.getInfo() };
  } catch (error) {
    return { ok: false, error: error?.message || '无法清除自动登录凭据' };
  }
});

ipcMain.on('shell:action', (event, action) => {
  if (!trusted(event, win?.webContents, shellFile)) return;
  switch (action) {
    case 'home': switchView('home'); break;
    case 'minimize': win.minimize(); break;
    case 'maximize': if (win.isMaximized()) win.unmaximize(); else win.maximize(); break;
    case 'close': win.close(); break;
    case 'check-update':
      if (updateReady) notify('新版已下载，可重启安装。');
      else if (updatesEnabled) autoUpdater.checkForUpdates().catch(() => notify('更新检查失败，请稍后重试。'));
      else notify('当前构建未配置签名更新。');
      break;
    case 'install-update': if (updateReady) autoUpdater.quitAndInstall(); break;
  }
});

function attachEditMenu(contents) {
  contents.on('context-menu', (_event, params) => {
    if (!win) return;
    const flags = params.editFlags || {};
    const items = [];
    if (params.isEditable) items.push({ label: '剪切', role: 'cut', enabled: Boolean(flags.canCut) });
    items.push({ label: '复制', role: 'copy', enabled: Boolean(flags.canCopy) });
    if (params.isEditable) items.push({ label: '粘贴', role: 'paste', enabled: Boolean(flags.canPaste) });
    items.push({ type: 'separator' }, { label: '全选', role: 'selectAll' });
    Menu.buildFromTemplate(items).popup({ window: win });
  });
}

function createWindow() {
  win = new BrowserWindow({ width: 1280, height: 860, minWidth: 900, minHeight: 600, frame: false, show: false,
    webPreferences: { ...secure, preload: path.join(__dirname, 'shell-preload.cjs') } });
  homeView = new WebContentsView({ webPreferences: { ...secure, partition: 'persist:assosar-ui', preload: path.join(__dirname, 'home-preload.cjs') } });
  school = new WebContentsView({ webPreferences: { ...secure, session: schoolSession } });
  debugView = new WebContentsView({ webPreferences: { ...secure, partition: 'persist:assosar-debug', preload: path.join(__dirname, 'debug-preload.cjs') } });
  lockLocal(win.webContents);
  lockLocal(homeView.webContents);
  lockLocal(debugView.webContents);
  attachEditMenu(homeView.webContents);
  attachEditMenu(debugView.webContents);
  school.webContents.on('will-navigate', event => {
    if (!schoolURL(event.url)) { event.preventDefault(); notify('已阻止跳转到非校宝学生端网址。'); }
  });
  school.webContents.on('will-redirect', event => {
    if (event.isMainFrame && !schoolURL(event.url)) { event.preventDefault(); notify('校宝请求跳转到其他站点，当前版本未允许该登录跳转。'); }
  });
  school.webContents.setWindowOpenHandler(({ url }) => {
    if (schoolURL(url)) school.webContents.loadURL(url).catch(() => notify('校宝页面加载失败。'));
    else notify('已阻止打开非校宝学生端的新窗口。');
    return { action: 'deny' };
  });
  win.contentView.addChildView(homeView);
  win.contentView.addChildView(school);
  win.contentView.addChildView(debugView);
  homeView.setVisible(true);
  school.setVisible(false);
  debugView.setVisible(false);
  bounds();
  win.on('resize', bounds);
  win.once('ready-to-show', () => win.show());
  const views = [homeView, school, debugView];
  win.on('closed', () => {
    authWatcher?.stop();
    authContext = null;
    for (const view of views) if (!view.webContents.isDestroyed()) view.webContents.close();
    win = homeView = school = debugView = null;
  });
  win.webContents.on('did-finish-load', () => { void publishTitlebarTheme(); });
  const shellLoaded = win.loadFile(shellFile);
  const homeLoaded = homeView.webContents.loadFile(homeFile);
  const debugLoaded = debugView.webContents.loadFile(debugFile);
  if (smoke) {
    Promise.all([shellLoaded, homeLoaded, debugLoaded]).then(async () => {
      const shell = await win.webContents.executeJavaScript(`Boolean(window.desktopShell && document.getElementById('homeButton') && document.querySelector('[data-action=home]') && !document.querySelector('[data-tab]'))`);
      const home = await homeView.webContents.executeJavaScript(`(async () => {
        const start = Date.now();
        const pageIds = ['home', 'assignments', 'schedule', 'grades', 'market', 'settings'];
        while (Date.now() - start < 10000) {
          const pagesReady = window.AssosarPlugins && pageIds.every(id => window.AssosarPlugins.pages.has(id));
          const widgetsReady = window.AssosarPlugins && window.AssosarPlugins.widgets.has('clock');
          const navReady = document.querySelectorAll('[data-nav-tab]').length === 6;
          if (pagesReady && widgetsReady && navReady) break;
          await new Promise(resolve => setTimeout(resolve, 120));
        }
        return Boolean(window.assosarUI && window.AssosarPlugins && pageIds.every(id => window.AssosarPlugins.pages.has(id)) && window.AssosarPlugins.widgets.has('clock') && document.querySelectorAll('[data-nav-tab]').length === 6 && document.getElementById('loginForm') && document.getElementById('syncProgress') && document.getElementById('appBackground') && document.getElementById('pluginRoot') && document.getElementById('contentMain').hidden && document.getElementById('logoutButton'));
      })()`);
      const debug = await debugView.webContents.executeJavaScript(`Boolean(window.assosarDebug && document.getElementById('command'))`);
      if (!shell || !home || !debug) {
        throw new Error('Desktop smoke assertions failed: ' + JSON.stringify({ shell, home, debug }));
      }
      console.log('Desktop smoke passed: shell home button, home nav/login, debug console.');
      if (themeSmoke) await require('./theme-electron.smoke.cjs').run({
        mode: themeSmoke, home: homeView.webContents, shell: win.webContents
      });
      app.exit(0);
    }).catch(error => { console.error(error); app.exit(1); });
    setTimeout(() => app.exit(1), 20_000).unref();
  } else {
    shellLoaded.catch(error => { console.error(error); if (!win?.webContents.getURL()) app.quit(); });
    homeLoaded.catch(error => { console.error(error); });
    debugLoaded.catch(error => { console.error(error); notify('调试台加载失败。'); });
  }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    schoolSession = session.fromPartition('persist:assosar-school');
    schoolSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    schoolSession.setPermissionCheckHandler(() => false);
    registry = loadRegistry();
    const githubSource = registry.resource('github.assets')?.source;
    if (!githubSource || typeof githubSource.owner !== 'string' || typeof githubSource.repo !== 'string') {
      throw new Error('资源索引缺少 github.assets.source（owner/repo）');
    }
    resourceRoot = resolveResourceRoot();
    resourcesClient = createGithubClient({
      source: { owner: githubSource.owner, repo: githubSource.repo },
      resourceRoot,
      fetchImpl: (url, options) => net.fetch(url, options),
      downloadFetchImpl: async (url, options) => {
        try {
          return await globalThis.fetch(url, options);
        } catch (error) {
          if (options?.signal?.aborted) throw error;
          return await net.fetch(url, options);
        }
      }
    });
    schoolApi = createSchoolApi({
      registry,
      schoolFetch: (url, options = {}) => schoolSession.fetch(url, {
        credentials: 'include', useSessionCookies: true, redirect: 'manual', cache: 'no-store',
        ...options, signal: AbortSignal.timeout(15_000)
      })
    });
    loginProbe = createLoginProbe({ schoolApi });
    dataRoot = resolveDataRoot();
    pluginManager = createPluginManager({
      appDir: app.getAppPath(),
      dataRoot,
      fetchImpl: (url, options) => net.fetch(url, options)
    });
    credentialVault = createCredentialVault({ dataRoot, safeStorage });
    userStateStore = createUserStateStore({ dataRoot });
    schoolSync = createSchoolSync({
      schoolApi,
      store: userStateStore,
      siteBase: registry.findOperation('school.account.get')?.baseUrl
    });
    stateService = createUserStateService({ store: userStateStore, schoolSync });
    authWatcher = createAuthWatcher({
      checkSession: () => schoolApi.call('school.account.get'),
      shouldContinue: () => currentView === 'school',
      onSuccess: async () => {
        const context = authContext;
        authContext = null;
        if (context?.pendingSave) {
          try {
            if (context.pendingSave.remember && context.pendingSave.consent) {
              await credentialVault.save({ name: context.pendingSave.name, password: context.pendingSave.password });
            } else {
              await credentialVault.clear();
            }
          } catch (error) {
            console.error('保存自动登录凭据失败：', error?.message || error);
          }
        }
        const target = context?.returnView === 'home' ? 'home' : 'debug';
        switchView(target);
        if (target === 'debug' && debugView && !debugView.webContents.isDestroyed()) {
          debugView.webContents.send('login-probe:event', {
            lines: ['== 登录认证 ==', '[PASS] 检测到校宝登录成功，已自动返回调试台。']
          });
        }
        notify('已检测到校宝登录成功。');
      },
      onTimeout: () => {
        const context = authContext;
        authContext = null;
        if (context?.returnView === 'home') {
          switchView('home');
          if (homeView && !homeView.webContents.isDestroyed()) {
            homeView.webContents.send('ui:message', { text: '等待校宝登录超时，请重新认证。', level: 'warn' });
          }
        } else {
          notify('等待校宝登录超时，已停止监听；可重新点击「前往认证」。');
          if (debugView && !debugView.webContents.isDestroyed()) {
            debugView.webContents.send('login-probe:event', {
              lines: ['== 登录认证 ==', '[WARN] 等待校宝登录超时（5 分钟），已停止监听。']
            });
          }
        }
      }
    });
    debugService = createDebugService({
      resourcesClient,
      resourceRoot,
      schoolApi,
      registry,
      stateService,
      appInfo: {
        name: 'AssosarHybrid', version: app.getVersion(), electron: process.versions.electron,
        node: process.versions.node, packaged: app.isPackaged
      },
      openFolder: directory => shell.openPath(directory),
      openSchool: () => { if (win) switchView('school'); }
    });
    if (loginProbeConfigMode) {
      const result = await loginProbe.config();
      console.log(result.lines.join('\n'));
      app.exit(result.ok ? 0 : 1);
      return;
    }
    if (stateSyncMode) {
      let result;
      try {
        result = await stateService.sync();
      } catch (error) {
        result = { ok: false, lines: [`[FAIL] 用户状态同步失败：${error?.message || '未知错误'}`] };
      }
      console.log(result.lines.join('\n'));
      app.exit(result.ok ? 0 : 1);
      return;
    }
    if (selftestMode) {
      let result;
      try {
        result = await debugService.run(`selftest ${selftestFilter}`);
      } catch (error) {
        result = { ok: false, lines: [`[FAIL] 自检执行失败：${error?.message || '未知错误'}`] };
      }
      const output = result.lines.join('\n');
      console.log(output);
      try {
        await fsp.mkdir(resourceRoot, { recursive: true });
        await fsp.writeFile(path.join(resourceRoot, 'selftest-report.txt'), `${new Date().toISOString()}\n${output}\n`, 'utf8');
      } catch (error) {
        console.error(error?.message || error);
      }
      app.exit(result.ok ? 0 : 1);
      return;
    }
    createWindow();
    updatesEnabled = hasSignedUpdateFeed();
    if (updatesEnabled) {
      autoUpdater.autoDownload = true;
      autoUpdater.autoInstallOnAppQuit = false;
      autoUpdater.allowPrerelease = false;
      autoUpdater.allowDowngrade = false;
      autoUpdater.on('checking-for-update', () => notify('正在检查更新…'));
      autoUpdater.on('update-available', () => notify('正在下载新版…'));
      autoUpdater.on('update-not-available', () => notify('当前已是最新版本。'));
      autoUpdater.on('update-downloaded', () => { updateReady = true; notify('新版已下载，可重启安装。'); });
      autoUpdater.on('error', () => notify('无法检查或下载更新。'));
      const timer = setTimeout(() => autoUpdater.checkForUpdates().catch(() => {}), 10_000);
      timer.unref();
    }
  }).catch(error => {
    console.error(error);
    app.exit(1);
  });
}
app.on('window-all-closed', () => app.quit());
