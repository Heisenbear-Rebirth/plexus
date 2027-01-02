import { uptime } from 'node:os';
import { islandState } from '../public/island-state.mjs';
import { shutdownView } from '../public/shutdown-view.mjs';

// Turning the computer off, on request or once every session has finished its
// work. The service decides when; the Plexus desktop app shows the countdown,
// closes all programs the normal way and turns the computer off. Nothing
// happens without that countdown on the screen, and it can always be stopped.
const KEY = 'shutdown', ASK_MS = 60_000, QUIET_MS = 120_000, LOOK_MS = 5000, OPEN_MS = 25_000, DESKTOP_MS = 45_000, LEAVE_MS = 75_000, STALE_MS = 10 * 60_000;
const WHY = { attention: '等你处理', maintaining: '正在整理上下文', running: '工作中', quota: '等待额度恢复', unknown: '状态未知' };
export const APPS = { Code: 'VS Code', 'Code - Insiders': 'VS Code Insiders', ChatGPT: 'ChatGPT', Antigravity: 'Antigravity', Cursor: 'Grok Build' };

// The sessions whose work is not finished. One that waits for an answer or for
// its quota is not; one that nobody has heard of for ten minutes does not count.
export function unfinished(samples, pending = [], now = Date.now()) {
  const waits = new Set(pending.filter(r => r.status === 'pending' && r.connected).map(r => `${r.session.client}:${r.session.id}`)), found = [];
  for (const sample of samples) {
    const session = sample.session; if (!session) continue;
    // Maintenance the user has interrupted says nothing about the work itself.
    let state = waits.has(`${session.client}:${session.id}`) ? 'attention' : islandState(sample.cycle?.state === 'user_intervened' ? { ...sample, cycle: null } : sample, now, true);
    const age = now - Date.parse(sample.observedAt); if (!state && sample.runtime?.connected && age > 120_000 && age < STALE_MS) state = 'unknown';
    if (WHY[state]) found.push({ name: session.name || '未命名会话', state, why: WHY[state] });
  }
  return found;
}

export class Shutdown {
  constructor({ store, samples = () => [], pending = () => [], first = () => [], onChange = () => {}, now = Date.now, bootedAt = Date.now() - uptime() * 1000, askMs = ASK_MS, quietMs = QUIET_MS }) {
    Object.assign(this, { store, samples, pending, first, onChange, now, bootedAt, askMs, quietMs });
    this.phase = 'off'; this.source = null; this.deadline = null; this.apps = []; this.result = null; this.quietSince = null; this.busy = []; this.revision = 1; this.desktopAt = -Infinity; this.waiting = new Set();
    // The switch belongs to this run of Windows: after a restart it is off.
    const saved = store.getSetting(KEY); this.afterWork = saved?.afterWork === true && Math.abs(saved.bootedAt - bootedAt) < 120_000;
    if (saved?.afterWork && !this.afterWork) this.save();
  }
  save() { this.store.setSetting(KEY, { afterWork: this.afterWork, bootedAt: this.bootedAt }); }
  start() { this.timer ??= setInterval(() => this.look(), LOOK_MS); this.timer.unref?.(); this.look(); }
  close() { clearInterval(this.timer); this.timer = null; for (const wake of [...this.waiting]) wake(); }
  // The desktop app asks all the time; without it nobody could show the countdown.
  get available() { return this.waiting.size > 0 || this.now() - this.desktopAt < DESKTOP_MS; }
  status() {
    const left = at => at === null ? null : Math.max(0, at - this.now());
    const status = { available: this.available, phase: this.phase, source: this.source, afterWork: this.afterWork, left: this.phase === 'asking' ? left(this.deadline) : null, total: this.askMs,
      busy: this.busy, quietLeft: this.afterWork && this.phase === 'off' && this.quietSince !== null ? left(this.quietSince + this.quietMs) : null, apps: this.apps, result: this.result };
    return { ...status, view: shutdownView(status) };
  }
  changed() { this.revision++; for (const wake of [...this.waiting]) wake(); this.onChange(); }

