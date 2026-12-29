'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopShell', {
  action: action => ipcRenderer.send('shell:action', action),
  onView: callback => { ipcRenderer.on('shell:view', (_event, view) => callback(view)); },
  onThemeTitlebar: callback => { ipcRenderer.on('shell:theme-titlebar', (_event, color) => callback(color)); }
});
