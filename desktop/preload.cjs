// Main window: mark the page as the desktop app (styles show the system
// backdrop and leave room for the window buttons), let the island open a
// session through the page's own #session= handler, and give the Settings
// sheet the island settings, which apply to the island live, and software
// updates.
const { contextBridge, ipcRenderer } = require('electron');
const mark = () => document.documentElement?.classList.add('desktop');
mark();
document.addEventListener('readystatechange', mark);
ipcRenderer.on('plexus:open-session', (_event, address) => {
  if (typeof address === 'string') location.hash = '#session=' + encodeURIComponent(address);
});
// Brings a session up in its own app, as a click in the island does.
contextBridge.exposeInMainWorld('plexusOpenClient', address => ipcRenderer.invoke('main:open-client', String(address)));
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
  // Showing the island at all; the tray menu has the same switch.
  setVisible: on => ipcRenderer.invoke('island-settings:visible', on === true),
  onVisible: callback => { if (typeof callback === 'function') ipcRenderer.on('island-settings:visible', (_event, value) => callback(value === true)); },
  // The tray and the island's gear open Settings at a given page.
  onOpen: callback => { if (typeof callback !== 'function') return; openSettings = callback; if (pendingPane) { callback(pendingPane); pendingPane = null; } },
});
// Starting with Windows; the tray menu has the same switch.
contextBridge.exposeInMainWorld('plexusStartup', {
  get: () => ipcRenderer.invoke('startup:get'),
  set: on => ipcRenderer.invoke('startup:set', on === true),
  onChange: callback => { if (typeof callback === 'function') ipcRenderer.on('startup:state', (_event, value) => callback(value)); },
});
// Software updates of the desktop app, from GitHub releases. A notice (such
// as "updated to 0.7.0") that arrives before the page listens is kept for it.
let showNotice = null, pendingNotice = null;
ipcRenderer.on('plexus:notice', (_event, text) => {
  if (typeof text !== 'string') return;
  if (showNotice) showNotice(text); else pendingNotice = text;
});
contextBridge.exposeInMainWorld('plexusUpdates', {
  get: () => ipcRenderer.invoke('updates:get'),
  check: () => ipcRenderer.invoke('updates:check'),
  download: () => ipcRenderer.invoke('updates:download'),
  install: () => ipcRenderer.invoke('updates:install'),
  setAuto: on => ipcRenderer.invoke('updates:auto', on === true),
  onState: callback => { if (typeof callback === 'function') ipcRenderer.on('updates:state', (_event, value) => callback(value)); },
  onNotice: callback => { if (typeof callback !== 'function') return; showNotice = callback; if (pendingNotice) { callback(pendingNotice); pendingNotice = null; } },
});
