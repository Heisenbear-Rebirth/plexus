// Main window: mark the page as the desktop app (styles show the system
// backdrop and leave room for the window buttons), and let the island open a
// session through the page's own #session= handler.
const { ipcRenderer } = require('electron');
const mark = () => document.documentElement?.classList.add('desktop');
mark();
document.addEventListener('readystatechange', mark);
ipcRenderer.on('plexus:open-session', (_event, address) => {
  if (typeof address === 'string') location.hash = '#session=' + encodeURIComponent(address);
});
