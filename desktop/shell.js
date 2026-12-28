'use strict';

const actionButtons = [...document.querySelectorAll('[data-action]')];
const homeButton = document.getElementById('homeButton');

for (const button of actionButtons) {
  button.addEventListener('click', () => window.desktopShell.action(button.dataset.action));
}
window.desktopShell.onView(view => {
  if (homeButton) homeButton.hidden = view === 'home';
});
