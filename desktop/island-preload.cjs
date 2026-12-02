// Island window: the page asks for hit-testing changes, opens sessions or the
// app, drags and releases the island, and hears where it is docked. Only these
// messages are exposed.
const { contextBridge, ipcRenderer } = require('electron');
let layout = null, listener = null;
ipcRenderer.on('island:layout', (_event, value) => { layout = value; listener?.(value); });
contextBridge.exposeInMainWorld('plexusDesktop', {
  setInteractive: value => ipcRenderer.send('island:interactive', value === true),
  openSession: address => ipcRenderer.send('island:open-session', String(address)),
  openMain: () => ipcRenderer.send('island:open-main'),
  moveBy: (dx, dy) => ipcRenderer.send('island:move', { dx: Number(dx), dy: Number(dy) }),
  moveEnd: release => ipcRenderer.send('island:move-end', { vx: Number(release?.vx) || 0, vy: Number(release?.vy) || 0, hold: release?.hold === true }),
  // The latest layout is replayed to a listener added after it arrived.
  onLayout: callback => { if (typeof callback !== 'function') return; listener = callback; if (layout) callback(layout); },
});
