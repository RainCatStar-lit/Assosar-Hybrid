'use strict';

const $ = id => document.getElementById(id);
const ui = window.assosarUI;

const els = {
  appBackground: $('appBackground'),
  sidePanel: $('sidePanel'),
  loginPane: $('loginPane'),
  accountRail: $('accountRail'),
  sideNav: $('sideNav'),
  contentMain: $('contentMain'),
  contentHeader: $('contentHeader'),
  pluginRoot: $('pluginRoot'),
  loginForm: $('loginForm'),
  account: $('loginAccount'),
  password: $('loginPassword'),
  loginButton: $('loginButton'),
  loginButtonText: $('loginButtonText'),
  loginMessage: $('loginMessage'),
  autoToggle: $('autoLoginToggle'),
  consent: $('autoLoginConsent'),
  openAgreement: $('openAgreement'),
  railAvatar: $('railAvatar'),
  railName: $('railName'),
  railSchool: $('railSchool'),
  logoutButton: $('logoutButton'),
  pageTitle: $('pageTitle'),
  contentSubtitle: $('contentSubtitle'),
  syncInfo: $('syncInfo'),
  syncButton: $('syncButton'),
  syncFullButton: $('syncFullButton'),
  syncProgress: $('syncProgress'),
  syncProgressText: $('syncProgressText'),
  syncProgressPercent: $('syncProgressPercent'),
  syncProgressBar: $('syncProgressBar'),
  contentMessage: $('contentMessage'),
  agreementModal: $('agreementModal'),
  agreementAccept: $('agreementAccept'),
  agreementCancel: $('agreementCancel')
};

const pluginRegistry = window.AssosarPlugins = {
  pages: new Map(),
  widgets: new Map(),
  registerPage(id, render) {
    if (typeof id === 'string' && typeof render === 'function') this.pages.set(id, render);
  },
  registerWidget(type, render) {
    if (typeof type === 'string' && typeof render === 'function') this.widgets.set(type, render);
  }
};

let snapshot = null;
let savedInfo = { available: true, hasStored: false, accountName: '' };
let currentTab = 'home';
let allPlugins = [];
let activePagePlugins = [];
let pluginSources = [];
let homeWidgetsConfig = { widgets: [{ id: 'clock', type: 'clock', enabled: true, locale: 'zh-CN' }] };
let homeWidgetCleanups = [];
let syncing = false;
let loading = false;
let autoSyncAttempted = false;
let loginStateInitialized = false;
let pendingToggleEnable = false;
let loadToken = 0;
let pluginLoadSeq = 0;
let hideProgressTimer = null;

// Only the host maps validated theme data to its own CSS properties. Plugins never provide CSS.
const THEME_COLORS = ['background', 'surface', 'surfaceRaised', 'text', 'muted', 'border', 'accent', 'accentHover', 'accentText', 'titlebar', 'sidebar', 'focus', 'danger', 'overlayTint'];
const THEME_PX = ['radiusControl', 'radiusPanel', 'radiusPill', 'spacing', 'railWidth', 'railExpandedWidth'];
const THEME_LAYOUT = {
  clock: ['bottom-right', 'bottom-left', 'top-right', 'top-left'],
  contentWidth: ['full', 'reading'],
  loginPlacement: ['center', 'left', 'right'],
  panelStyle: ['solid', 'frosted']
};
let pageMotionMs = 0;
let pageAnimation = null;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
reducedMotion.addEventListener('change', () => { if (reducedMotion.matches) pageAnimation?.cancel(); });
const kebab = name => name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());

