// Island window: the page asks for hit-testing changes, opens sessions, the
// app or the island settings, drags and releases the island, hears where it
// is docked and how it should look, and, for Liquid Glass, asks which screen
// to read. Only these messages are exposed.
const { contextBridge, ipcRenderer } = require('electron');
// The latest value of each message is replayed to a listener added after it arrived.
const latest = new Map(), listeners = new Map();
for (const channel of ['island:layout', 'island:appearance', 'island:preview']) {
  ipcRenderer.on(channel, (_event, value) => { latest.set(channel, value); listeners.get(channel)?.(value); });
}
const listen = channel => callback => {
  if (typeof callback !== 'function') return;
  listeners.set(channel, callback); if (latest.has(channel)) callback(latest.get(channel));
};
contextBridge.exposeInMainWorld('plexusDesktop', {
  setInteractive: value => ipcRenderer.send('island:interactive', value === true),
  openSession: address => ipcRenderer.send('island:open-session', String(address)),
  openMain: () => ipcRenderer.send('island:open-main'),
  openSettings: () => ipcRenderer.send('island:open-settings'),
  moveBy: (dx, dy) => ipcRenderer.send('island:move', { dx: Number(dx), dy: Number(dy) }),
  moveEnd: release => ipcRenderer.send('island:move-end', { vx: Number(release?.vx) || 0, vy: Number(release?.vy) || 0, hold: release?.hold === true, bounce: Number(release?.bounce) }),
  onLayout: listen('island:layout'),
  onAppearance: listen('island:appearance'),
  onPreview: listen('island:preview'),
  // Liquid Glass: the screen under the island, and whether drawing it works.
  captureSource: () => ipcRenderer.invoke('island:capture-source'),
  reportGlass: status => ipcRenderer.send('island:glass-status', { ok: status?.ok === true, reason: String(status?.reason || ''), detail: String(status?.detail || '').slice(0, 300) }),
});
