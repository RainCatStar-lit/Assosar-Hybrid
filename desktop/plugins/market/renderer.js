'use strict';

(() => {
  const badge = (ctx, text, className = '') => ctx.make('span', `market-badge${className ? ' ' + className : ''}`, text);

  const render = async ctx => {
    const ui = window.assosarUI;
    const root = ctx.container;
    ctx.clear(root);
    const wrap = ctx.make('div', 'market');
    root.append(wrap);
    const status = ctx.make('p', 'market-status');
    status.setAttribute('role', 'status');
    wrap.append(status);
    const setStatus = (text, kind = 'info') => {
      status.textContent = text || '';
      status.className = `market-status ${kind}`;
    };

    let listing;
    try {
      listing = await ui.listPlugins();
    } catch (error) {
      setStatus(`读取插件列表失败：${error?.message || '未知错误'}`, 'error');
      return;
    }
    if (!listing?.ok) {
      setStatus(listing?.message || '读取插件列表失败。', 'error');
      return;
    }
    const plugins = Array.isArray(listing.plugins) ? listing.plugins : [];
    const sources = Array.isArray(listing.sources) ? listing.sources.filter(source => source?.enabled !== false) : [];
    const enabledSources = sources.filter(source => source && source.enabled !== false);

    const sourcesCard = ctx.make('article', 'market-card');
    sourcesCard.append(ctx.make('h3', '', '插件源'));
    const sourceList = ctx.make('div', 'market-sources');
    if (enabledSources.length === 0) {
      sourceList.append(ctx.make('span', 'market-muted', '没有启用的插件源；请检查桌面端 plugin-sources.json。'));
    } else {
      for (const source of enabledSources) {
        const row = ctx.make('span', 'market-source');
        const location = source.kind === 'git' ? (source.catalogUrl || source.hint || '输入 Git 仓库地址安装') : (source.registry || '');
        row.append(badge(ctx, source.kind === 'git' ? 'git' : source.kind === 'npm-registry' ? 'npm/镜像' : String(source.kind || '源'), 'market-badge-src'));
        row.append(ctx.make('strong', '', source.label || source.id || ''));
        row.append(ctx.make('span', 'market-muted', location));
        sourceList.append(row);
      }
    }
    sourcesCard.append(sourceList);
    sourcesCard.append(ctx.make('p', 'market-note', '主题包只读取声明式 JSON，不执行代码。页面和小组件是运行在工作台中的 JavaScript，能访问页面以及工作台已开放的接口，请只安装信任的来源。'));
    wrap.append(sourcesCard);

    const installCard = ctx.make('article', 'market-card');
    installCard.append(ctx.make('h3', '', '安装与搜索'));
    const gitSource = enabledSources.find(source => source.kind === 'git');
    if (gitSource) {
      const gitRow = ctx.make('div', 'market-form');
      const gitInput = ctx.make('input', 'market-input');
      gitInput.type = 'url';
      gitInput.placeholder = 'Git 插件仓库 URL（仓库根目录需有 plugin.json）';
      gitInput.spellcheck = false;
      const gitButton = ctx.make('button', 'primary-button compact', '安装 Git 插件');
      gitButton.type = 'button';
      gitButton.addEventListener('click', async () => {
        const spec = gitInput.value.trim();
        if (!spec) {
          setStatus('请输入 Git 仓库地址。', 'error');
          gitInput.focus();
          return;
        }
        gitButton.disabled = true;
        setStatus(`正在安装 Git 插件：${spec}…`, 'info');
        try {
          const result = await ui.installPlugin({ sourceId: gitSource.id, spec });
          if (result?.ok) {
            if (result.plugin?.kind === 'theme') {
              await ctx.refreshActiveTheme();
              ctx.setContentMessage(`已安装主题：${result.plugin.name || result.plugin.id}。可手动启用。`, 'ok');
              if (wrap.isConnected) ctx.rerender();
              return;
            }
            ctx.setContentMessage(`已安装插件${result.plugin?.name ? '：' + result.plugin.name : ''}，正在重新加载。`, 'ok');
            await ctx.reloadPlugins();
            return;
          }
          setStatus(result?.message || 'Git 插件安装失败。', 'error');
        } catch (error) {
          setStatus(`Git 插件安装失败：${error?.message || '未知错误'}`, 'error');
        } finally {
          gitButton.disabled = false;
        }
      });
      gitRow.append(gitInput, gitButton);
      installCard.append(gitRow);
    }
    const searchRow = ctx.make('div', 'market-form');
    const sourceSelect = ctx.make('select', 'market-select');
    for (const source of enabledSources) {
      const option = document.createElement('option');
      option.value = source.id;
      option.textContent = `${source.label || source.id}${source.registry ? ' · ' + source.registry : ''}`;
      sourceSelect.append(option);
    }
    const queryInput = ctx.make('input', 'market-input');
    queryInput.type = 'search';
    queryInput.placeholder = '搜索词（留空使用插件源 keyword / Git catalog）';
    queryInput.spellcheck = false;
    const searchButton = ctx.make('button', 'ghost-button', '搜索');
    searchButton.type = 'button';
    const results = ctx.make('div', 'market-results');
    const doSearch = async () => {
      const sourceId = sourceSelect.value;
      if (!sourceId) {
        setStatus('没有可搜索的插件源。', 'warn');
        return;
      }
      searchButton.disabled = true;
      setStatus('正在搜索插件源…', 'info');
      results.replaceChildren();
      try {
        const result = await ui.searchPlugins({ sourceId, query: queryInput.value.trim() });
        if (!result?.ok) {
          setStatus(result?.message || '搜索失败。', 'error');
          return;
        }
        const items = Array.isArray(result.items) ? result.items : [];
        const errors = Array.isArray(result.errors) ? result.errors : [];
        if (items.length === 0) {
          const hint = errors.length ? `；${errors.join('；')}` : '';
          setStatus(`没有找到插件${hint}`, 'warn');
          return;
        }
        setStatus(`找到 ${items.length} 个插件。`, 'ok');
        for (const item of items) {
          const row = ctx.make('div', 'market-result');
          const title = ctx.make('strong', '', `${item.name || item.id || '未命名插件'}${item.version ? ' · ' + item.version : ''}`);
          row.append(title);
          if (item.description) row.append(ctx.make('p', 'market-muted', String(item.description)));
          const meta = ctx.make('div', 'market-result-meta');
          meta.append(badge(ctx, item.sourceKind === 'git' ? 'git' : item.sourceKind === 'npm-registry' ? 'npm/镜像' : String(item.sourceKind || '源'), 'market-badge-src'));
          if (item.url) meta.append(ctx.make('span', 'market-muted', String(item.url)));
          const installButton = ctx.make('button', 'primary-button compact', '安装');
          installButton.type = 'button';
          installButton.addEventListener('click', async () => {
            installButton.disabled = true;
            setStatus(`正在安装：${item.name || item.spec || ''}…`, 'info');
            try {
              const installed = await ui.installPlugin({ sourceId: item.sourceId || sourceId, spec: item.spec || item.name });
              if (installed?.ok) {
                if (installed.plugin?.kind === 'theme') {
                  await ctx.refreshActiveTheme();
                  ctx.setContentMessage(`已安装主题：${installed.plugin.name || installed.plugin.id}。可手动启用。`, 'ok');
                  if (wrap.isConnected) ctx.rerender();
                  return;
                }
                ctx.setContentMessage(`已安装插件${installed.plugin?.name ? '：' + installed.plugin.name : ''}，正在重新加载。`, 'ok');
                await ctx.reloadPlugins();
                return;
              }
              setStatus(installed?.message || '安装失败。', 'error');
            } catch (error) {
              setStatus(`安装失败：${error?.message || '未知错误'}`, 'error');
            } finally {
              installButton.disabled = false;
            }
          });
          meta.append(installButton);
          row.append(meta);
          results.append(row);
        }
      } catch (error) {
        setStatus(`搜索失败：${error?.message || '未知错误'}`, 'error');
      } finally {
        searchButton.disabled = false;
      }
    };
    searchButton.addEventListener('click', () => { void doSearch(); });
    searchRow.append(sourceSelect, queryInput, searchButton);
    installCard.append(searchRow, results);
    wrap.append(installCard);

    const installedCard = ctx.make('article', 'market-card');
    installedCard.append(ctx.make('h3', '', '已安装插件'));
    const installedList = ctx.make('div', 'market-installed');
    const themeRows = new Map();
    let themeMutation = false;
    const updateThemeRows = activeId => {
      for (const [id, controls] of themeRows) {
        controls.active = id === activeId;
        controls.badge.textContent = controls.active ? '已启用' : '已停用';
        controls.badge.classList.toggle('market-badge-on', controls.active);
        controls.badge.classList.toggle('market-badge-off', !controls.active);
        controls.toggle.textContent = controls.active ? '停用' : '启用';
        controls.toggle.setAttribute('aria-pressed', String(controls.active));
      }
    };
    for (const plugin of plugins) {
      const row = ctx.make('div', 'market-installed-row');
      const info = ctx.make('div', 'market-installed-info');
      const title = ctx.make('div', 'market-installed-title');
      const theme = plugin.kind === 'theme';
      const active = plugin.enabled !== false && plugin.valid !== false;
      title.append(ctx.make('strong', '', plugin.name || plugin.id || '未命名插件'));
      if (plugin.builtin) title.append(badge(ctx, '内置', 'market-badge-builtin'));
      const statusBadge = badge(ctx, plugin.valid === false ? '无效' : active ? '已启用' : '已停用', active ? 'market-badge-on' : 'market-badge-off');
      if (theme || !plugin.builtin) title.append(statusBadge);
      title.append(badge(ctx, theme ? '主题' : plugin.kind === 'page' ? '页面' : plugin.kind === 'widget' ? '小组件' : String(plugin.kind || '插件'), 'market-badge-kind'));
      info.append(title);
      info.append(ctx.make('span', 'market-muted', `${plugin.id || ''} · ${plugin.version || '—'}`));
      row.append(info);
      if (theme) {
        const actions = ctx.make('div', 'market-actions');
        const toggle = ctx.make('button', 'ghost-button', active ? '停用' : '启用');
        toggle.type = 'button';
        toggle.disabled = plugin.valid === false;
        toggle.setAttribute('aria-pressed', String(active));
        const controls = { toggle, badge: statusBadge, active };
        if (plugin.valid !== false) themeRows.set(plugin.id, controls);
        toggle.addEventListener('click', async () => {
          if (themeMutation) return;
          themeMutation = true;
          try {
            const result = await ctx.setActiveTheme(controls.active ? null : plugin.id);
            if (!result?.ok) throw new Error(result?.message || '切换主题失败。');
            updateThemeRows(result.theme.id);
            setStatus(result.theme.id ? `已启用主题：${plugin.name || plugin.id}。` : '已恢复经典主题。', 'ok');
          } catch (error) {
            setStatus(error?.message || '切换主题失败。', 'error');
          } finally { themeMutation = false; }
        });
        actions.append(toggle);
        if (!plugin.builtin) {
          const remove = ctx.make('button', 'ghost-button danger', '卸载');
          remove.type = 'button';
          remove.addEventListener('click', async () => {
            if (themeMutation) return;
            themeMutation = true;
            try {
              const result = await ui.uninstallPlugin(plugin.id);
              if (!result?.ok) throw new Error(result?.message || '卸载主题失败。');
              const activeTheme = await ctx.refreshActiveTheme();
              if (!activeTheme?.ok) throw new Error('主题已卸载，但无法更新外观；请重新打开工作台。');
              themeRows.delete(plugin.id);
              updateThemeRows(activeTheme.theme.id);
              row.remove();
              setStatus(`已卸载主题：${plugin.name || plugin.id}。`, 'ok');
            } catch (error) {
              setStatus(error?.message || '卸载主题失败。', 'error');
            } finally { themeMutation = false; }
          });
          actions.append(remove);
        }
        row.append(actions);
      } else if (!plugin.builtin) {
        const actions = ctx.make('div', 'market-actions');
        const toggle = ctx.make('button', 'ghost-button', plugin.enabled === false ? '启用' : '停用');
        toggle.type = 'button';
        toggle.addEventListener('click', async () => {
          const result = await ui.setPluginEnabled(plugin.id, plugin.enabled === false);
          if (result?.ok) {
            ctx.setContentMessage(`${plugin.enabled === false ? '已启用' : '已停用'}插件：${plugin.name || plugin.id}。`, 'ok');
            await ctx.reloadPlugins();
          } else {
            setStatus(result?.message || '修改插件状态失败。', 'error');
          }
        });
        const remove = ctx.make('button', 'ghost-button danger', '卸载');
        remove.type = 'button';
        remove.addEventListener('click', async () => {
          const result = await ui.uninstallPlugin(plugin.id);
          if (result?.ok) {
            ctx.setContentMessage(`已卸载插件：${plugin.name || plugin.id}。`, 'ok');
            await ctx.reloadPlugins();
          } else {
            setStatus(result?.message || '卸载插件失败。', 'error');
          }
        });
        actions.append(toggle, remove);
        row.append(actions);
      }
      installedList.append(row);
    }
    installedCard.append(installedList);
    wrap.append(installedCard);
  };

  window.AssosarPlugins.registerPage('market', render);
})();
