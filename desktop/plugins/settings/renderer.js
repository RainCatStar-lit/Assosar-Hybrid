'use strict';

(() => {
  const settingsRow = (ctx, label, value) => {
    const row = ctx.make('div', 'settings-row');
    row.append(ctx.make('span', 'settings-label', label), ctx.make('span', 'settings-value', value || '—'));
    return row;
  };
  const card = (ctx, title) => {
    const element = ctx.make('article', 'settings-card');
    element.append(ctx.make('h3', '', title));
    return element;
  };

  const loadThemeControls = async (ctx, parent) => {
    const label = ctx.make('label', '', '界面主题');
    label.htmlFor = 'themeSelect';
    const select = ctx.make('select', 'market-select');
    select.id = 'themeSelect';
    select.disabled = true;
    select.setAttribute('aria-describedby', 'themeControlStatus');
    const control = ctx.make('div', 'theme-control');
    const status = ctx.make('p', 'settings-note theme-control-status');
    status.id = 'themeControlStatus';
    status.setAttribute('role', 'status');
    const report = (text, error = false) => {
      status.classList.toggle('error', error);
      status.textContent = text;
    };
    control.append(label, select);
    parent.append(control, status);
    const option = (value, text) => {
      const element = ctx.make('option', '', text);
      element.value = value;
      return element;
    };
    select.append(option('', '经典（默认）'));
    let current = '';
    try {
      const [list, active] = await Promise.all([window.assosarUI.listPlugins(), ctx.getActiveTheme()]);
      if (!list?.ok || !active?.ok) throw new Error('无法读取可用主题。');
      for (const theme of list.plugins.filter(plugin => plugin.kind === 'theme' && plugin.valid !== false)) {
        select.append(option(theme.id, theme.name || theme.id));
      }
      current = active.theme.id || '';
      select.value = current;
      select.disabled = false;
    } catch (error) {
      report(error?.message || '无法读取可用主题。', true);
      return;
    }
    select.addEventListener('change', async () => {
      const next = select.value;
      select.setAttribute('aria-busy', 'true');
      // Keep the live control focused and prevent overlapping writes.
      if (select.dataset.saving) { select.value = current; return; }
      select.dataset.saving = 'true';
      try {
        const result = await ctx.setActiveTheme(next || null);
        if (!result?.ok) throw new Error(result?.message || '切换主题失败。');
        current = result.theme.id || '';
        report(current ? '主题已启用，无需重启。' : '已恢复经典主题。');
      } catch (error) {
        report(error?.message || '切换主题失败。', true);
      } finally {
        select.value = current;
        select.removeAttribute('aria-busy');
        delete select.dataset.saving;
      }
    });
  };

  const render = ctx => {
    const snapshot = ctx.getSnapshot();
    const savedInfo = ctx.getSavedInfo();
    const root = ctx.container;
    ctx.clear(root);
    const grid = ctx.make('div', 'settings-grid');
    root.append(grid);

    const appearance = card(ctx, '外观');
    appearance.append(ctx.make('p', 'settings-note', '主题仅更改界面样式和预设布局；切换后保留当前页面，无需重启。更多主题可在插件市场安装。'));
    grid.append(appearance);
    void loadThemeControls(ctx, appearance);

    const accountCard = card(ctx, '当前账号');
    const account = ctx.make('div', 'settings-content');
    if (snapshot?.loggedIn && snapshot.account) {
      account.append(
        settingsRow(ctx, '姓名', snapshot.account.displayName),
        settingsRow(ctx, '账号', snapshot.account.loginName),
        settingsRow(ctx, '学校', snapshot.account.schoolName || snapshot.account.orgName)
      );
    } else {
      account.append(settingsRow(ctx, '状态', '未登录'));
    }
    accountCard.append(account);
    grid.append(accountCard);

    const dataCard = card(ctx, '本地数据');
    dataCard.append(ctx.make('p', 'settings-note', '业务数据保存在本机 JSON；密码和自动登录凭据不写进这些文件。'));
    dataCard.append(ctx.make('p', 'mono', snapshot?.dataRoot || '—'));
    const openDataButton = ctx.make('button', 'ghost-button', '打开数据目录');
    openDataButton.type = 'button';
    openDataButton.addEventListener('click', async () => {
      const result = await ctx.openData();
      if (result && result.ok === false) ctx.setContentMessage(result.error || '无法打开数据目录。', 'error');
    });
    dataCard.append(openDataButton);
    grid.append(dataCard);

    const autoCard = card(ctx, '自动登录');
    let autoText = '当前没有保存自动登录凭据。';
    if (savedInfo?.hasStored) autoText = `已保存加密凭据：${savedInfo.accountName || '已保存账号'}`;
    else if (savedInfo?.available === false) autoText = '系统安全存储不可用，无法保存自动登录凭据。';
    autoCard.append(ctx.make('p', 'settings-note', autoText));
    const clearButton = ctx.make('button', 'ghost-button danger', '清除已保存凭据');
    clearButton.type = 'button';
    clearButton.hidden = !savedInfo?.hasStored;
    clearButton.addEventListener('click', async () => {
      const cleared = await ctx.forgetSavedCredentials();
      if (cleared) {
        ctx.setContentMessage('已清除保存的自动登录凭据。', 'ok');
        ctx.rerender();
      }
    });
    autoCard.append(clearButton);
    grid.append(autoCard);

    const toolsCard = card(ctx, '工具');
    const actions = ctx.make('div', 'settings-actions');
    const debugButton = ctx.make('button', 'ghost-button', '打开调试台');
    debugButton.type = 'button';
    debugButton.addEventListener('click', () => { void ctx.openDebug(); });
    const schoolButton = ctx.make('button', 'ghost-button', '打开校宝原站');
    schoolButton.type = 'button';
    schoolButton.addEventListener('click', () => { void ctx.openSchool(); });
    actions.append(debugButton, schoolButton);
    toolsCard.append(actions, ctx.make('p', 'settings-note', '核心只保留登录、窗口、插件宿主和同步引擎；作业、课表、成绩、插件市场等都由插件提供。'));
    grid.append(toolsCard);
  };

  window.AssosarPlugins.registerPage('settings', render);
})();
