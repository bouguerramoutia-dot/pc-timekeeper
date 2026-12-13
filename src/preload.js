const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('timekeeper', {
  platform: () => ipcRenderer.invoke('platform'),
  startTimer: seconds => ipcRenderer.invoke('timer:start', seconds),
  cancelTimer: () => ipcRenderer.invoke('timer:cancel'),
  timerStatus: () => ipcRenderer.invoke('timer:status'),
  listSchedules: () => ipcRenderer.invoke('schedule:list'),
  saveSchedule: payload => ipcRenderer.invoke('schedule:save', payload),
  clearSchedule: () => ipcRenderer.invoke('schedule:clear'),
  scheduleOsStatus: () => ipcRenderer.invoke('schedule:os-status')
});
