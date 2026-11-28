'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('booth', {
  ping: () => ipcRenderer.invoke('booth:ping'),
  listPhotos: () => ipcRenderer.invoke('booth:listPhotos'),
  listDeliveries: () => ipcRenderer.invoke('booth:listDeliveries'),
});
