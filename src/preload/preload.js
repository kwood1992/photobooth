'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('booth', {
  ping: () => ipcRenderer.invoke('booth:ping'),
  listPhotos: () => ipcRenderer.invoke('booth:listPhotos'),
  createDelivery: (payload) => ipcRenderer.invoke('booth:createDelivery', payload),
  listDeliveries: () => ipcRenderer.invoke('booth:listDeliveries'),
  getConfig: () => ipcRenderer.invoke('booth:getConfig'),
  setConfig: (patch) => ipcRenderer.invoke('booth:setConfig', patch),
  setPin: (pin) => ipcRenderer.invoke('booth:setPin', pin),
  verifyPin: (pin) => ipcRenderer.invoke('booth:verifyPin', pin),
  isConfigured: () => ipcRenderer.invoke('booth:isConfigured'),
  setupComplete: () => ipcRenderer.invoke('booth:setupComplete'),
  sendTestEmail: ({ to } = {}) => ipcRenderer.invoke('booth:sendTestEmail', { to }),
  onPhotosAdded: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('callback must be a function');
    const listener = (_event, photo) => callback(photo);
    ipcRenderer.on('photos:added', listener);
    return () => ipcRenderer.removeListener('photos:added', listener);
  },
});
