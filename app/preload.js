'use strict';

const {contextBridge, ipcRenderer} = require('electron');
contextBridge.exposeInMainWorld('host', {
  listen: fn => { ipcRenderer.on('view', (_, data) => fn(data)); },
  source: value => ipcRenderer.invoke('source', value),
  command: (key, value) => ipcRenderer.invoke('command', key, value),
  hit: value => ipcRenderer.send('hit', value),
  drag: value => ipcRenderer.send('drag', value),
  icon: url => ipcRenderer.send('icon', url)
});
