'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function run({ mode, home, shell }) {
  const evaluate = expression => home.executeJavaScript(expression);
  const titleColor = () => shell.executeJavaScript('getComputedStyle(document.querySelector("header")).backgroundColor');
  async function until(test, label) {
    for (let i = 0; i < 80; i++) {
      if (await test()) return;
      await delay(60);
    }
    throw new Error('超时：' + label);
  }
  const active = () => evaluate('document.documentElement.dataset.activeTheme || null');
  const open = id => evaluate(`document.querySelector('[data-nav-tab="${id}"]').click()`);
  const choose = id => evaluate(`(() => {
    const select = document.getElementById('themeSelect');
    select.value = ${JSON.stringify(id)};
    select.focus();
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const settled = () => evaluate('!document.getElementById("themeSelect").dataset.saving');
  await until(() => evaluate('Boolean(snapshot && !snapshot.loggedIn)'), '测试登录页初始化');
  const builtin = 'flour-paper';
  const classicTitle = 'rgb(27, 29, 34)';
  const paperTitle = 'rgb(242, 236, 227)';
  const initial = mode === 'restore' ? builtin : null;
  await until(async () => (await active()) === initial, '初始主题');
  await until(async () => (await titleColor()) === (initial ? paperTitle : classicTitle), '初始标题栏');
  assert.equal(await evaluate('window.assosarUI.getActiveTheme().then(result => result.theme.id)'), initial);

  // Synthetic workspace snapshot, only in the Electron smoke process. No auth or sync.
  await evaluate(`(() => {
    snapshot = { ...snapshot, loggedIn: true, account: { name: 'UI 测试用户' } };
    applyLoggedInView(snapshot.account);
  })()`);
  await open('settings');
  await until(() => evaluate('Boolean(document.getElementById("themeSelect") && !document.getElementById("themeSelect").disabled)'), '设置主题选项加载');
  if (mode === 'restore') {
    assert.equal(await evaluate('document.getElementById("themeSelect").value'), builtin);
    await choose('');
    await until(async () => (await active()) === null && await settled(), '重开后恢复经典');
    await until(async () => (await titleColor()) === classicTitle, '重开后标题栏恢复');
    console.log('Theme smoke passed: persisted selection and shell on restart, reset to Classic.');
    return;
  }

  const classic = await evaluate(`(() => {
    const select = document.getElementById('themeSelect');
    const draft = document.createElement('input');
    draft.value = 'not saved';
    document.querySelector('.theme-control').append(draft);
    window.themeSmokeNodes = { select, draft, wallpaper: document.getElementById('appBackground') };
    return [getComputedStyle(select).borderRadius, getComputedStyle(document.body).backgroundColor];
  })()`);
  await choose(builtin);
  await until(async () => (await active()) === builtin && await settled(), '热切换 Paper');
  await until(async () => (await titleColor()) === paperTitle, 'Paper 标题栏热切换');
  const paper = await evaluate(`(() => {
    const { select, draft, wallpaper } = window.themeSmokeNodes;
    const style = getComputedStyle(document.querySelector('.settings-card'));
    return {
      same: select === document.getElementById('themeSelect') && document.activeElement === select && draft.isConnected && draft.value === 'not saved' && wallpaper === document.getElementById('appBackground'),
      control: getComputedStyle(select).borderRadius, panel: style.borderRadius, body: getComputedStyle(document.body).backgroundColor,
      frosted: getComputedStyle(document.getElementById('contentMain')).backdropFilter
    };
  })()`);
  assert.deepEqual(paper, { same: true, control: '11px', panel: '21px', body: 'rgb(250, 247, 242)', frosted: 'blur(15px) saturate(1.35)' });
  const captures = process.env.ASSOSAR_THEME_SMOKE_CAPTURES;
  if (captures) {
    try {
      await fs.mkdir(captures, { recursive: true });
      await delay(320);
      const visible = { stayHidden: true, stayAwake: true };
      await fs.writeFile(path.join(captures, 'paper-settings.png'), (await home.capturePage(undefined, visible)).toPNG());
      await fs.writeFile(path.join(captures, 'paper-titlebar.png'), (await shell.capturePage({ x: 0, y: 0, width: 900, height: 46 }, visible)).toPNG());
    } catch (error) {
      console.warn('Optional theme screenshot capture failed:', error.message);
    }
  }
  await choose('');
  await until(async () => (await active()) === null && await settled(), '经典还原');
  await until(async () => (await titleColor()) === classicTitle, '经典标题栏还原');
  assert.deepEqual(await evaluate(`[
    getComputedStyle(window.themeSmokeNodes.select).borderRadius,
    getComputedStyle(document.body).backgroundColor
  ]`), classic);
  assert.equal(await evaluate('document.documentElement.style.getPropertyValue("--theme-radius-control")'), '');

  await choose(builtin);
  await until(async () => (await active()) === builtin && await settled(), 'Paper 动效准备');
  // Force the media setting for deterministic coverage on Windows and CI.
  home.debugger.attach('1.3');
  try {
    const emulate = value => home.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
    await emulate('no-preference');
    const transition = id => evaluate(`(() => {
      switchTab('${id}');
      return pageAnimation && [pageAnimation.effect.getKeyframes()[0].transform, pageAnimation.effect.getTiming().duration];
    })()`);
    assert.deepEqual(await transition('home'), ['translateY(-16px)', 280]);
    assert.deepEqual(await transition('settings'), ['translateY(16px)', 280]);
    await emulate('reduce');
    await until(() => evaluate('reducedMotion.matches'), '减少动态效果媒体偏好');
    assert.equal(await transition('market'), null);
  } finally {
    home.debugger.detach();
  }
  await open('settings');
  await until(() => evaluate('Boolean(document.getElementById("themeSelect") && !document.getElementById("themeSelect").disabled)'), '再次载入外观');
  await choose('');
  await until(async () => (await active()) === null && await settled(), '测试主题安装前恢复经典');

  const rapid = await evaluate(`Promise.all([selectTheme('flour-paper'), refreshActiveTheme(), selectTheme(null), selectTheme('flour-paper'), selectTheme(null)]).then(results => results.map(result => result.theme?.id))`);
  assert.deepEqual(rapid, [builtin, builtin, null, builtin, null]);
  await until(async () => (await active()) === null && (await titleColor()) === classicTitle, '连续热切换后两个渲染层一致');

  const spec = process.env.ASSOSAR_THEME_SMOKE_FIXTURE;
  assert.ok(spec, '测试主题仓库未配置');
  const fixture = 'theme-smoke-fixture';
  const installed = await evaluate(`window.assosarUI.installPlugin({sourceId: 'git', spec: ${JSON.stringify(spec)}})`);
  assert.equal(installed.ok, true, JSON.stringify(installed));
  assert.deepEqual([installed.plugin.kind, installed.plugin.id, installed.plugin.enabled, installed.plugin.entryUrl], ['theme', fixture, false, null]);
  assert.equal(await active(), null);
  await open('market');
  await until(() => evaluate(`Array.from(document.querySelectorAll('.market')).some(node => node.textContent.includes('Theme smoke fixture'))`), '市场显示已安装的测试主题');
  const marketClick = label => evaluate(`(() => {
    const row = [...document.querySelectorAll('.market-installed-row')].find(el => el.querySelector('strong')?.textContent === 'Theme smoke fixture');
    const button = [...(row?.querySelectorAll('button') || [])].find(b => b.textContent === ${JSON.stringify(label)});
    if (!button) throw new Error('市场没有主题操作按钮');
    button.click();
  })()`);
  await marketClick('启用');
  await until(async () => (await active()) === fixture, '市场热启用');
  await until(async () => (await titleColor()) === 'rgb(32, 72, 78)', '测试主题标题栏');
  await open('home');
  const clock = await evaluate(`(() => {
    const node = document.querySelector('.home-widget-clock');
    const panel = document.querySelector('.home-panel');
    const box = node.getBoundingClientRect(); const bounds = panel.getBoundingClientRect();
    return [box.x - bounds.x, box.y - bounds.y, getComputedStyle(document.documentElement).getPropertyValue('--theme-radius-panel').trim()];
  })()`);
  assert.ok(clock[0] >= 0 && clock[0] < 50 && clock[1] >= 0 && clock[1] < 50, JSON.stringify(clock));
  assert.equal(clock[2], '8px');
  await open('market');
  await until(() => evaluate('Boolean(document.querySelector(".market-installed"))'), '市场插件列表');
  await marketClick('卸载');
  await until(async () => (await active()) === null && (await titleColor()) === classicTitle, '卸载活动主题自动退回');
  await open('settings');
  await until(() => evaluate('Boolean(document.getElementById("themeSelect") && !document.getElementById("themeSelect").disabled)'), '重开设置');
  await choose(builtin);
  await until(async () => (await active()) === builtin && await settled(), '准备重启验证');
  console.log('Theme smoke passed: live CSS and titlebar, focus/drafts, Git install inactive, market activation, layout, uninstall fallback.');
}

module.exports = { run };
