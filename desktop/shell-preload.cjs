'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopShell', {
  action: action => ipcRenderer.send('shell:action', action),
  onView: callback => { ipcRenderer.on('shell:view', (_event, view) => callback(view)); }
});
