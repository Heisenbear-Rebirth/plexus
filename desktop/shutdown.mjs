// Turning the computer off, as far as the desktop app does it: it waits at the
// service for something to do, shows the countdown, closes the connected apps
// through scripts/close-apps.ps1, and hands over to scripts/finish-shutdown.mjs
// once Plexus itself quits. The service (src/shutdown.mjs) decides when.
export const APPS = ['Code', 'Code - Insiders', 'ChatGPT', 'Antigravity', 'Cursor'];

// call(input): the service's answer, or null while it is out of reach.
// popup: { show, hide }; closeApps(onLine): { done, stop }, where done resolves
// to whether the script came to its end; leave(): quits Plexus and turns off.
export function createShutdown({ call, popup, closeApps, leave, onState = () => {}, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let revision = null, running = true, closing = null, leaving = false, shown = false;

  async function closeAll() {
    const mine = closing = { stop: () => {} }, states = new Map(), current = () => closing === mine;
    const run = closeApps(line => {
      if (!current() || !APPS.includes(line?.app)) return;
      states.set(line.app, line.state); void call({ apps: [...states].map(([app, state]) => ({ app, state })) });
    });
    mine.stop = run.stop;
    const ended = await run.done;
    if (!current()) return;
    const open = [...states].filter(([, state]) => !['closed', 'background'].includes(state)).map(([app]) => app);
    if (!ended || open.length) { closing = null; await call({ blocked: open }); return; }
    const answer = await call({ closed: true });
    if (!current()) return;
    if (!answer?.go) { closing = null; return; }
    leaving = true;
    try { await leave(); } catch { leaving = false; closing = null; await call({ blocked: [] }); void loop(); }
  }
  async function follow(state) {
    revision = state.revision; onState(state);
    if (leaving) return;
    // 'leaving' is our own doing; it may be heard of here before closeAll has its answer.
    if (closing && !['closing', 'leaving'].includes(state.phase)) { closing.stop(); closing = null; }
    if (state.phase === 'opening') { await popup.show(); shown = true; await call({ shown: true }); }
    else if (state.phase === 'closing' && !closing) void closeAll();
    else if (state.phase === 'off' && shown && !state.result) { shown = false; popup.hide(); }
  }
  async function loop() {
    for (let pause = 3000; running && !leaving;) {
      const state = await call({ revision });
      if (!running) return;
      if (state) { pause = 3000; await follow(state).catch(() => {}); } else { revision = null; await sleep(pause); pause = Math.min(60_000, pause * 2); } // Stopped, or older than this.
    }
  }
  return { start() { void loop(); }, stop() { running = false; closing?.stop(); }, dismissed() { shown = false; } };
}
