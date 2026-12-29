'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('assosarUI', {
  bootstrap: () => ipcRenderer.invoke('ui:bootstrap'),
  getTheme: () => ipcRenderer.invoke('ui:theme'),
  getActiveTheme: () => ipcRenderer.invoke('theme:get-active'),
  setActiveTheme: id => ipcRenderer.invoke('theme:set-active', { id }),
  getHomeWidgets: () => ipcRenderer.invoke('ui:home-widgets'),
  logout: () => ipcRenderer.invoke('ui:logout'),
  listPlugins: () => ipcRenderer.invoke('plugin:list'),
  searchPlugins: payload => ipcRenderer.invoke('plugin:search', payload || {}),
  installPlugin: payload => ipcRenderer.invoke('plugin:install', payload || {}),
  setPluginEnabled: (id, enabled) => ipcRenderer.invoke('plugin:set-enabled', { id, enabled }),
  uninstallPlugin: id => ipcRenderer.invoke('plugin:uninstall', { id }),
  startAuth: payload => ipcRenderer.invoke('ui:start-auth', payload),
  sync: payload => ipcRenderer.invoke('ui:sync', payload || {}),
  setTab: tab => ipcRenderer.invoke('ui:set-tab', tab),
  openDebug: () => ipcRenderer.invoke('ui:open-debug'),
  openSchool: () => ipcRenderer.invoke('ui:open-school'),
  openData: () => ipcRenderer.invoke('ui:open-data'),
  forgetAutoLogin: () => ipcRenderer.invoke('ui:forget-auto-login'),
  onTab: callback => { ipcRenderer.on('ui:tab', (_event, tab) => callback(tab)); },
  onHomeShown: callback => { ipcRenderer.on('ui:home-shown', () => callback()); },
  onMessage: callback => { ipcRenderer.on('ui:message', (_event, payload) => callback(payload)); },
  onSyncProgress: callback => { ipcRenderer.on('ui:sync-progress', (_event, progress) => callback(progress)); }
});
