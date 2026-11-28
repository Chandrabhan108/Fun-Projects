const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('widgetAPI', {
  getState: () => ipcRenderer.invoke('widget:get-state'),
  saveState: (state) => ipcRenderer.invoke('widget:save-state', state),
  updateSettings: (partial) => ipcRenderer.invoke('widget:update-settings', partial),
  setStickToScreen: (enabled) => ipcRenderer.invoke('widget:set-stick', Boolean(enabled)),
  setCollapsed: (collapsed) => ipcRenderer.invoke('widget:set-collapsed', Boolean(collapsed)),
  setOpacity: (opacity) => ipcRenderer.invoke('widget:set-opacity', Number(opacity)),
  dockWindow: (corner) => ipcRenderer.invoke('widget:dock', corner),
  hideWidget: () => ipcRenderer.invoke('widget:hide'),
  quitApp: () => ipcRenderer.invoke('widget:quit'),
  showNotification: (title, body) => ipcRenderer.invoke('widget:notify', { title, body }),
  onStateSync: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('widget:state-sync', listener);
    return () => ipcRenderer.removeListener('widget:state-sync', listener);
  },
  onSwitchSlide: (callback) => {
    const listener = (_event, slideIndex) => callback(slideIndex);
    ipcRenderer.on('widget:switch-slide', listener);
    return () => ipcRenderer.removeListener('widget:switch-slide', listener);
  }
});
