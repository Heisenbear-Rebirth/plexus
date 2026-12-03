// Main window: mark the page as the desktop app (styles show the system
// backdrop and leave room for the window buttons), let the island open a
// session through the page's own #session= handler, and give the Settings
// sheet the island settings, which apply to the island live.
const { contextBridge, ipcRenderer } = require('electron');
const mark = () => document.documentElement?.classList.add('desktop');
mark();
document.addEventListener('readystatechange', mark);
ipcRenderer.on('plexus:open-session', (_event, address) => {
  if (typeof address === 'string') location.hash = '#session=' + encodeURIComponent(address);
});
let openSettings = null, pendingPane = null;
ipcRenderer.on('plexus:open-settings', (_event, pane) => {
  const value = typeof pane === 'string' ? pane : 'island';
  if (openSettings) openSettings(value); else pendingPane = value;
});
contextBridge.exposeInMainWorld('plexusIslandSettings', {
  get: () => ipcRenderer.invoke('island-settings:get'),
  set: changes => ipcRenderer.invoke('island-settings:set', changes),
  reset: () => ipcRenderer.invoke('island-settings:reset'),
  // While the island page of Settings is showing, the island stays open as a preview.
  preview: on => ipcRenderer.send('island-settings:preview', on === true),
  onChange: callback => { if (typeof callback === 'function') ipcRenderer.on('island-settings:changed', (_event, value) => callback(value)); },
  onGlassStatus: callback => { if (typeof callback === 'function') ipcRenderer.on('island-settings:glass-status', (_event, value) => callback(value)); },
  // The tray and the island's gear open Settings at a given page.
  onOpen: callback => { if (typeof callback !== 'function') return; openSettings = callback; if (pendingPane) { callback(pendingPane); pendingPane = null; } },
});
