// Software updates. New versions come from the GitHub releases of Plexus,
// through electron-updater: it reads latest.yml from the newest release,
// downloads the installer and checks its SHA-512 before keeping it.
// Checking and downloading can run on their own in the background; installing
// always waits for the user ("restart and update", or quitting from the tray),
// because it stops the Plexus service first and then runs the installer
// silently.
export const REPOSITORY = Object.freeze({ owner: 'Heisenbear-Rebirth', repo: 'plexus' });
export const notesUrl = version => `https://github.com/${REPOSITORY.owner}/${REPOSITORY.repo}/releases/tag/v${encodeURIComponent(version)}`;
export const FIRST_CHECK_MS = 20_000;
export const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;
const BUSY = new Set(['checking', 'downloading', 'installing']);

// What went wrong, in words the settings page can show.
export function describeError(error) {
  const code = String(error?.code || ''), text = String(error?.message || error || '');
  if (/ERR_UPDATER_(LATEST_VERSION_NOT_FOUND|NO_PUBLISHED_VERSIONS)/.test(code)) return 'GitHub 上还没有可以更新的版本。';
  if (code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') return '最新的发布缺少更新信息（latest.yml），暂时无法自动更新。';
  if (/sha512 checksum mismatch|ERR_CHECKSUM_MISMATCH/i.test(text)) return '下载的文件没有通过校验，已经丢弃。请稍后再试。';
  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENETUNREACH|net::ERR_|socket hang up|timeout/i.test(code + ' ' + text)) return '连不上 GitHub。请检查网络后再试。';
  if (/\b(403|429)\b/.test(text) && /github/i.test(text)) return 'GitHub 暂时拒绝了请求（可能是访问太频繁），稍后会再试。';
  if (/ENOSPC/.test(code + text)) return '磁盘空间不足，无法下载更新。';
  return '更新失败：' + (text.split('\n')[0].slice(0, 200) || '未知错误');
}

// load: resolves to electron-updater's autoUpdater (loaded only when needed).
// supported: false when running from source, where git keeps Plexus current.
// auto: check and download in the background.
// beforeInstall: stops the service; the updater then quits the app.
export function createUpdates({ load, current, supported = true, auto = true, feed = null, logger = null, onState = () => {}, beforeInstall = async () => {}, now = Date.now, timers = globalThis }) {
  const state = { supported, auto, phase: supported ? 'idle' : 'unsupported', current, version: null, percent: null, error: null, checkedAt: null, notesUrl: null, downloaded: null };
  let updater = null, loading = null, firstTimer = null, everyTimer = null, lastProgress = 0;
  const snapshot = () => ({ ...state });
  const emit = changes => { Object.assign(state, changes); onState(snapshot()); };
  // After a failure, an update that is already downloaded stays ready.
  const failed = error => emit(state.downloaded ? { phase: 'ready', version: state.downloaded, error: null } : { phase: 'error', error: describeError(error) });

  function attach(u) {
    u.logger = logger; u.autoDownload = state.auto; u.autoInstallOnAppQuit = false;
    // Every Plexus release so far is marked as a pre-release on GitHub, so the
    // newest release is the update, whatever its flag.
    u.allowPrerelease = true; u.allowDowngrade = false; u.disableWebInstaller = true;
    if (feed) u.setFeedURL({ provider: 'generic', url: feed });
    u.on('checking-for-update', () => emit({ phase: 'checking', error: null }));
    u.on('update-available', info => emit({ phase: u.autoDownload ? 'downloading' : 'available', version: info.version, notesUrl: notesUrl(info.version), percent: u.autoDownload ? 0 : null, checkedAt: now(), error: null }));
    u.on('update-not-available', () => emit({ phase: state.downloaded ? 'ready' : 'latest', version: state.downloaded, checkedAt: now(), error: null }));
    u.on('download-progress', progress => {
      const percent = Math.max(0, Math.min(99, Math.floor(Number(progress?.percent) || 0)));
      if (now() - lastProgress < 250 && percent === state.percent) return;
      lastProgress = now(); emit({ phase: 'downloading', percent });
    });
    u.on('update-downloaded', info => emit({ phase: 'ready', version: info.version, downloaded: info.version, notesUrl: notesUrl(info.version), percent: 100, error: null }));
    u.on('error', failed);
  }
  async function updaterReady() {
    if (updater) return updater;
    loading ||= Promise.resolve().then(load).then(u => { attach(u); updater = u; return u; });
    try { return await loading; } catch (error) { loading = null; throw error; }
  }

  async function check() {
    if (!state.supported || BUSY.has(state.phase)) return snapshot();
    try {
      const u = await updaterReady();
      emit({ phase: 'checking', error: null });
      const result = await u.checkForUpdates();
      // The download reports through events; its promise is only kept quiet.
      result?.downloadPromise?.catch?.(() => {});
      if (!result && state.phase === 'checking') emit({ phase: 'idle' });
    } catch (error) { failed(error); }
    return snapshot();
  }
  async function download() {
    if (!state.supported || state.phase !== 'available') return snapshot();
    try { const u = await updaterReady(); emit({ phase: 'downloading', percent: 0, error: null }); await u.downloadUpdate(); }
    catch (error) { failed(error); }
    return snapshot();
  }
  // relaunch: open Plexus again after installing (not when quitting).
  async function install({ relaunch = true } = {}) {
    if (state.phase !== 'ready' || !updater) return false;
    emit({ phase: 'installing', error: null });
    try { await beforeInstall(); updater.quitAndInstall(true, relaunch); return true; }
    catch (error) { failed(error); return false; }
  }
  function schedule() {
    timers.clearTimeout(firstTimer); timers.clearInterval(everyTimer); firstTimer = everyTimer = null;
    if (!state.supported || !state.auto) return;
    firstTimer = timers.setTimeout(() => { firstTimer = null; if (state.phase !== 'ready') void check(); }, FIRST_CHECK_MS);
    everyTimer = timers.setInterval(() => { if (state.phase !== 'ready') void check(); }, CHECK_EVERY_MS);
  }
  function setAuto(on) {
    emit({ auto: on === true });
    if (updater) updater.autoDownload = state.auto;
    schedule();
    // A version found while this was off starts downloading now.
    if (state.auto && state.phase === 'available') void download();
    return snapshot();
  }
  return {
    state: snapshot, check, download, install, setAuto,
    start: schedule,
    stop() { timers.clearTimeout(firstTimer); timers.clearInterval(everyTimer); firstTimer = everyTimer = null; },
    get ready() { return state.phase === 'ready'; },
  };
}