function make(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  return element;
}
function clear(element) {
  while (element && element.firstElementChild) element.firstElementChild.remove();
}
function asText(value) {
  return typeof value === 'string' ? value : '';
}
function firstText(...values) {
  for (const value of values) if (typeof value === 'string' && value.trim()) return value.trim();
  return '';
}
function displayDateTime(value) {
  const text = asText(value);
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}` : text;
}
function timeOnly(value) {
  const match = asText(value).match(/[ T](\d{2}:\d{2})/);
  return match ? match[1] : '';
}
function dateOnly(value) {
  const match = asText(value).match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}
function formatDateHeading(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date || '未定日期';
  const parsed = new Date(`${date}T00:00:00+08:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed.toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', weekday: 'short' });
}
function formatTime(value) {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  return parsed.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}
function personName(value) {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') return firstText(value.name, value.teacherName, value.eName, value.teacherEName);
  return '';
}
function peopleText(value) {
  if (Array.isArray(value)) return value.map(personName).filter(Boolean).join('、');
  return personName(value);
}
function setMessage(element, text, kind = '') {
  element.textContent = text || '';
  element.className = `${element === els.loginMessage ? 'login-message' : 'content-message'}${kind ? ' ' + kind : ''}`;
}
function setLoginMessage(text, kind = '') { setMessage(els.loginMessage, text, kind); }
function setContentMessage(text, kind = '') { setMessage(els.contentMessage, text, kind); }

function activePagePlugin() {
  return activePagePlugins.find(plugin => plugin.id === currentTab) || activePagePlugins[0] || null;
}

const ICONS = {
  home: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11l8-7 8 7"/><path d="M6 10v10h12V10"/><path d="M10 20v-6h4v6"/></svg>',
  assignments: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6l1 2h3v14H5V6h3z"/><path d="M9 12h6M9 16h6"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15"/><path d="M8 3v4M16 3v4M4 10h16"/></svg>',
  chart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h16M7 20v-7M12 20V5M17 20v-10"/></svg>',
  store: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9l2-5h12l2 5"/><path d="M4 9v11h16V9"/><path d="M4 9h16"/><path d="M9 20v-6h6v6"/></svg>',
  gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4"/></svg>',
  puzzle: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6v4h4v6h-4v6H9v-6H5V8h4z"/></svg>'
};

