'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('assosarDebug', {
  run: command => ipcRenderer.invoke('debug:run', command),
  probe: {
    config: () => ipcRenderer.invoke('login-probe:config'),
    session: () => ipcRenderer.invoke('login-probe:session'),
    startAuth: credentials => ipcRenderer.invoke('login-probe:start-auth', credentials)
  },
  onProbeEvent: callback => {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('login-probe:event', (_event, payload) => callback(payload));
  }
});
