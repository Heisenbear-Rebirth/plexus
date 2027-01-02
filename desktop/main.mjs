// Plexus desktop app: a management window with the system backdrop, a tray
// icon, and the Dynamic Island. Both windows load pages from the local Plexus
// service; the app starts that service when it is not running, and quitting
// from the tray stops it again. Updates come from GitHub releases (updates.mjs).
import { app, BrowserWindow, Tray, Menu, nativeTheme, screen, ipcMain, shell, systemPreferences, desktopCapturer, powerMonitor } from 'electron';
import { spawn } from 'node:child_process';
import { createConnection, createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { userInfo } from 'node:os';
import { appendFile, cp, mkdir, open, readFile, rename, writeFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defaultDock, dockTarget, normalizeDock, springAt } from './island-dock.mjs';
import { frameParser } from './backdrop-stream.mjs';
import { createUpdates } from './updates.mjs';
import { APPS as CLOSE_APPS, createShutdown } from './shutdown.mjs';
import { createStartup } from './startup.mjs';
import { checkPlan, runPlan } from './open-client.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ADDRESS = /^(claude|codex|opencode|grok|antigravity|desktop):[A-Za-z0-9_-]{1,128}$/;
// The island window is transparent, click-through outside the shape, and
// centred on the compact pill. It is large enough for the list to open in any
// direction from there, so docking, re-orienting and opening never move the
// window under the shape; only dragging and snapping move it.
const ISLAND = { width: 880, height: 1000 };
// The installer writes the same Run value when the user picks start at sign-in.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hidden = process.argv.includes('--hidden'), REST_MS = Number(process.env.PLEXUS_REST_MS) || 5 * 60_000;

// From source the repository is the Plexus root and app data stays inside it.
// A packaged app keeps its own copy of Plexus in a stable per-user folder, so
// updates replace the code without touching `.plexus`, and MCP or VS Code
// settings can keep pointing at the same paths.
const sourceRoot = resolve(here, '..');
if (process.env.PLEXUS_DESKTOP_DATA) app.setPath('userData', resolve(process.env.PLEXUS_DESKTOP_DATA));
else if (!app.isPackaged) app.setPath('userData', join(sourceRoot, '.plexus', 'desktop'));
const settingsFile = () => join(app.getPath('userData'), 'desktop-settings.json');
let settings = { island: true, root: null, autoUpdate: true };
async function loadSettings() { try { settings = { ...settings, ...JSON.parse(await readFile(settingsFile(), 'utf8')) }; } catch {} }
async function saveSettings() { await mkdir(dirname(settingsFile()), { recursive: true }); await writeFile(settingsFile(), JSON.stringify(settings, null, 2)); }

const bundledTarget = () => join(process.env.LOCALAPPDATA || join(app.getPath('home'), 'AppData', 'Local'), 'Plexus', 'plexus');
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && resolve(a).toLowerCase() === resolve(b).toLowerCase();
async function bundledRoot() {
  const target = bundledTarget(), source = join(process.resourcesPath, 'plexus');
  const marker = join(target, '.plexus-desktop-version');
  let current = null; try { current = (await readFile(marker, 'utf8')).trim(); } catch {}
  if (current !== app.getVersion()) {
    for (const part of ['bin', 'src', 'public', 'plugins', 'scripts', 'native', 'phone', 'package.json', 'README.md']) {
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
  // The app's own copy, once remembered, is still refreshed after an update.
  if (app.isPackaged && samePath(settings.root, bundledTarget())) return bundledRoot();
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
// Programs the app starts get the user's environment without what belongs to
// a session or to an editor the app may have been started from.
const childEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CLAUDE|CLAUDECODE|MCP_|VSCODE_|ELECTRON_RUN_AS_NODE)/.test(key)));
async function ensureService(root) {
  const saved = await connection(root);
  if (saved && await alive(saved.url)) return saved.url;
  const data = join(root, '.plexus'); await mkdir(join(data, 'runtime-temp'), { recursive: true });
  const out = await open(join(data, 'service.stdout.log'), 'a'), err = await open(join(data, 'service.stderr.log'), 'a');
  // Electron's own Node runs the service; no separate Node install is needed.
  const env = childEnv();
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
// A call to the service with its own credentials; null when it fails.
async function serviceCall(record, path, payload, timeout) {
  if (!record?.token) return null;
  try {
    const response = await fetch(new URL(path, record.url), { method: 'POST', headers: { Authorization: `Bearer ${record.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(timeout) });
    return response.ok ? await response.json() : null;
  } catch { return null; }
}
async function stopService(root) {
  const record = await connection(root);
  await serviceCall(record, '/api/service/stop', { pid: record?.pid, startedAt: record?.startedAt }, 5000);
}

// ——— Windows ———
let root, base, mainWindow, islandWindow, tray, quitting = false;
const icon = join(here, 'build', 'icon.ico');
const overlay = (height = 52) => ({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#f5f5f7' : '#1d1d1f', height });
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
  mainWindow.on('hide', () => { sendPreview(); restMain(); }); mainWindow.on('show', () => { clearTimeout(restTimer); sendPreview(); });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  void mainWindow.loadURL(base);
}
// A window left in the tray is let go after a while: its page keeps about
// 80 MB otherwise. The page remembers what was open, and one with something
// unsaved is kept.
let restTimer = null;
function restMain() {
  clearTimeout(restTimer);
  restTimer = setTimeout(async () => {
    if (!mainAlive() || mainWindow.isVisible() || quitting) return;
    const keep = await mainWindow.webContents.executeJavaScript('typeof plexusUnsaved === "function" ? plexusUnsaved() : true').catch(() => true);
    if (!mainAlive() || mainWindow.isVisible()) return;
    if (keep) restMain(); else { mainWindow.destroy(); mainWindow = null; }
  }, REST_MS);
}
function showMain(address = null, notice = null) {
  if (!mainWindow || mainWindow.isDestroyed()) createMain();
  if (mainWindow.isMinimized()) mainWindow.restore();
  // A new window shows itself once it has something to show.
  if (mainWindow.webContents.getURL()) { mainWindow.show(); mainWindow.focus(); }
  if (address && ADDRESS.test(address)) tellMain('plexus:open-session', address);
  if (notice) tellMain('plexus:notice', notice);
}
function tellMain(channel, value) {
  const { webContents } = mainWindow, send = () => webContents.send(channel, value);
  if (webContents.isLoading()) webContents.once('did-finish-load', send); else send();
}
// ——— Island docking ———
// Top centre by default, like the iPhone island. A dock the user chose is kept
// while its display is connected, and re-fitted when the work area changes.
let dock = null, snapTimer = null;
const inside = (point, r) => point.x >= r.x && point.x < r.x + r.width && point.y >= r.y && point.y < r.y + r.height;
const areaAt = point => screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).workArea;
const windowRect = ({ cx, cy }) => ({ x: Math.round(cx - ISLAND.width / 2), y: Math.round(cy - ISLAND.height / 2), ...ISLAND });
function savedDock() {
  // Before 0.4.1 the window's top-left corner was saved, for a 460 px window
  // whose pill sat 8 px from its top.
  const legacy = settings.islandPosition;
  if (!settings.islandDock && Number.isFinite(legacy?.x) && Number.isFinite(legacy?.y)) {
    const point = { x: legacy.x + 230, y: legacy.y + 26 };
    settings.islandDock = { cx: point.x, cy: point.y, edge: legacy.y - areaAt(point).y < 16 ? 'top' : null };
  }
  if ('islandPosition' in settings) { delete settings.islandPosition; void saveSettings(); }
  const saved = settings.islandDock, point = saved && { x: saved.cx, y: saved.cy };
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || !screen.getAllDisplays().some(d => inside(point, d.bounds))) return defaultDock(screen.getPrimaryDisplay().workArea);
  return normalizeDock(saved, areaAt(point));
}
// The page lays the shape out around the window centre and keeps it inside
// the work area, given here in window coordinates.
function sendLayout() {
  if (!islandWindow || islandWindow.isDestroyed() || !dock) return;
  const rect = windowRect(dock), display = screen.getDisplayNearestPoint({ x: Math.round(dock.cx), y: Math.round(dock.cy) }), area = display.workArea;
  islandWindow.webContents.send('island:layout', { edge: dock.edge, anchor: { x: ISLAND.width / 2, y: ISLAND.height / 2 },
    area: { left: area.x - rect.x, top: area.y - rect.y, right: area.x + area.width - rect.x, bottom: area.y + area.height - rect.y },
    display: { id: display.id, bounds: display.bounds, scaleFactor: display.scaleFactor } });
}
function stopSnap() { clearTimeout(snapTimer); snapTimer = null; }
// Moves the window along a spring that starts at the release velocity.
function glideIsland(target, velocity = { x: 0, y: 0 }, bounce = 0.3) {
  stopSnap();
  const to = windowRect(target), [x0, y0] = islandWindow.getPosition();
  if (systemPreferences.getAnimationSettings?.().prefersReducedMotion) { islandWindow.setBounds(to); return; }
  // A hard flick carries into the glide, capped so it never flings far past.
  const cap = value => Math.max(-2400, Math.min(value, 2400)), started = performance.now();
  velocity = { x: cap(velocity.x), y: cap(velocity.y) };
  const step = () => {
    if (!islandWindow || islandWindow.isDestroyed()) return;
    const t = (performance.now() - started) / 1000;
    const x = springAt({ from: x0, to: to.x, velocity: velocity.x, bounce }, t), y = springAt({ from: y0, to: to.y, velocity: velocity.y, bounce }, t);
    if ((x.done && y.done) || t > 1.5) { islandWindow.setBounds(to); snapTimer = null; return; }
    islandWindow.setBounds({ x: Math.round(x.value), y: Math.round(y.value), ...ISLAND });
    snapTimer = setTimeout(step, 8);
  };
  step();
}
function placeIsland({ glide = false } = {}) {
  if (!islandWindow || islandWindow.isDestroyed()) return;
  dock = savedDock();
  if (glide) glideIsland(dock); else { stopSnap(); islandWindow.setBounds(windowRect(dock)); }
  sendLayout();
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
  islandWindow.webContents.on('did-finish-load', () => { sendLayout(); applyAppearance(); sendPreview(); });
  islandWindow.setContentProtection(appearance().material === 'glass');
  const created = islandWindow;
  islandWindow.on('closed', () => { if (islandWindow === created) islandWindow = null; });
  islandWindow.once('ready-to-show', () => { if (settings.island) islandWindow.showInactive(); });
  void islandWindow.loadURL(new URL('/island.html', base).href);
}
// Turning the island off closes its window, so it costs nothing while off:
// no renderer, no screen reading for the glass.
function setIsland(visible) {
  settings.island = visible === true; void saveSettings();
  if (settings.island) { if (!islandWindow || islandWindow.isDestroyed()) createIsland(); else islandWindow.showInactive(); }
  else {
    stopBackdrop(); stopSnap();
    if (islandWindow && !islandWindow.isDestroyed()) islandWindow.destroy();
    islandWindow = null; glassStatus = null;
  }
  if (tray) buildTray();
  if (mainAlive()) mainWindow.webContents.send('island-settings:visible', settings.island);
}
function buildTray() {
  const update = updates?.state(), ready = update?.phase === 'ready';
  const menu = Menu.buildFromTemplate([
    ...(ready ? [{ label: `重启以更新到 ${update.version}`, click: () => void updates.install({ relaunch: true }) }, { type: 'separator' }] : []),
    { label: '打开 Plexus', click: () => showMain() },
    { label: '显示灵动岛', type: 'checkbox', checked: settings.island, click: item => setIsland(item.checked) },
    { label: '设置…', click: () => showSettings('general') },
    ...(update?.supported ? [{ label: '检查更新…', click: () => { showSettings('updates'); void updates.check(); } }] : []),
    { label: '灵动岛回到顶部中央', enabled: Boolean(settings.islandDock), click: () => { settings.islandDock = null; void saveSettings(); placeIsland({ glide: true }); buildTray(); } },
    { type: 'separator' },
    { label: '开机时启动', type: 'checkbox', enabled: startup.state().supported, checked: startup.state().on, click: item => startup.set(item.checked) },
    { label: '在资源管理器中打开数据目录', click: () => void shell.openPath(join(root, '.plexus')) },
    { type: 'separator' },
    { label: '任务全部结束后关机', type: 'checkbox', checked: power?.afterWork === true, click: item => void powerAct({ action: 'after-work', enabled: item.checked }) },
    power && power.phase !== 'off' ? { label: '取消关机', enabled: power.phase !== 'leaving', click: () => void powerAct({ action: 'cancel' }) } : { label: '关机（先倒计时 60 秒）', click: () => void powerAct({ action: 'now' }) },
    { type: 'separator' },
    // Quitting stops the service too: the app and its service come and go
    // together. A downloaded update installs on the way out.
    { label: ready ? '退出并安装更新' : '退出 Plexus', click: async () => {
      if (updates?.ready && await updates.install({ relaunch: false })) return;
      await stopService(root); quit();
    } },
  ]);
  tray.setContextMenu(menu);
}
function quit() { quitting = true; app.quit(); }
// Starting with Windows: the tray and the settings page show the same switch.
const startup = createStartup({ app, changed: state => { if (tray) buildTray(); if (mainAlive()) mainWindow.webContents.send('startup:state', state); } });
ipcMain.handle('startup:get', event => fromMain(event) ? startup.state() : null);
ipcMain.handle('startup:set', (event, on) => fromMain(event) ? startup.set(on === true) : null);

// ——— Turning the computer off ———
// The service decides when (src/shutdown.mjs). This app shows the countdown
// above everything else, closes all programs and quits itself; a small
// script outlives it and turns the computer off. For tests, PLEXUS_SHUTDOWN_ONLY
// (process ids) limits what is closed, and PLEXUS_SHUTDOWN_DRYRUN names a file
// to write instead of turning anything off.
let power = null, powerWindow = null, powerApp = null;
const powerScript = name => join(app.isPackaged ? join(process.resourcesPath, 'plexus') : sourceRoot, 'scripts', name);
const powerShell = (name, args) => spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', powerScript(name), ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
const powerAct = async input => serviceCall(await connection(root), '/api/shutdown', input, 5000);
const powerPopup = {
  async show() {
    if (powerWindow && !powerWindow.isDestroyed()) { powerWindow.show(); powerWindow.focus(); return; }
    const win = powerWindow = new BrowserWindow({ width: 460, height: 268, useContentSize: true, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, center: true, show: false, title: 'Plexus 关机', icon, titleBarStyle: 'hidden', backgroundMaterial: 'mica', backgroundColor: '#00000000',
      webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
    win.setAlwaysOnTop(true, 'screen-saver'); guard(win.webContents);
    // Closing it is an answer too: no.
    win.on('close', () => { if (powerWindow !== win) return; powerWindow = null; if (!quitting) { powerApp?.dismissed(); void powerAct({ action: power?.result ? 'dismiss' : 'cancel' }); } });
    await win.loadURL(new URL('/shutdown.html', base).href);
    win.show(); win.focus(); win.flashFrame(true); shell.beep();
  },
  hide() { const win = powerWindow; powerWindow = null; if (win && !win.isDestroyed()) win.destroy(); },
};
function closePrograms(onLine, first) {
  const mine = app.getAppMetrics().map(m => m.pid).join(',');
  const child = powerShell('close-apps.ps1', ['-Whole', CLOSE_APPS.join('|'), '-Not', mine, ...(first.length ? ['-Quit', first.join('|')] : []), ...(process.env.PLEXUS_SHUTDOWN_ONLY ? ['-Only', process.env.PLEXUS_SHUTDOWN_ONLY] : [])]);
  let rest = '', ended = false;
  child.stdout.setEncoding('utf8'); child.stdout.on('data', text => {
    const lines = (rest + text).split(/\r?\n/); rest = lines.pop();
    for (const line of lines) { try { const value = JSON.parse(line); if (value.done) ended = true; else onLine(value); } catch { /* not ours */ } }
  });
  return { done: new Promise(resolve => { child.once('error', () => resolve(false)); child.once('close', () => resolve(ended)); }), stop: () => child.kill() };
}
async function leaveAndPowerOff() {
  const record = await connection(root), wait = [process.pid, record?.pid].filter(Number.isInteger).join(',');
  const child = spawn(process.execPath, [powerScript('finish-shutdown.mjs'), wait, ...(process.env.PLEXUS_SHUTDOWN_DRYRUN ? [process.env.PLEXUS_SHUTDOWN_DRYRUN] : [])], { env: { ...childEnv(), ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, detached: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); }); child.unref();
  await stopService(root); quit();
}
function setupPower() {
  powerApp = createShutdown({
    call: async input => serviceCall(await connection(root), '/api/shutdown/desktop', input, 40_000), popup: powerPopup, closeApps: closePrograms, leave: leaveAndPowerOff,
    onState: next => { const before = power; power = next; if (tray && (before?.afterWork !== next.afterWork || before?.phase !== next.phase)) buildTray(); },
  });
  powerApp.start();
}

// ——— Island messages: hover hit-testing, opening a session, opening the app ———
ipcMain.on('island:interactive', (event, value) => {
  if (event.sender === islandWindow?.webContents) islandWindow.setIgnoreMouseEvents(value !== true, { forward: true });
});
ipcMain.on('island:open-session', (event, address) => { if (event.sender === islandWindow?.webContents && ADDRESS.test(address)) showMain(address); });
ipcMain.on('island:open-client', (event, address) => { if (event.sender === islandWindow?.webContents && ADDRESS.test(address)) void openClient(address, islandWindow); });
ipcMain.handle('main:open-client', (event, address) => fromMain(event) && ADDRESS.test(address) ? openClient(address, mainWindow) : null);
ipcMain.on('island:open-main', event => { if (event.sender === islandWindow?.webContents) showMain(); });

// ——— Opening a session in its own app ———
// The service works out what to open, and open-client.mjs checks it. Windows
// lets only the app in front, or one it starts, bring another app forward: the
// window the user has just clicked holds the front (the island takes it for a
// moment) so that the app it starts can take it over. If nothing opens, Plexus
// shows the session instead.
function holdFront(win) {
  if (!win || win.isDestroyed()) return { held: false, wait: async () => false, release() {} };
  let left = false, wake = null;
  const onBlur = () => { left = true; wake?.(true); };
  const island = win === islandWindow;
  if (island) win.setFocusable(true);
  win.focus();
  const held = win.isFocused();
  win.on('blur', onBlur);
  return {
    held,
    wait: ms => left ? Promise.resolve(true) : new Promise(resolve => { wake = resolve; setTimeout(() => resolve(left), ms); }),
    release() { win.removeListener('blur', onBlur); if (island && !win.isDestroyed()) win.setFocusable(false); },
  };
}
// Starts the app registered for a link scheme; a running app hands the
// arguments to its open instance and comes to the front.
async function launchApp(scheme, args) {
  if (process.platform !== 'win32') return false;
  const info = await app.getApplicationInfoForProtocol(scheme + '://').catch(() => null);
  if (!info?.path || !existsSync(info.path)) return false;
  return new Promise(resolve => {
    const child = spawn(info.path, args, { detached: true, stdio: 'ignore', env: childEnv() });
    child.once('error', () => resolve(false)); child.once('spawn', () => { child.unref(); resolve(true); });
  });
}
let opening = false;
async function openClient(address, from) {
  if (opening) return null;
  opening = true;
  const front = holdFront(from);
  let plan = null;
  try {
    plan = await serviceCall(await connection(root), '/api/sessions/open-client', { address }, 8000);
    const steps = checkPlan(plan, { exists: existsSync });
    if (steps && await runPlan(steps, { launch: launchApp, openUrl: url => shell.openExternal(url), front })) return true;
  } finally { front.release(); opening = false; }
  const reason = plan?.reason || (plan?.app ? `没能打开 ${plan.app}。` : '');
  if (from === mainWindow) { if (reason) tellMain('plexus:notice', reason); return false; }
  showMain(address, reason ? reason.replace(/。$/, '') + '，已改在 Plexus 中显示。' : null);
  return false;
}
// Dragging moves the window with the pointer; the page has already turned the
// pill horizontal and floating. Bounds, not position, keep the size exact on
// scaled displays.
ipcMain.on('island:move', (event, delta) => {
  if (event.sender !== islandWindow?.webContents || !Number.isFinite(delta?.dx) || !Number.isFinite(delta?.dy)) return;
  stopSnap();
  const [x, y] = islandWindow.getPosition(); islandWindow.setBounds({ x: Math.round(x + delta.dx), y: Math.round(y + delta.dy), ...ISLAND });
});
// Letting go: snap to the edge the flick points at, or float where it was held.
ipcMain.on('island:move-end', (event, release) => {
  if (event.sender !== islandWindow?.webContents) return;
  const [x, y] = islandWindow.getPosition(), point = { x: x + ISLAND.width / 2, y: y + ISLAND.height / 2 };
  const velocity = { x: Number.isFinite(release?.vx) ? release.vx : 0, y: Number.isFinite(release?.vy) ? release.vy : 0 };
  dock = dockTarget({ cx: point.x, cy: point.y, vx: velocity.x, vy: velocity.y, hold: release?.hold === true }, areaAt(point));
  settings.islandDock = dock; void saveSettings(); buildTray();
  const bounce = Number.isFinite(release?.bounce) ? Math.max(0, Math.min(0.6, release.bounce)) : 0.3;
  sendLayout(); glideIsland(dock, velocity, bounce);
});

// ——— Live backdrop for Liquid Glass ———
// native/plexus-backdrop.exe reads only the region under the island, straight
// from the GPU, and only when Windows reports a change there; the island gets
// one frame at a time (the next goes once it has drawn the last). Without the
// reader, or if it stops, the island falls back to Chromium's screen capture.
const backdropReader = () => app.isPackaged ? join(process.resourcesPath, 'plexus', 'native', 'plexus-backdrop.exe') : join(sourceRoot, 'native', 'plexus-backdrop.exe');
let backdrop = null;
function stopBackdrop() {
  if (!backdrop) return;
  const { child } = backdrop; backdrop = null;
  try { child.stdin.end('quit\n'); } catch { /* already gone */ }
  setTimeout(() => { if (child.exitCode === null) child.kill(); }, 1000);
}
function startBackdrop() {
  stopBackdrop();
  const reader = backdropReader();
  if (!dock || !existsSync(reader)) return null;
  const display = screen.getDisplayNearestPoint({ x: Math.round(dock.cx), y: Math.round(dock.cy) });
  const center = screen.dipToScreenPoint({ x: display.bounds.x + display.bounds.width / 2, y: display.bounds.y + display.bounds.height / 2 });
  const child = spawn(reader, ['--x', String(Math.round(center.x)), '--y', String(Math.round(center.y))], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const state = backdrop = { child, display, latest: null, busy: false };
  state.pump = () => {
    if (backdrop !== state || state.busy || !state.latest || !islandWindow || islandWindow.isDestroyed()) return;
    islandWindow.webContents.send('island:backdrop-frame', state.latest); state.latest = null; state.busy = true;
  };
  let errors = '';
  const lost = detail => {
    if (backdrop !== state) return;
    backdrop = null; if (child.exitCode === null) child.kill();
    islandLog('backdrop reader stopped:', String(detail || errors).trim().slice(0, 300));
    if (islandWindow && !islandWindow.isDestroyed()) islandWindow.webContents.send('island:backdrop-lost', { detail: String(detail || errors).trim().slice(0, 300) });
  };
  const parse = frameParser(frame => { state.latest = frame; state.pump(); });
  child.stdout.on('data', chunk => { try { parse(chunk); } catch (error) { lost(error.message); } });
  child.stderr.on('data', data => { errors = (errors + data).slice(-600); });
  child.stdin.on('error', () => {});
  child.on('error', error => lost(error.message));
  child.on('exit', code => lost(errors || 'reader exited with ' + code));
  return { display: { id: display.id, bounds: display.bounds, scaleFactor: display.scaleFactor } };
}
const fromIsland = event => Boolean(islandWindow && !islandWindow.isDestroyed() && event.sender === islandWindow.webContents);
// What happened to the glass's backdrop, for when the island turns opaque:
// island.log in the app's data folder, started afresh once past 256 KB.
const islandLogFile = () => join(app.getPath('userData'), 'island.log');
let islandLogChecked = false;
function islandLog(...parts) {
  void (async () => {
    if (!islandLogChecked) { islandLogChecked = true; if ((await stat(islandLogFile()).catch(() => null))?.size > 262144) await writeFile(islandLogFile(), ''); }
    await appendFile(islandLogFile(), `${new Date().toISOString()} ${parts.join(' ')}\n`);
  })().catch(() => {});
}
// After sleep or unlocking the screen the reader may be alive but blind; the
// island starts it afresh.
function restartBackdrop(reason) {
  if (!islandWindow || islandWindow.isDestroyed() || appearance().material !== 'glass') return;
  islandLog('backdrop restart:', reason); islandWindow.webContents.send('island:backdrop-restart');
}
ipcMain.handle('island:backdrop-start', event => fromIsland(event) && appearance().material === 'glass' ? startBackdrop() : null);
ipcMain.on('island:backdrop-stop', event => { if (fromIsland(event)) stopBackdrop(); });
// The region the island needs, in DIP on its display; the reader wants pixels.
ipcMain.on('island:backdrop-region', (event, region) => {
  if (!fromIsland(event) || !backdrop) return;
  const scale = backdrop.display.scaleFactor, [x, y, width, height] = [region?.x, region?.y, region?.width, region?.height].map(Number);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0 || width > 20000 || height > 20000) return;
  backdrop.child.stdin.write(`region ${Math.floor(x * scale)} ${Math.floor(y * scale)} ${Math.ceil(width * scale)} ${Math.ceil(height * scale)}\n`);
});
ipcMain.on('island:backdrop-rate', (event, fps) => {
  if (fromIsland(event) && backdrop && Number.isFinite(fps)) backdrop.child.stdin.write(`rate ${Math.max(1, Math.min(120, Math.round(fps)))}\n`);
});
ipcMain.on('island:backdrop-ack', event => { if (fromIsland(event) && backdrop) { backdrop.busy = false; backdrop.pump(); } });

// ——— Island settings ———
// Snapping, springiness and the Liquid Glass material, edited in their own
// window and applied to the island live. The rules come from the Plexus
// copy in use (public/island-appearance.mjs); an older copy without them gets
// the values stored as plain primitives.
let sanitize = value => Object.fromEntries(Object.entries(value && typeof value === 'object' ? value : {})
  .filter(([key, item]) => /^[A-Za-z]{1,32}$/.test(key) && ['string', 'number', 'boolean'].includes(typeof item)));
async function loadAppearanceRules() {
  try { ({ sanitizeAppearance: sanitize } = await import(pathToFileURL(join(root, 'public', 'island-appearance.mjs')).href)); }
  catch { /* keep the plain filter */ }
}
const appearance = () => sanitize(settings.islandAppearance || {});
let glassStatus = null, previewRequested = false;
const mainAlive = () => Boolean(mainWindow && !mainWindow.isDestroyed());
// Liquid Glass reads the screen behind the island, so the island itself is
// left out of every capture while it is on (screenshots included).
function applyAppearance() {
  const value = appearance();
  if (value.material !== 'glass') stopBackdrop();
  if (islandWindow && !islandWindow.isDestroyed()) { islandWindow.setContentProtection(value.material === 'glass'); islandWindow.webContents.send('island:appearance', value); }
  if (mainAlive()) mainWindow.webContents.send('island-settings:changed', value);
}
// While the island page of Settings is on screen, the island stays expanded
// as a preview (if that is wanted).
function sendPreview() {
  const on = Boolean(previewRequested && mainAlive() && mainWindow.isVisible() && appearance().previewWhileEditing);
  if (islandWindow && !islandWindow.isDestroyed()) islandWindow.webContents.send('island:preview', on);
}
// All settings live in one place: the Settings sheet of the main window.
function showSettings(pane = 'island') {
  showMain(); tellMain('plexus:open-settings', pane);
}
const fromMain = event => Boolean(mainAlive() && event.sender === mainWindow.webContents);
ipcMain.handle('island-settings:get', event => fromMain(event) ? { settings: appearance(), glass: glassStatus, visible: settings.island } : null);
ipcMain.handle('island-settings:visible', (event, on) => { if (!fromMain(event)) return null; setIsland(on === true); return settings.island; });
ipcMain.handle('island-settings:set', (event, changes) => {
  if (!fromMain(event)) return null;
  if (changes && typeof changes === 'object' && JSON.stringify(changes).length <= 4096) {
    settings.islandAppearance = sanitize({ ...appearance(), ...changes }); void saveSettings(); applyAppearance(); sendPreview();
  }
  return appearance();
});
ipcMain.handle('island-settings:reset', event => {
  if (!fromMain(event)) return null;
  settings.islandAppearance = sanitize({}); void saveSettings(); applyAppearance(); sendPreview();
  return appearance();
});
ipcMain.on('island-settings:preview', (event, on) => { if (fromMain(event)) { previewRequested = on === true; sendPreview(); } });
ipcMain.on('island:open-settings', event => { if (event.sender === islandWindow?.webContents) showSettings('island'); });
// The screen under the island, for the glass to read. Only the island asks,
// and only while the glass is on.
ipcMain.handle('island:capture-source', async event => {
  if (event.sender !== islandWindow?.webContents || appearance().material !== 'glass' || !dock) return null;
  const display = screen.getDisplayNearestPoint({ x: Math.round(dock.cx), y: Math.round(dock.cy) });
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  const source = sources.find(item => item.display_id === String(display.id)) || (sources.length === 1 ? sources[0] : null);
  return source ? { id: source.id, display: { id: display.id, bounds: display.bounds, scaleFactor: display.scaleFactor } } : null;
});
ipcMain.on('island:glass-status', (event, status) => {
  if (event.sender !== islandWindow?.webContents) return;
  if (JSON.stringify(status) !== JSON.stringify(glassStatus)) islandLog('glass:', JSON.stringify(status));
  glassStatus = status;
  if (mainAlive()) mainWindow.webContents.send('island-settings:glass-status', status);
});

// ——— Software updates ———
// Only the installed app updates itself; from source, git does. A test can
// point the updater at a local feed with PLEXUS_UPDATE_FEED.
let updates = null;
const updateLog = () => join(app.getPath('userData'), 'updates.log');
const logLine = level => (...parts) => void appendFile(updateLog(), `${new Date().toISOString()} ${level} ${parts.map(part => part instanceof Error ? part.stack || part.message : String(part)).join(' ')}\n`).catch(() => {});
const updateLogger = { info: logLine('info'), warn: logLine('warn'), error: logLine('error') };
function updateFeed() {
  const value = process.env.PLEXUS_UPDATE_FEED;
  return typeof value === 'string' && /^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/)/.test(value) ? value : null;
}
async function serviceGone(timeout = 15000) {
  for (const started = Date.now(); Date.now() - started < timeout; await sleep(300)) if (!await alive(base)) return true;
  return false;
}
async function setupUpdates() {
  try { if ((await stat(updateLog())).size > 512 * 1024) await rename(updateLog(), updateLog() + '.old'); } catch { /* no log yet */ }
  let installing = false, trayReady = false;
  updates = createUpdates({
    current: app.getVersion(), supported: app.isPackaged, auto: settings.autoUpdate !== false, feed: updateFeed(), logger: updateLogger,
    load: async () => (await import('electron-updater')).default.autoUpdater,
    // The installer replaces Plexus.exe, which also runs the service, so the
    // service stops first, the way quitting does.
    beforeInstall: async () => { installing = true; await stopService(root); await serviceGone(); quitting = true; stopBackdrop(); },
    onState: state => {
      if (mainAlive()) mainWindow.webContents.send('updates:state', state);
      if (tray && trayReady !== (state.phase === 'ready')) { trayReady = state.phase === 'ready'; buildTray(); }
      // The installer did not start: bring the service back.
      if (installing && state.phase !== 'installing') { installing = false; quitting = false; void ensureService(root).catch(error => updateLogger.error(error)); }
    },
  });
  updates.start();
}
ipcMain.handle('updates:get', event => fromMain(event) ? updates?.state() ?? null : null);
ipcMain.handle('updates:check', event => fromMain(event) && updates ? updates.check() : null);
ipcMain.handle('updates:download', event => fromMain(event) && updates ? updates.download() : null);
ipcMain.handle('updates:install', event => fromMain(event) && updates ? updates.install({ relaunch: true }) : false);
ipcMain.handle('updates:auto', (event, on) => {
  if (!fromMain(event) || !updates) return null;
  settings.autoUpdate = on === true; void saveSettings();
  return updates.setAuto(settings.autoUpdate);
});

// ——— One Plexus app per Windows user ———
// Electron's own lock is kept per data folder, so the installed app and a copy
// run from source would not see each other. A named pipe, per user, does; it
// disappears with the process, so nothing is ever left locked. A second start
// asks the first to show its window, then quits.
const INSTANCE_PIPE = '\\\\.\\pipe\\plexus-desktop-' + createHash('sha256').update(userInfo().username).digest('hex').slice(0, 12);
let pendingShow = false;
function claimInstance() {
  return new Promise(resolve => {
    const server = createServer(socket => {
      socket.on('error', () => {});
      socket.once('data', () => { if (base) showMain(); else pendingShow = true; });
    });
    server.once('error', error => {
      if (error.code !== 'EADDRINUSE') { resolve(true); return; }
      const client = createConnection(INSTANCE_PIPE, () => client.end('show\n', () => resolve(false)));
      client.once('error', () => resolve(true));
    });
    server.listen(INSTANCE_PIPE, () => resolve(true));
  });
}

if (!app.requestSingleInstanceLock() || !(await claimInstance())) app.quit();
else {
  app.on('second-instance', () => { if (base) showMain(); else pendingShow = true; });
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => { quitting = true; stopBackdrop(); });
  app.whenReady().then(async () => {
    app.setAppUserModelId('dev.plexus.desktop');
    await loadSettings();
    root = await pickRoot();
    await loadAppearanceRules();
    try { base = await ensureService(root); }
    catch (error) { const { dialog } = await import('electron'); dialog.showErrorBox('Plexus', error.message); app.exit(1); return; }
    await setupUpdates();
    tray = new Tray(join(here, 'build', 'tray.png')); tray.setToolTip('Plexus'); tray.on('click', () => showMain());
    buildTray(); setupPower();
    if (!hidden) createMain();
    // The installer starts the new version with --updated.
    if (process.argv.includes('--updated')) showMain(null, `Plexus 已更新到 ${app.getVersion()}`);
    if (settings.island) createIsland();
    if (pendingShow) showMain();
    nativeTheme.on('updated', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitleBarOverlay(overlay());
    });
    screen.on('display-metrics-changed', placeIsland); screen.on('display-added', placeIsland); screen.on('display-removed', placeIsland);
    for (const event of ['resume', 'unlock-screen']) powerMonitor.on(event, () => setTimeout(() => restartBackdrop(event), 1500));
  });
}
