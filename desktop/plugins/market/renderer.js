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
    sourcesCard.append(ctx.make('p', 'market-note', '插件是本地渲染层 JS（没有 Node 权限）；安装即信任其代码。作业、课表、成绩、时钟和插件市场本身都是插件。'));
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
    for (const plugin of plugins) {
      const row = ctx.make('div', 'market-installed-row');
      const info = ctx.make('div', 'market-installed-info');
      const title = ctx.make('div', 'market-installed-title');
      title.append(ctx.make('strong', '', plugin.name || plugin.id || '未命名插件'));
      title.append(badge(ctx, plugin.builtin ? '内置' : (plugin.enabled === false ? '已停用' : '已启用'), plugin.builtin ? 'market-badge-builtin' : plugin.enabled === false ? 'market-badge-off' : 'market-badge-on'));
      title.append(badge(ctx, plugin.kind === 'page' ? '页面' : plugin.kind === 'widget' ? '小组件' : String(plugin.kind || '插件'), 'market-badge-kind'));
      info.append(title);
      info.append(ctx.make('span', 'market-muted', `${plugin.id || ''} · ${plugin.version || '—'}${plugin.builtin ? ' · 内置插件' : plugin.entryUrl ? ' · ' + plugin.entryUrl : ''}`));
      row.append(info);
      if (!plugin.builtin) {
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
