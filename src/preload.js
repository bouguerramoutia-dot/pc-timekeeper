const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('timekeeper', {
  platform: () => ipcRenderer.invoke('platform'),
  startTimer: seconds => ipcRenderer.invoke('timer:start', seconds),
  cancelTimer: () => ipcRenderer.invoke('timer:cancel'),
  listSchedules: () => ipcRenderer.invoke('schedule:list'),
  saveSchedules: items => ipcRenderer.invoke('schedule:save', items),
  scheduleWake: (days, time) => ipcRenderer.invoke('schedule:wake', days, time),
  shutdownNow: () => ipcRenderer.invoke('power:shutdown-now')
});