  // Looks after the switch and the countdown. Costs nothing while both are off.
  look() {
    const now = this.now();
    if (this.phase === 'opening' && now > this.deadline) return this.stop('电脑上没能显示关机提示，所以没有关机。');
    if (this.phase === 'leaving' && now > this.deadline) return this.stop('Plexus 没能退出，所以没有关机。');
    if (['closing', 'leaving'].includes(this.phase) && !this.available) return this.stop('Plexus 桌面应用没有回应，所以没有关机。');
    if (this.afterWork) {
      const before = JSON.stringify([this.busy, this.quietSince === null]); this.busy = unfinished(this.samples(), this.pending(), now);
      if (this.busy.length) this.quietSince = null; else this.quietSince ??= now;
      if (this.busy.length && this.source === 'work' && ['opening', 'asking'].includes(this.phase)) { Object.assign(this, { phase: 'off', source: null, deadline: null }); return this.changed(); } // Work has begun again.
      if (this.phase === 'off' && this.quietSince !== null && now - this.quietSince >= this.quietMs && this.available) return this.ask('work');
      if (before !== JSON.stringify([this.busy, this.quietSince === null])) this.changed();
    }
    if (this.phase === 'asking' && now >= this.deadline) this.proceed();
  }
  proceed() { Object.assign(this, { phase: 'closing', deadline: null, apps: [] }); this.changed(); }
  ask(source) { Object.assign(this, { phase: 'opening', source, deadline: this.now() + OPEN_MS, apps: [], result: null }); this.changed(); }
  // Ends it without turning the computer off; the switch is for one time only.
  stop(text = null) {
    const was = this.afterWork; Object.assign(this, { phase: 'off', source: null, deadline: null, afterWork: false, quietSince: null, busy: [], result: text ? { at: new Date(this.now()).toISOString(), text } : null });
    if (was) this.save(); this.changed();
  }

  // What the page, the tray and a phone can ask for; `from` says which.
  perform({ action, enabled }, from = 'computer') {
    if (action === 'cancel') { if (this.phase === 'leaving') throw new Error('Plexus 已经退出，来不及取消了。'); if (this.phase !== 'off' || this.afterWork) this.stop(); }
    else if (action === 'dismiss') { this.result = null; this.changed(); }
    else if (action === 'go-now') { if (this.phase !== 'asking') throw new Error('现在没有关机倒计时。'); this.proceed(); }
    else if (action === 'after-work' && typeof enabled === 'boolean') {
      if (enabled) this.need(); if (this.afterWork === enabled) return this.status();
      if (!enabled && this.source === 'work' && ['opening', 'asking'].includes(this.phase)) this.stop(); // Switched off during its countdown.
      else { Object.assign(this, { afterWork: enabled, quietSince: null, busy: [], result: null }); this.save(); this.changed(); this.look(); }
    } else if (action === 'now') { this.need(); if (this.phase !== 'off') throw new Error('已经在准备关机了。'); this.ask(from); }
    else throw new Error('不支持的关机操作。');
    return this.status();
  }
  need() { if (!this.available) throw new Error('电脑上的 Plexus 桌面应用没有运行，无法显示关机提示，所以不能关机。'); }

  // The desktop app. It reports what it has done, or asks for the first state
  // that is newer than the `revision` it knows.
  async desktop({ revision = null, shown, apps, blocked, closed } = {}, waitMs = 25_000) {
    this.desktopAt = this.now();
    if (shown === true && this.phase === 'opening') { this.phase = 'asking'; this.deadline = this.now() + this.askMs; this.changed(); }
    if (Array.isArray(apps) && this.phase === 'closing') { this.names = new Map(apps.filter(a => typeof a?.app === 'string').slice(0, 100).map(a => [a.app, APPS[a.app] ?? (String(a.name || a.app).slice(0, 60))])); this.apps = apps.filter(a => this.names.has(a?.app)).map(a => ({ name: this.names.get(a.app), state: String(a.state).slice(0, 20) })); this.changed(); }
    if (Array.isArray(blocked) && ['closing', 'leaving'].includes(this.phase)) this.stop(blocked.length ? `${blocked.map(name => this.names?.get(name) ?? APPS[name] ?? '有应用').join('、')} 没有退出，可能在等你保存文件或确认，所以没有关机。` : '有应用没能正常退出，所以没有关机。');
    if (closed === true) {
      if (this.phase !== 'closing') return { ...this.status(), revision: this.revision, go: false };
      // The switch goes off before anything else can fail.
      this.phase = 'leaving'; this.deadline = this.now() + LEAVE_MS; this.afterWork = false; this.save(); this.changed(); return { ...this.status(), revision: this.revision, go: true };
    }
    if (revision === this.revision) await new Promise(resolve => { const done = () => { clearTimeout(timer); this.waiting.delete(done); resolve(); }, timer = setTimeout(done, waitMs); this.waiting.add(done); });
    this.desktopAt = this.now();
    return { ...this.status(), revision: this.revision, first: this.first() };
  }
}
