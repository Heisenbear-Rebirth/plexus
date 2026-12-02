// Plexus desktop app: a management window with the system backdrop, a tray
// icon, and the Dynamic Island. Both windows load pages from the local Plexus
// service; the app starts that service when it is not running and leaves it
// running on exit, because the MCP tools of every session depend on it.
import { app, BrowserWindow, Tray, Menu, nativeTheme, screen, ipcMain, shell } from 'electron';
import { spawn } from 'node:child_process';
import { cp, mkdir, open, readFile, writeFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ADDRESS = /^(claude|codex|opencode|desktop):[A-Za-z0-9_-]{1,128}$/;
const ISLAND = { width: 460, height: 560 };
// The installer writes the same Run value when the user picks start at sign-in.
const LOGIN = { name: 'Plexus', args: ['--hidden'] };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hidden = process.argv.includes('--hidden');

// From source the repository is the Plexus root and app data stays inside it.
// A packaged app keeps its own copy of Plexus in a stable per-user folder, so
// updates replace the code without touching `.plexus`, and MCP or VS Code
// settings can keep pointing at the same paths.
const sourceRoot = resolve(here, '..');
if (process.env.PLEXUS_DESKTOP_DATA) app.setPath('userData', resolve(process.env.PLEXUS_DESKTOP_DATA));
else if (!app.isPackaged) app.setPath('userData', join(sourceRoot, '.plexus', 'desktop'));
const settingsFile = () => join(app.getPath('userData'), 'desktop-settings.json');
let settings = { island: true, root: null };
async function loadSettings() { try { settings = { ...settings, ...JSON.parse(await readFile(settingsFile(), 'utf8')) }; } catch {} }
async function saveSettings() { await mkdir(dirname(settingsFile()), { recursive: true }); await writeFile(settingsFile(), JSON.stringify(settings, null, 2)); }

async function bundledRoot() {
  const local = process.env.LOCALAPPDATA || join(app.getPath('home'), 'AppData', 'Local');
  const target = join(local, 'Plexus', 'plexus'), source = join(process.resourcesPath, 'plexus');
  const marker = join(target, '.plexus-desktop-version');
  let current = null; try { current = (await readFile(marker, 'utf8')).trim(); } catch {}
  if (current !== app.getVersion()) {
    for (const part of ['bin', 'src', 'public', 'plugins', 'scripts', 'native', 'package.json', 'README.md']) {
      if (existsSync(join(source, part))) await cp(join(source, part), join(target, part), { recursive: true, force: true });
    }
    await writeFile(marker, app.getVersion());
  }
  return target;
}
const isRoot = path => typeof path === 'string' && existsSync(join(path, 'bin', 'plexus.mjs'));
// A Plexus already serving on the default port (for example one started from a
// cloned project) is used as is, and remembered, so the app never runs a
// second service with its own data beside it.
async function runningRoot() {
  const config = await alive('http://127.0.0.1:47821/');
  return config && isRoot(config.installationDirectory) ? resolve(config.installationDirectory) : null;
}
async function pickRoot() {
  if (isRoot(process.env.PLEXUS_ROOT)) return resolve(process.env.PLEXUS_ROOT);
  const running = await runningRoot();
  if (running) { if (running !== settings.root && app.isPackaged) { settings.root = running; await saveSettings(); } return running; }
  if (isRoot(settings.root)) return settings.root;
  return app.isPackaged ? bundledRoot() : sourceRoot;
}

// ——— The local service ———
async function connection(root) {
  try {
    const record = JSON.parse(await readFile(join(root, '.plexus', 'connection.json'), 'utf8'));
    const url = new URL(record.url);
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' ? record : null;
  } catch { return null; }
}
async function alive(url) {
  try { const response = await fetch(new URL('/api/config', url), { signal: AbortSignal.timeout(1500) }); return response.ok ? response.json() : null; }
  catch { return null; }
}
async function ensureService(root) {
  const saved = await connection(root);
  if (saved && await alive(saved.url)) return saved.url;
  const data = join(root, '.plexus'); await mkdir(join(data, 'runtime-temp'), { recursive: true });
  const out = await open(join(data, 'service.stdout.log'), 'a'), err = await open(join(data, 'service.stderr.log'), 'a');
  // Electron's own Node runs the service; no separate Node install is needed.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CLAUDE|CLAUDECODE|MCP_|VSCODE_)/.test(key)));
  let child;
  try {
    child = spawn(process.execPath, [join(root, 'bin', 'plexus.mjs'), 'serve', '--directory', root], {
      cwd: root, windowsHide: true, detached: true, stdio: ['ignore', out.fd, err.fd],
      env: { ...env, ELECTRON_RUN_AS_NODE: '1', PLEXUS_NO_BROWSER: '1', TEMP: join(data, 'runtime-temp'), TMP: join(data, 'runtime-temp') },
    });
    child.unref();
  } finally { await out.close(); await err.close(); }
  for (let i = 0; i < 80; i++) {
    const record = await connection(root);
    if (record && await alive(record.url)) return record.url;
    if (child.exitCode !== null) break;
    await sleep(250);
  }
  throw new Error('Plexus 服务没有启动，请查看 ' + join(data, 'service.stderr.log'));
}
async function stopService(root) {
  const record = await connection(root);
  if (!record?.token) return;
  await fetch(new URL('/api/service/stop', record.url), { method: 'POST', headers: { Authorization: `Bearer ${record.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ pid: record.pid, startedAt: record.startedAt }), signal: AbortSignal.timeout(5000) }).catch(() => {});
}

// ——— Windows ———
let root, base, mainWindow, islandWindow, tray, quitting = false;
const icon = join(here, 'build', 'icon.ico');
const overlay = () => ({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#f5f5f7' : '#1d1d1f', height: 52 });
function sameOrigin(url) { try { return new URL(url).origin === new URL(base).origin; } catch { return false; } }
function guard(contents) {
  contents.on('will-navigate', (event, url) => { if (!sameOrigin(url)) { event.preventDefault(); if (/^https:/.test(url)) void shell.openExternal(url); } });
  contents.setWindowOpenHandler(({ url }) => {
    if (sameOrigin(url)) { const hash = new URL(url).hash; showMain(hash.startsWith('#session=') ? decodeURIComponent(hash.slice(9)) : null); }
    else if (/^https:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
}
function createMain() {
  const { workArea } = screen.getPrimaryDisplay();
  mainWindow = new BrowserWindow({
    width: Math.min(1280, Math.round(workArea.width * .9)), height: Math.min(820, Math.round(workArea.height * .9)), minWidth: 860, minHeight: 560, center: true, show: false, title: 'Plexus', icon,
    titleBarStyle: 'hidden', titleBarOverlay: overlay(), backgroundMaterial: 'mica', backgroundColor: '#00000000',
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  guard(mainWindow.webContents);
  mainWindow.on('close', event => { if (!quitting) { event.preventDefault(); mainWindow.hide(); } });
  mainWindow.once('ready-to-show', () => { if (!hidden) mainWindow.show(); });
  void mainWindow.loadURL(base);
}
function showMain(address = null) {
  if (!mainWindow || mainWindow.isDestroyed()) createMain();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show(); mainWindow.focus();
  if (address && ADDRESS.test(address)) mainWindow.webContents.send('plexus:open-session', address);
}
// Top centre by default, like the iPhone island; a dragged position is kept
// while it still lies on a connected display.
function placeIsland() {
  if (!islandWindow || islandWindow.isDestroyed()) return;
  const saved = settings.islandPosition, { workArea } = screen.getPrimaryDisplay();
  const onScreen = saved && screen.getAllDisplays().some(({ workArea: a }) => saved.x + ISLAND.width / 2 >= a.x && saved.x + ISLAND.width / 2 <= a.x + a.width && saved.y >= a.y - 8 && saved.y <= a.y + a.height - 60);
  const { x, y } = onScreen ? saved : { x: Math.round(workArea.x + workArea.width / 2 - ISLAND.width / 2), y: workArea.y };
  islandWindow.setBounds({ x, y, ...ISLAND });
}
function createIsland() {
  islandWindow = new BrowserWindow({
    ...ISLAND, frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, movable: true, minimizable: false,
    maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, focusable: false, hasShadow: false, show: false,
    title: 'Plexus 灵动岛', webPreferences: { preload: join(here, 'island-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  islandWindow.setAlwaysOnTop(true, 'screen-saver');
  islandWindow.setIgnoreMouseEvents(true, { forward: true });
  guard(islandWindow.webContents);
  placeIsland();
  islandWindow.once('ready-to-show', () => { if (settings.island) islandWindow.showInactive(); });
  void islandWindow.loadURL(new URL('/island.html', base).href);
}
function setIsland(visible) {
  settings.island = visible; void saveSettings();
  if (visible) { if (!islandWindow || islandWindow.isDestroyed()) createIsland(); else islandWindow.showInactive(); }
  else islandWindow?.hide();
  buildTray();
}
function buildTray() {
  const menu = Menu.buildFromTemplate([
    { label: '打开 Plexus', click: () => showMain() },
    { label: '显示灵动岛', type: 'checkbox', checked: settings.island, click: item => setIsland(item.checked) },
    { label: '灵动岛回到顶部中央', enabled: Boolean(settings.islandPosition), click: () => { settings.islandPosition = null; void saveSettings(); placeIsland(); buildTray(); } },
    { type: 'separator' },
    { label: '开机时启动', type: 'checkbox', enabled: app.isPackaged, checked: app.isPackaged && app.getLoginItemSettings(LOGIN).openAtLogin,
      click: item => app.setLoginItemSettings({ ...LOGIN, openAtLogin: item.checked }) },
    { label: '在资源管理器中打开数据目录', click: () => void shell.openPath(join(root, '.plexus')) },
    { type: 'separator' },
    { label: '退出 Plexus（服务继续运行）', click: quit },
    { label: '退出并停止服务', click: async () => { await stopService(root); quit(); } },
  ]);
  tray.setContextMenu(menu);
}
function quit() { quitting = true; app.quit(); }

// ——— Island messages: hover hit-testing, opening a session, opening the app ———
ipcMain.on('island:interactive', (event, value) => {
  if (event.sender === islandWindow?.webContents) islandWindow.setIgnoreMouseEvents(value !== true, { forward: true });
});
ipcMain.on('island:open-session', (event, address) => { if (event.sender === islandWindow?.webContents && ADDRESS.test(address)) showMain(address); });
ipcMain.on('island:open-main', event => { if (event.sender === islandWindow?.webContents) showMain(); });
ipcMain.on('island:move', (event, delta) => {
  if (event.sender !== islandWindow?.webContents || !Number.isFinite(delta?.dx) || !Number.isFinite(delta?.dy)) return;
  const [x, y] = islandWindow.getPosition(); islandWindow.setPosition(Math.round(x + delta.dx), Math.round(y + delta.dy));
});
ipcMain.on('island:move-end', event => {
  if (event.sender !== islandWindow?.webContents) return;
  const [x, y] = islandWindow.getPosition(); settings.islandPosition = { x, y }; void saveSettings(); buildTray();
});

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => showMain());
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => { quitting = true; });
  app.whenReady().then(async () => {
    app.setAppUserModelId('dev.plexus.desktop');
    await loadSettings();
    root = await pickRoot();
    try { base = await ensureService(root); }
    catch (error) { const { dialog } = await import('electron'); dialog.showErrorBox('Plexus', error.message); app.exit(1); return; }
    tray = new Tray(join(here, 'build', 'tray.png')); tray.setToolTip('Plexus'); tray.on('click', () => showMain());
    buildTray();
    createMain();
    if (settings.island) createIsland();
    nativeTheme.on('updated', () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitleBarOverlay(overlay()); });
    screen.on('display-metrics-changed', placeIsland); screen.on('display-added', placeIsland); screen.on('display-removed', placeIsland);
  });
}