function updateNavCurrent() {
  for (const button of els.sideNav.querySelectorAll('[data-nav-tab]')) {
    if (button.dataset.navTab === currentTab) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
}
function rebuildNav() {
  clear(els.sideNav);
  for (const plugin of activePagePlugins) {
    const button = make('button', 'nav-item');
    button.type = 'button';
    button.dataset.navTab = plugin.id;
    const label = plugin.title || plugin.name || plugin.id;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = ICONS[plugin.icon] || ICONS.puzzle;
    button.append(make('span', 'nav-label', label));
    button.addEventListener('click', () => {
      switchTab(plugin.id);
      if (ui?.setTab) void ui.setTab(plugin.id);
    });
    els.sideNav.append(button);
  }
  updateNavCurrent();
}

function cleanupHomeWidgets() {
  for (const cleanup of homeWidgetCleanups) {
    try { cleanup(); } catch { /* plugin cleanup must not break the host */ }
  }
  homeWidgetCleanups = [];
}
function renderHomeWidgetsInto(container) {
  cleanupHomeWidgets();
  clear(container);
  const enabledWidgetPlugins = allPlugins.filter(plugin =>
    plugin && plugin.valid !== false && plugin.enabled !== false && plugin.kind === 'widget' && plugin.widgetType);
  const allowedTypes = new Set(enabledWidgetPlugins.map(plugin => plugin.widgetType));
  const widgets = Array.isArray(homeWidgetsConfig?.widgets) ? homeWidgetsConfig.widgets : [];
  for (const widget of widgets) {
    if (!widget || widget.enabled === false || !allowedTypes.has(widget.type)) continue;
    const renderWidget = pluginRegistry.widgets.get(widget.type);
    if (typeof renderWidget !== 'function') continue;
    const wrapper = make('div', `home-widget home-widget-${widget.type}`);
    container.append(wrapper);
    try {
      const cleanup = renderWidget(wrapper, widget, { make, clear });
      if (typeof cleanup === 'function') homeWidgetCleanups.push(cleanup);
    } catch (error) {
      wrapper.remove();
      console.error(`首页小组件 ${widget.type} 渲染失败：`, error);
    }
  }
}
async function loadHomeWidgetConfig() {
  if (!ui?.getHomeWidgets) return;
  try {
    const result = await ui.getHomeWidgets();
    if (result?.ok && result.config && Array.isArray(result.config.widgets)) homeWidgetsConfig = result.config;
  } catch {
    // Keep the default config; the home page still works with plain background.
  }
}

function createPageContext() {
  return {
    container: els.pluginRoot,
    make, clear, asText, firstText, displayDateTime, timeOnly, dateOnly, formatDateHeading, formatTime, personName, peopleText,
    getSnapshot: () => snapshot,
    getSavedInfo: () => savedInfo,
    getPlugins: () => allPlugins,
    getSources: () => pluginSources,
    setContentMessage,
    runSync: options => runSync(options),
    isSyncing: () => syncing,
    openData: () => ui.openData(),
    openDebug: () => ui.openDebug(),
    openSchool: () => ui.openSchool(),
    forgetSavedCredentials: () => clearSavedCredentials({ message: false }),
    renderHomeWidgets: container => renderHomeWidgetsInto(container),
    reloadPlugins: () => reloadPlugins(),
    getActiveTheme: () => ui.getActiveTheme(),
    setActiveTheme: id => selectTheme(id),
    refreshActiveTheme: () => refreshActiveTheme(),
    rerender: () => renderActivePage()
  };
}

function updateChrome() {
  const page = activePagePlugin();
  const bare = page?.bare === true;
  els.contentHeader.hidden = bare || !snapshot?.loggedIn;
  els.contentMain.classList.toggle('bare-view', bare);
  els.pageTitle.textContent = page?.title || page?.name || '';
  els.contentSubtitle.textContent = page?.subtitle || '';
  updateSyncUi();
}
function showPluginError(message) {
  clear(els.pluginRoot);
  const note = make('div', 'empty-note');
  note.append(make('strong', '', '插件未加载'), make('span', '', message));
  els.pluginRoot.append(note);
}
function renderActivePage() {
  cleanupHomeWidgets();
  clear(els.pluginRoot);
  updateNavCurrent();
  updateChrome();
  if (!snapshot?.loggedIn) return;
  const page = activePagePlugin();
  if (!page) {
    showPluginError('没有可用的页面插件，请检查插件列表。');
    return;
  }
  const render = pluginRegistry.pages.get(page.id);
  if (typeof render !== 'function') {
    showPluginError(`页面插件「${page.title || page.id}」的入口没有注册。`);
    return;
  }
  try {
    const result = render(createPageContext());
    if (result && typeof result.catch === 'function') {
      result.catch(error => {
        console.error(`页面插件 ${page.id} 渲染失败：`, error);
        if (els.pluginRoot.childElementCount === 0) showPluginError(`插件「${page.title || page.id}」渲染失败：${error?.message || '未知错误'}`);
      });
    }
  } catch (error) {
    console.error(`页面插件 ${page.id} 渲染失败：`, error);
    showPluginError(`插件「${page.title || page.id}」渲染失败：${error?.message || '未知错误'}`);
  }
}
function switchTab(tab, { force = false } = {}) {
  if (!force && tab === currentTab && activePagePlugins.some(plugin => plugin.id === tab) && els.pluginRoot.childElementCount) return;
  const requested = tab;
  const exists = activePagePlugins.some(plugin => plugin.id === tab);
  if (!exists) {
    if (activePagePlugins.length === 0) {
      currentTab = typeof tab === 'string' && tab ? tab : 'home';
      updateNavCurrent();
      updateChrome();
      return;
    }
    tab = activePagePlugins[0].id;
  }
  const previous = currentTab;
  currentTab = tab;
  updateNavCurrent();
  updateChrome();
  renderActivePage();
  if (previous !== tab) {
    pageAnimation?.cancel();
    pageAnimation = null;
    if (snapshot?.loggedIn && pageMotionMs > 0 && !reducedMotion.matches) {
      const index = id => activePagePlugins.findIndex(plugin => plugin.id === id);
      const shift = index(tab) > index(previous) ? 16 : -16;
      pageAnimation = els.pluginRoot.animate([
        { opacity: 0, transform: `translateY(${shift}px)` },
        { opacity: 1, transform: 'translateY(0)' }
      ], { duration: pageMotionMs, easing: 'cubic-bezier(.2,.75,.3,1)' });
    }
  }
  if (currentTab !== requested && ui?.setTab) void ui.setTab(currentTab);
}

async function loadPluginScript(plugin) {
  const base = plugin.entryUrl;
  if (!base) return false;
  const separator = base.includes('?') ? '&' : '?';
  const cacheBusted = `${base}${separator}v=${encodeURIComponent(plugin.version || '0')}&t=${Date.now()}`;
  const load = url => new Promise(resolve => {
    const script = document.createElement('script');
    script.src = url;
    script.async = false;
    script.onload = () => { script.remove(); resolve(true); };
    script.onerror = () => { script.remove(); resolve(false); };
    document.head.append(script);
  });
  let loaded = await load(cacheBusted);
  if (!loaded) loaded = await load(base);
  if (!loaded) console.error(`插件脚本加载失败：${plugin.id}`);
  return loaded;
}
async function loadPlugins() {
  const seq = ++pluginLoadSeq;
  let result;
  try {
    result = await ui.listPlugins();
  } catch (error) {
    activePagePlugins = [];
    rebuildNav();
    return false;
  }
  if (seq !== pluginLoadSeq) return false;
  if (!result?.ok) {
    activePagePlugins = [];
    rebuildNav();
    return false;
  }
  const plugins = Array.isArray(result.plugins) ? result.plugins : [];
  const sources = Array.isArray(result.sources) ? result.sources : [];
  const pagePlugins = plugins
    .filter(plugin => plugin && plugin.valid !== false && plugin.enabled !== false && plugin.kind === 'page' && plugin.entryUrl)
    .sort((left, right) => (Number.isFinite(Number(left.order)) ? Number(left.order) : 100) - (Number.isFinite(Number(right.order)) ? Number(right.order) : 100) || String(left.id).localeCompare(String(right.id)));
  const scriptPlugins = plugins.filter(plugin =>
    plugin && plugin.valid !== false && plugin.enabled !== false && plugin.entryUrl && (plugin.kind === 'page' || plugin.kind === 'widget'));
  for (const plugin of scriptPlugins) await loadPluginScript(plugin);
  if (seq !== pluginLoadSeq) return false;
  allPlugins = plugins;
  pluginSources = sources;
  activePagePlugins = pagePlugins;
  if (!activePagePlugins.some(plugin => plugin.id === currentTab)) {
    currentTab = activePagePlugins[0]?.id || 'home';
    if (ui?.setTab) void ui.setTab(currentTab);
  }
  rebuildNav();
  updateChrome();
  return true;
}
async function reloadPlugins() {
  const loaded = await loadPlugins();
  if (!loaded) {
    showPluginError('刷新插件列表失败。');
    return;
  }
  switchTab(currentTab, { force: true });
}

function updateSyncUi() {
  const loggedIn = Boolean(snapshot?.loggedIn);
  const page = activePagePlugin();
  const showActions = loggedIn && page?.sync === true;
  els.syncButton.hidden = !showActions;
  els.syncFullButton.hidden = !showActions;
  els.syncInfo.hidden = !showActions;
  els.syncButton.disabled = syncing || !loggedIn;
  els.syncFullButton.disabled = syncing || !loggedIn;
  els.syncButton.textContent = syncing ? '同步中…' : '同步数据';
  const lastSync = snapshot?.state?.index?.lastSync;
  els.syncInfo.textContent = lastSync?.finishedAt ? `上次同步 ${formatTime(lastSync.finishedAt)}` : '';
  if (!loggedIn) hideSyncProgress();
}
function showSyncProgress(progress) {
  const percent = Math.max(0, Math.min(100, Number(progress?.percent) || 0));
  els.syncProgress.hidden = false;
  els.syncProgressBar.style.width = `${percent}%`;
  els.syncProgressPercent.textContent = `${Math.round(percent)}%`;
  const count = progress?.stage === 'details' && progress?.total ? ` ${progress.current ?? 0}/${progress.total}` : '';
  els.syncProgressText.textContent = `${progress?.label || '正在同步'}${count}`;
}
function hideSyncProgress() {
  els.syncProgress.hidden = true;
}

function setToggleVisual(on) {
  els.autoToggle.setAttribute('aria-checked', String(Boolean(on)));
}
function toggleIsOn() {
  return els.autoToggle.getAttribute('aria-checked') === 'true';
}
function updateLoginButton() {
  const saved = savedInfo?.hasStored === true;
  const toggleOn = toggleIsOn();
  const account = els.account.value.trim();
  const canUseSaved = saved && toggleOn && els.consent.checked && !els.password.value &&
    (!account || account === savedInfo.accountName);
  els.loginButtonText.textContent = loading ? '正在认证…' : (canUseSaved ? '自动登录' : '进入');
  els.password.placeholder = saved && toggleOn ? '已保存加密凭据，留空自动登录' : '请输入密码';
}
function setLoginLoading(value) {
  loading = value;
  els.loginButton.disabled = value;
  els.loginButton.classList.toggle('loading', value);
  els.account.disabled = value;
  els.password.disabled = value;
  const disablePrefs = value || savedInfo?.available === false;
  els.autoToggle.disabled = disablePrefs;
  els.consent.disabled = disablePrefs;
  if (value) els.loginButtonText.textContent = '正在认证…';
  else updateLoginButton();
}

function applyLoggedIn(account) {
  setLoginLoading(false);
  els.sidePanel.classList.add('collapsed');
  els.loginPane.hidden = true;
  els.accountRail.hidden = false;
  els.sideNav.hidden = false;
  els.logoutButton.hidden = false;
  els.contentMain.hidden = false;
  loginStateInitialized = true;
  const displayName = account?.displayName || '已登录';
  els.railAvatar.textContent = displayName.trim().charAt(0) || 'A';
  els.railName.textContent = displayName;
  els.railSchool.textContent = account?.schoolName || account?.orgName || account?.loginName || '已登录';
  els.accountRail.title = `${displayName}${els.railSchool.textContent ? ' · ' + els.railSchool.textContent : ''}`;
}
function applyLoggedOut() {
  setLoginLoading(false);
  els.sidePanel.classList.remove('collapsed');
  els.loginPane.hidden = false;
  els.accountRail.hidden = true;
  els.sideNav.hidden = true;
  els.logoutButton.hidden = true;
  els.contentMain.hidden = true;
  hideSyncProgress();
  if (currentTab !== 'home') {
    currentTab = 'home';
    updateNavCurrent();
    updateChrome();
    if (ui?.setTab) void ui.setTab('home');
  }
  clear(els.pluginRoot);
}
async function loadBackground() {
  try {
    const result = await ui.getTheme();
    const image = result?.ok && result.theme?.background?.image;
    if (typeof image === 'string' && image) els.appBackground.src = image;
  } catch {
    // Keep the default background already present in the page.
  }
}

function applyActiveTheme(theme) {
  const root = document.documentElement;
  const id = theme?.id || '';
  const tokens = id ? theme.tokens : {};
  const layout = id ? theme.layout : {};
  const assign = (name, value) => {
    const property = `--theme-${kebab(name)}`;
    if (value === undefined) root.style.removeProperty(property);
    else root.style.setProperty(property, value);
  };
  if (id) root.dataset.activeTheme = id;
  else delete root.dataset.activeTheme;
  for (const name of THEME_COLORS) {
    const value = tokens?.[name];
    assign(name, typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : undefined);
  }
  for (const name of [...THEME_PX, 'motionMs', 'backgroundOpacity']) {
    const value = tokens?.[name];
    const unit = name === 'motionMs' ? 'ms' : name === 'backgroundOpacity' ? '' : 'px';
    assign(name, Number.isFinite(value) ? `${value}${unit}` : undefined);
  }
  pageMotionMs = Number.isFinite(tokens?.motionMs) ? tokens.motionMs : 0;
  pageAnimation?.cancel();
  pageAnimation = null;
  const scheme = tokens?.colorScheme;
  assign('colorScheme', ['light', 'dark'].includes(scheme) ? scheme : undefined);
  for (const [name, choices] of Object.entries(THEME_LAYOUT)) {
    const value = layout?.[name];
    const attribute = `data-theme-${kebab(name)}`;
    if (choices.includes(value)) root.setAttribute(attribute, value);
    else root.removeAttribute(attribute);
  }
}

let themeWork = Promise.resolve();
function updateActiveTheme(request) {
  // Preserve request order across settings, market, and background refreshes.
  const operation = themeWork.then(async () => {
    const result = await request();
    if (result?.ok) {
      applyActiveTheme(result.theme);
      allPlugins = allPlugins.map(plugin => plugin.kind === 'theme'
        ? { ...plugin, enabled: plugin.id === result.theme.id } : plugin);
    }
    return result;
  });
  themeWork = operation.then(() => undefined, () => undefined);
  return operation;
}

function refreshActiveTheme() { return updateActiveTheme(() => ui.getActiveTheme()); }
function selectTheme(id) { return updateActiveTheme(() => ui.setActiveTheme(id)); }
function applyAutoLoginState() {
  const available = savedInfo?.available !== false;
  els.autoToggle.disabled = loading || !available;
  els.consent.disabled = loading || !available;
  if (!loginStateInitialized) {
    if (savedInfo?.hasStored) {
      els.account.value = savedInfo.accountName || '';
      els.consent.checked = true;
      setToggleVisual(true);
    } else {
      setToggleVisual(false);
    }
    loginStateInitialized = true;
  }
  if (!available) {
    setToggleVisual(false);
    els.consent.checked = false;
    setLoginMessage('系统安全存储不可用，自动登录开关已禁用。', 'warn');
  } else if (savedInfo?.hasStored) {
    els.password.value = '';
  }
  updateLoginButton();
}

async function clearSavedCredentials({ message = false } = {}) {
  try {
    const result = await ui.forgetAutoLogin();
    if (result?.ok) {
      savedInfo = result.autoLogin || { available: true, hasStored: false, accountName: '' };
      setToggleVisual(false);
      els.consent.checked = false;
      els.password.value = '';
      updateLoginButton();
      if (message) setLoginMessage('已清除已保存的自动登录凭据。', 'info');
      return true;
    }
    if (message) setLoginMessage(result?.error || '无法清除自动登录凭据。', 'error');
  } catch (error) {
    if (message) setLoginMessage(`无法清除自动登录凭据：${error?.message || '未知错误'}`, 'error');
  }
  return false;
}

function applyLoggedInView(account) {
  applyLoggedIn(account);
  updateChrome();
  renderActivePage();
}
async function loadSnapshot({ autoSync = true } = {}) {
  const token = ++loadToken;
  try {
    const result = await ui.bootstrap();
    if (token !== loadToken) return;
    if (!result || !result.ok) {
      setLoginMessage(result?.error || '无法读取应用状态。', 'error');
      return;
    }
    snapshot = result;
    savedInfo = result.autoLogin || { available: true, hasStored: false, accountName: '' };
    if (result.loggedIn) {
      applyLoggedInView(result.account);
      const syncState = result.state?.index;
      const needsAutomaticSync = !result.state ||
        syncState?.lastSync?.ok === false ||
        !syncState?.modules?.['offline-index'];
      if (autoSync && needsAutomaticSync && !autoSyncAttempted) {
        autoSyncAttempted = true;
        void runSync({ auto: true, full: false });
      }
    } else {
      autoSyncAttempted = false;
      applyLoggedOut();
      applyAutoLoginState();
      updateChrome();
      renderActivePage();
    }
    updateSyncUi();
  } catch (error) {
    if (token === loadToken) setLoginMessage(`读取应用状态失败：${error?.message || '未知错误'}`, 'error');
  }
}

function scheduleHideSyncProgress(delay = 900) {
  if (hideProgressTimer) clearTimeout(hideProgressTimer);
  hideProgressTimer = setTimeout(() => {
    hideProgressTimer = null;
    if (!syncing) hideSyncProgress();
  }, delay);
}

async function runSync({ auto = false, full = false } = {}) {
  if (syncing) return;
  syncing = true;
  updateSyncUi();
  showSyncProgress({ label: full ? '准备完整核对…' : (auto ? '准备首次同步…' : '准备同步…'), percent: 0 });
  setContentMessage(full ? '正在完整核对全部作业详情，请稍候…' : (auto ? '正在首次同步账号、课表、作业与成绩…' : '正在同步账号、课表、作业与成绩…'), 'info');
  try {
    const result = await ui.sync({ full });
    showSyncProgress({ label: result?.ok ? '同步完成' : '同步结束（有未完成项）', percent: 100 });
    syncing = false;
    await loadSnapshot({ autoSync: false });
    if (result?.ok) {
      const changed = (result.summary?.changedModules || []).filter(name => name !== 'offline-index' && name !== 'api-state');
      const details = result.summary?.details;
      const selected = Number(details?.selected) || 0;
      if (changed.length === 0 && selected === 0) {
        setContentMessage('同步完成：本地内容已是最新，未发现更新。', 'ok');
      } else if (changed.length === 0) {
        setContentMessage(`同步完成：核对了 ${selected} 项作业详情，未发现内容变化。`, 'ok');
      } else {
        setContentMessage(`同步完成：已更新本地内容，本次核对 ${selected} 项作业详情。`, 'ok');
      }
    } else {
      const problems = (result?.lines || []).filter(line => /^\[(FAIL|WARN)\]/.test(line)).slice(0, 2).join('；');
      setContentMessage(problems ? `同步未完全成功：${problems}` : '同步未完全成功，请点击调试台查看详情。', 'warn');
    }
    scheduleHideSyncProgress();
  } catch (error) {
    syncing = false;
    showSyncProgress({ label: '同步失败', percent: 100 });
    setContentMessage(`同步失败：${error?.message || '未知错误'}`, 'error');
    scheduleHideSyncProgress(1200);
  } finally {
    syncing = false;
    updateSyncUi();
  }
}

function openAgreement(enableAfterAccept = false) {
  pendingToggleEnable = enableAfterAccept;
  els.agreementModal.hidden = false;
  els.agreementAccept.focus();
}
function closeAgreement() {
  pendingToggleEnable = false;
  els.agreementModal.hidden = true;
}
async function onToggleClick() {
  if (loading) return;
  if (savedInfo?.available === false) {
    setLoginMessage('系统安全存储不可用，无法开启自动登录。', 'error');
    return;
  }
  if (toggleIsOn()) {
    setToggleVisual(false);
    await clearSavedCredentials({ message: true });
    return;
  }
  if (!els.consent.checked) {
    openAgreement(true);
    return;
  }
  setToggleVisual(true);
  updateLoginButton();
  setLoginMessage('登录成功后，下次打开可点击“自动登录”。', 'info');
}
async function onConsentChange() {
  if (!els.consent.checked && toggleIsOn()) {
    setToggleVisual(false);
    await clearSavedCredentials({ message: true });
  }
  updateLoginButton();
}

async function submitLogin(event) {
  event.preventDefault();
  if (loading) return;
  const name = els.account.value.trim();
  const password = els.password.value;
  const remember = toggleIsOn();
  const consent = els.consent.checked;
  if (remember && !consent) {
    setLoginMessage('请先勾选同意自动登录协议。', 'error');
    return;
  }
  if (remember && savedInfo?.available === false) {
    setLoginMessage('系统安全存储不可用，无法保存自动登录凭据。', 'error');
    return;
  }
  const useSaved = Boolean(savedInfo?.hasStored && remember && consent && !password && (!name || name === savedInfo.accountName));
  if (!name && !useSaved) {
    setLoginMessage('请输入账号。', 'error');
    els.account.focus();
    return;
  }
  if (!password && !useSaved) {
    setLoginMessage('请输入密码。', 'error');
    els.password.focus();
    return;
  }
  setLoginLoading(true);
  setLoginMessage('正在打开校宝官方认证页面…', 'info');
  try {
    const result = await ui.startAuth({ name, password, useSaved, remember, consent });
    if (!result?.ok) {
      setLoginLoading(false);
      setLoginMessage((result?.lines || []).join(' ') || '无法启动认证。', 'error');
      return;
    }
    els.password.value = '';
  } catch (error) {
    setLoginLoading(false);
    setLoginMessage(`无法启动认证：${error?.message || '未知错误'}`, 'error');
  }
}

function bindEvents() {
  els.loginForm.addEventListener('submit', submitLogin);
  els.account.addEventListener('input', updateLoginButton);
  els.password.addEventListener('input', updateLoginButton);
  els.autoToggle.addEventListener('click', () => { void onToggleClick(); });
  els.consent.addEventListener('change', () => { void onConsentChange(); });
  els.openAgreement.addEventListener('click', () => openAgreement(false));
  els.agreementAccept.addEventListener('click', () => {
    els.consent.checked = true;
    if (pendingToggleEnable) setToggleVisual(true);
    closeAgreement();
    updateLoginButton();
    if (toggleIsOn()) setLoginMessage('已同意自动登录协议；登录成功后会保存加密凭据。', 'info');
  });
  els.agreementCancel.addEventListener('click', closeAgreement);
  els.agreementModal.addEventListener('click', event => {
    if (event.target?.dataset?.closeAgreement === 'true') closeAgreement();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !els.agreementModal.hidden) closeAgreement();
  });
  els.syncButton.addEventListener('click', () => { void runSync({ auto: false, full: false }); });
  els.syncFullButton.addEventListener('click', () => { void runSync({ auto: false, full: true }); });
  els.logoutButton.addEventListener('click', async () => {
    if (els.logoutButton.disabled) return;
    els.logoutButton.disabled = true;
    try {
      const result = await ui.logout();
      if (result && result.ok === false) setContentMessage(result.error || '返回登录页失败。', 'error');
    } catch (error) {
      setContentMessage(`返回登录页失败：${error?.message || '未知错误'}`, 'error');
    } finally {
      els.logoutButton.disabled = false;
    }
  });
}

async function init() {
  bindEvents();
  if (!ui) {
    setLoginMessage('界面接口不可用，请重新打开应用。', 'error');
    return;
  }
  ui.onTab(tab => switchTab(tab));
  ui.onHomeShown(() => {
    setLoginLoading(false);
    if (!snapshot?.loggedIn) setLoginMessage('', '');
    void loadSnapshot({ autoSync: true });
  });
  ui.onMessage(payload => {
    const text = typeof payload === 'string' ? payload : payload?.text;
    if (!text) return;
    if (snapshot?.loggedIn) setContentMessage(text, payload?.level || 'info');
    else setLoginMessage(text, payload?.level || 'info');
  });
  ui.onSyncProgress(progress => {
    if (syncing || progress?.stage === 'done') showSyncProgress(progress);
  });
  await Promise.all([loadBackground(), refreshActiveTheme().catch(() => {})]);
  await loadHomeWidgetConfig();
  await loadPlugins();
  switchTab(currentTab);
  await loadSnapshot({ autoSync: true });
}

void init();
