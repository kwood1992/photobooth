'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('booth', {
  ping: () => ipcRenderer.invoke('booth:ping'),
  listPhotos: () => ipcRenderer.invoke('booth:listPhotos'),
  listDeliveries: () => ipcRenderer.invoke('booth:listDeliveries'),
  onPhotosAdded: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('callback must be a function');
    const listener = (_event, photo) => callback(photo);
    ipcRenderer.on('photos:added', listener);
    return () => ipcRenderer.removeListener('photos:added', listener);
  },
});
