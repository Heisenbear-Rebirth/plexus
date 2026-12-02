// Island window: the page asks for hit-testing changes and opens sessions or
// the app, and drags the island. Only these messages are exposed.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('plexusDesktop', {
  setInteractive: value => ipcRenderer.send('island:interactive', value === true),
  openSession: address => ipcRenderer.send('island:open-session', String(address)),
  openMain: () => ipcRenderer.send('island:open-main'),
  moveBy: (dx, dy) => ipcRenderer.send('island:move', { dx: Number(dx), dy: Number(dy) }),
  moveEnd: () => ipcRenderer.send('island:move-end'),
});
