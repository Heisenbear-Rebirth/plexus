import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createUpdates, describeError, notesUrl, FIRST_CHECK_MS, CHECK_EVERY_MS } from '../desktop/updates.mjs';
import { describeUpdate } from '../public/updates-pane.mjs';

// electron-updater's autoUpdater, reduced to what Plexus uses.
function fakeUpdater({ latest = null, failCheck = null } = {}) {
  const u = new EventEmitter();
  Object.assign(u, { feed: null, installs: [], downloads: 0 });
  u.setFeedURL = options => { u.feed = options; };
  u.checkForUpdates = async () => {
    u.emit('checking-for-update');
    if (failCheck) { u.emit('error', failCheck); throw failCheck; }
    if (!latest) { u.emit('update-not-available', { version: '0.7.0' }); return { updateInfo: { version: '0.7.0' } }; }
    u.emit('update-available', { version: latest });
    return { updateInfo: { version: latest }, downloadPromise: u.autoDownload ? u.downloadUpdate() : null };
  };
  u.downloadUpdate = async () => {
    u.downloads++;
    for (const percent of [12.5, 60, 99.9]) u.emit('download-progress', { percent });
    u.emit('update-downloaded', { version: latest });
    return [];
  };
  u.quitAndInstall = (silent, relaunch) => u.installs.push({ silent, relaunch });
  return u;
}
function fakeTimers() {
  const timers = { pending: new Map(), next: 1 };
  timers.setTimeout = (fn, ms) => { const id = timers.next++; timers.pending.set(id, { fn, ms, every: false }); return id; };
  timers.setInterval = (fn, ms) => { const id = timers.next++; timers.pending.set(id, { fn, ms, every: true }); return id; };
  timers.clearTimeout = timers.clearInterval = id => timers.pending.delete(id);
  return timers;
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('a new release downloads in the background and waits, ready, for the user', async () => {
  const u = fakeUpdater({ latest: '0.7.1' }), seen = [];
  let clock = 0;
  const updates = createUpdates({ load: async () => u, current: '0.7.0', onState: s => seen.push(s.phase), now: () => (clock += 1000) });
  const state = await updates.check();
  await settle();
  assert.equal(u.allowPrerelease, true, 'every Plexus release so far is a GitHub pre-release');
  assert.equal(u.autoInstallOnAppQuit, false, 'installing waits for the service to stop first');
  assert.equal(u.autoDownload, true);
  assert.ok(seen.includes('checking') && seen.includes('downloading'));
  assert.equal(updates.state().phase, 'ready');
  assert.equal(updates.state().version, '0.7.1');
  assert.equal(updates.state().notesUrl, notesUrl('0.7.1'));
  assert.equal(updates.ready, true);
  assert.ok(state.checkedAt > 0);
  assert.deepEqual(u.installs, [], 'nothing installs on its own');
});

test('with automatic updates off a found version waits until asked, or until they are turned on', async () => {
  const u = fakeUpdater({ latest: '0.7.1' });
  const updates = createUpdates({ load: async () => u, current: '0.7.0', auto: false });
  await updates.check();
  assert.equal(updates.state().phase, 'available');
  assert.equal(u.downloads, 0);
  await updates.download();
  assert.equal(updates.state().phase, 'ready');

  const v = fakeUpdater({ latest: '0.7.2' });
  const other = createUpdates({ load: async () => v, current: '0.7.0', auto: false, timers: fakeTimers() });
  await other.check();
  assert.equal(other.state().phase, 'available');
  other.setAuto(true); await settle(); await settle();
  assert.equal(v.autoDownload, true);
  assert.equal(other.state().phase, 'ready');
});

test('an up-to-date check and failures are reported in plain words', async () => {
  const latest = createUpdates({ load: async () => fakeUpdater(), current: '0.7.0' });
  assert.equal((await latest.check()).phase, 'latest');

  const offline = Object.assign(new Error('net::ERR_INTERNET_DISCONNECTED'), { code: 'ERR_INTERNET_DISCONNECTED' });
  const failing = createUpdates({ load: async () => fakeUpdater({ failCheck: offline }), current: '0.7.0' });
  const state = await failing.check();
  assert.equal(state.phase, 'error');
  assert.match(state.error, /连不上 GitHub/);

  assert.match(describeError({ code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND', message: 'x' }), /还没有可以更新的版本/);
  assert.match(describeError({ code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND', message: 'x' }), /latest\.yml/);
  assert.match(describeError(new Error('sha512 checksum mismatch, expected abc')), /校验/);
  assert.match(describeError(new Error('something odd\nstack')), /^更新失败：something odd$/);
});

test('a downloaded update stays ready when a later check fails', async () => {
  const u = fakeUpdater({ latest: '0.7.1' });
  const updates = createUpdates({ load: async () => u, current: '0.7.0' });
  await updates.check(); await settle();
  assert.equal(updates.state().phase, 'ready');
  u.checkForUpdates = async () => { u.emit('checking-for-update'); const error = new Error('socket hang up'); u.emit('error', error); throw error; };
  await updates.check();
  assert.equal(updates.state().phase, 'ready');
  assert.equal(updates.state().version, '0.7.1');
});

test('installing stops the service first, then runs the installer silently', async () => {
  const u = fakeUpdater({ latest: '0.7.1' }), order = [];
  u.quitAndInstall = (silent, relaunch) => order.push(['install', silent, relaunch]);
  const updates = createUpdates({ load: async () => u, current: '0.7.0', beforeInstall: async () => { order.push(['stop service']); } });
  assert.equal(await updates.install(), false, 'nothing to install yet');
  await updates.check(); await settle();
  assert.equal(await updates.install({ relaunch: true }), true);
  assert.deepEqual(order, [['stop service'], ['install', true, true]]);
  assert.equal(updates.state().phase, 'installing');

  // If stopping the service fails, the update stays ready to try again.
  const v = fakeUpdater({ latest: '0.7.1' });
  const failing = createUpdates({ load: async () => v, current: '0.7.0', beforeInstall: async () => { throw new Error('busy'); } });
  await failing.check(); await settle();
  assert.equal(await failing.install(), false);
  assert.equal(failing.state().phase, 'ready');
  assert.deepEqual(v.installs, []);
});

test('running from source never loads the updater', async () => {
  let loaded = false;
  const timers = fakeTimers();
  const updates = createUpdates({ load: async () => { loaded = true; return fakeUpdater(); }, current: '0.7.0', supported: false, timers });
  updates.start();
  assert.equal(timers.pending.size, 0);
  assert.equal((await updates.check()).phase, 'unsupported');
  assert.equal(loaded, false);
});

test('automatic updates check shortly after start and every few hours; off stops that', async () => {
  const timers = fakeTimers(), u = fakeUpdater();
  const updates = createUpdates({ load: async () => u, current: '0.7.0', timers });
  updates.start();
  const scheduled = [...timers.pending.entries()];
  assert.deepEqual(scheduled.map(([, t]) => [t.ms, t.every]), [[FIRST_CHECK_MS, false], [CHECK_EVERY_MS, true]]);
  // The first check fires (a fired timeout is gone).
  timers.pending.delete(scheduled[0][0]); scheduled[0][1].fn(); await settle(); await settle();
  assert.equal(updates.state().phase, 'latest');
  updates.setAuto(false);
  assert.equal(timers.pending.size, 0);
  assert.equal(updates.state().auto, false);
});

test('a local test feed replaces GitHub only when given', async () => {
  const u = fakeUpdater();
  await createUpdates({ load: async () => u, current: '0.7.0', feed: 'http://127.0.0.1:9/feed/' }).check();
  assert.deepEqual(u.feed, { provider: 'generic', url: 'http://127.0.0.1:9/feed/' });
  const v = fakeUpdater();
  await createUpdates({ load: async () => v, current: '0.7.0' }).check();
  assert.equal(v.feed, null);
});

test('the Software Update page says what is happening and offers one action', () => {
  assert.equal(describeUpdate({ phase: 'unsupported', current: '0.7.0' }).action, undefined);
  assert.deepEqual(describeUpdate({ phase: 'latest', current: '0.7.0', checkedAt: Date.now() }).action, { label: '检查更新', run: 'check' });
  const downloading = describeUpdate({ phase: 'downloading', current: '0.7.0', version: '0.7.1', percent: 42 });
  assert.equal(downloading.progress, 42);
  assert.equal(downloading.action.disabled, true);
  const ready = describeUpdate({ phase: 'ready', current: '0.7.0', version: '0.7.1' });
  assert.equal(ready.action.run, 'install');
  assert.equal(ready.action.primary, true);
  assert.match(ready.title, /0\.7\.1/);
  assert.equal(describeUpdate({ phase: 'error', error: '连不上 GitHub。' }).warn, true);
  assert.equal(describeUpdate({ phase: 'available', current: '0.7.0', version: '0.7.1' }).action.run, 'download');
});

test('the packaged app ships everything it imports and publishes update info to GitHub', async () => {
  const pkg = JSON.parse(await readFile(new URL('../desktop/package.json', import.meta.url), 'utf8'));
  const main = await readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
  for (const [, file] of main.matchAll(/from '\.\/([\w-]+\.mjs)'/g)) assert.ok(pkg.build.files.includes(file), `${file} is packaged`);
  assert.ok(pkg.build.files.includes('updates.mjs'));
  assert.ok(pkg.dependencies['electron-updater'], 'electron-updater is a runtime dependency');
  assert.deepEqual(pkg.build.publish.map(p => [p.provider, p.owner, p.repo]), [['github', 'Heisenbear-Rebirth', 'plexus']]);
  assert.equal(pkg.build.win.artifactName, 'Plexus-Setup-${version}.${ext}');
  const root = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, root.version, 'the app and the service carry the same version');
});

test('a silent update keeps shortcuts and start at sign-in', async () => {
  const script = await readFile(new URL('../desktop/build/installer.nsh', import.meta.url), 'utf8');
  const uninstall = script.slice(script.indexOf('!macro customUnInstall'));
  assert.match(uninstall, /\$\{ifNot\} \$\{isUpdated\}[\s\S]*DeleteRegValue[\s\S]*\$\{endIf\}/);
  const install = script.slice(script.indexOf('!macro customInstall'), script.indexOf('!macroend', script.indexOf('!macro customInstall')));
  assert.match(install, /\$\{If\} \$PlexusOptionsShown == "1"/);
  assert.ok(install.indexOf('$PlexusOptionsShown') < install.indexOf('CreateShortCut'), 'only the options page changes them');
});

test('every page module the management page and island load is served', async () => {
  const server = await readFile(new URL('../src/http-server.mjs', import.meta.url), 'utf8');
  const seen = new Set(), queue = ['app.js', 'island.mjs'];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const source = await readFile(new URL('../public/' + file, import.meta.url), 'utf8');
    for (const [, name] of source.matchAll(/(?:from|import\()\s*'\.\/([\w-]+\.mjs)'/g)) queue.push(name);
  }
  for (const file of seen) assert.ok(server.includes(`'/${file}': ['${file}'`), `/${file} is in the static whitelist`);
});
