'use strict';

(() => {
  const render = ctx => {
    ctx.clear(ctx.container);
    const panel = ctx.make('div', 'home-panel');
    const widgets = ctx.make('div', 'home-widgets');
    panel.append(widgets);
    ctx.container.append(panel);
    ctx.renderHomeWidgets(widgets);
  };
  window.AssosarPlugins.registerPage('home', render);
})();
