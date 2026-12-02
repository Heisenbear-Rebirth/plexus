// Island settings window: read and change the island settings, which apply to
// the island live, and hear whether Liquid Glass could read the screen.
const { contextBridge, ipcRenderer } = require('electron');
const mark = () => document.documentElement?.classList.add('desktop');
mark();
document.addEventListener('readystatechange', mark);
contextBridge.exposeInMainWorld('plexusIslandSettings', {
  get: () => ipcRenderer.invoke('island-settings:get'),
  set: changes => ipcRenderer.invoke('island-settings:set', changes),
  reset: () => ipcRenderer.invoke('island-settings:reset'),
  onChange: callback => { if (typeof callback === 'function') ipcRenderer.on('island-settings:changed', (_event, value) => callback(value)); },
  onGlassStatus: callback => { if (typeof callback === 'function') ipcRenderer.on('island-settings:glass-status', (_event, value) => callback(value)); },
});
