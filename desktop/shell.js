'use strict';

const actionButtons = [...document.querySelectorAll('[data-action]')];
const homeButton = document.getElementById('homeButton');

for (const button of actionButtons) {
  button.addEventListener('click', () => window.desktopShell.action(button.dataset.action));
}
window.desktopShell.onView(view => {
  if (homeButton) homeButton.hidden = view === 'home';
});
window.desktopShell.onThemeTitlebar(value => {
  const root = document.documentElement;
  const style = root.style;
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) {
    delete root.dataset.themeTitlebar;
    style.removeProperty('--shell-theme-bg');
    style.removeProperty('--shell-theme-text');
    return;
  }
  const channels = value.slice(1).match(/../g).map(hex => parseInt(hex, 16) / 255)
    .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
  const luminance = channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
  root.dataset.themeTitlebar = '';
  style.setProperty('--shell-theme-bg', value);
  // Choose whichever extreme gives the higher WCAG contrast against the titlebar.
  style.setProperty('--shell-theme-text', luminance > .179 ? '#000' : '#fff');
});
