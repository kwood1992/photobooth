'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('booth', {
  ping: () => ipcRenderer.invoke('booth:ping'),
  listPhotos: () => ipcRenderer.invoke('booth:listPhotos'),
  listAllPhotos: () => ipcRenderer.invoke('booth:listAllPhotos'),
  restorePhoto: (id) => ipcRenderer.invoke('booth:restorePhoto', id),
  createDelivery: (payload) => ipcRenderer.invoke('booth:createDelivery', payload),
  listDeliveries: () => ipcRenderer.invoke('booth:listDeliveries'),
  flushOutbox: () => ipcRenderer.invoke('booth:flushOutbox'),
  resendDelivery: (id, payload) => ipcRenderer.invoke('booth:resendDelivery', id, payload),
  deleteDelivery: (id) => ipcRenderer.invoke('booth:deleteDelivery', id),
  exportCsv: () => ipcRenderer.invoke('booth:exportCsv'),
  clearEvent: () => ipcRenderer.invoke('booth:clearEvent'),
  getConfig: () => ipcRenderer.invoke('booth:getConfig'),
  pickFolder: (defaultPath) => ipcRenderer.invoke('booth:pickFolder', defaultPath),
  setConfig: (patch) => ipcRenderer.invoke('booth:setConfig', patch),
  setPin: (pin) => ipcRenderer.invoke('booth:setPin', pin),
  verifyPin: (pin) => ipcRenderer.invoke('booth:verifyPin', pin),
  isConfigured: () => ipcRenderer.invoke('booth:isConfigured'),
  setupComplete: () => ipcRenderer.invoke('booth:setupComplete'),
  sendTestEmail: ({ to } = {}) => ipcRenderer.invoke('booth:sendTestEmail', { to }),
  microsoftStatus: () => ipcRenderer.invoke('booth:microsoftStatus'),
  microsoftSignIn: ({ clientId, tenant } = {}) => ipcRenderer.invoke('booth:microsoftSignIn', { clientId, tenant }),
  microsoftSignOut: () => ipcRenderer.invoke('booth:microsoftSignOut'),
  openAdmin: () => ipcRenderer.invoke('booth:openAdmin'),
  closeAdmin: () => ipcRenderer.invoke('booth:closeAdmin'),
  quitApp: () => ipcRenderer.invoke('booth:quitApp'),
  onPhotosAdded: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('callback must be a function');
    const listener = (_event, photo) => callback(photo);
    ipcRenderer.on('photos:added', listener);
    return () => ipcRenderer.removeListener('photos:added', listener);
  },
});
