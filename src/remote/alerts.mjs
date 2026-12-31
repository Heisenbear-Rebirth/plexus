import { randomUUID } from 'node:crypto';
import { visibleSessions, islandAlerts, messageAlert, keepOrder, detailOf, alertDetail } from '../../public/island-state.mjs';
import { ringLevel } from '../../public/context-ring.mjs';

// The moments the Dynamic Island opens up for, as notifications for phones: a
// turn that finished, a session that needs the user, a maintenance that
// started, a message between sessions. Phones also get what the island shows
// all along: which sessions work or wait, and how full their context is. The
// rules are the island's own, so the two always agree; the island itself does
// not have to be on.
const GATHER_MS = 300, LEAST_MS = 600, KEEP_MS = 12 * 3600e3, KEEP = 64;
// A few more percent of context are not worth waking a phone for every time.
const PERCENT_STEP = 5, PERCENT_MS = 5 * 60e3;

export class Alerts {
  // `samples()` gives what the island page reads; `wanted()` whether any phone asks for alerts;
  // `thresholds(session)` where the rings change colour.
  constructor({ samples, wanted, thresholds = () => ({}), backgroundWorking = async () => true, onAlert, onClosed, onIsland = () => {}, now = Date.now }) {
    Object.assign(this, { samples, wanted, thresholds, backgroundWorking, onAlert, onClosed, onIsland, now });
    this.run = randomUUID().slice(0, 8); this.count = 0; this.recent = []; this.states = null; this.seen = new Set(); this.last = 0; this.timer = null;
    this.order = new Map(); this.island = []; this.islandAt = 0;
  }
  changed() {
    if (!this.wanted()) { this.states = null; return; } // Starts afresh when a phone wants alerts again.
    this.timer ??= setTimeout(() => { this.timer = null; void this.check().catch(() => {}); }, Math.max(GATHER_MS, LEAST_MS - (this.now() - this.last)));
    this.timer.unref?.();
  }
  async check() {
    const counted = await this.backgroundWorking();
    this.last = this.now();
    const next = visibleSessions(this.samples(), this.last, 8, counted);
    for (const { kind, entry } of islandAlerts(this.states, next)) this.raise(kind, entry.sample.session, { ...this.reading(entry), text: alertDetail(kind, entry) });
    this.states = new Map(next.map(e => [e.address, e.state]));
    // Answered or given up: the notification has nothing left to say.
    for (const alert of this.recent) if (alert.kind === 'attention' && !alert.over && this.states.get(alert.address) !== 'attention') { alert.over = true; this.onClosed(alert); }
    this.show(next);
  }
  reading(entry) { return entry.percent === null ? { percent: null, level: 'unknown' } : { percent: Math.round(entry.percent), level: ringLevel(entry.percent, this.thresholds(entry.sample.session)) }; }
  // The same rows in the same order as on the island. What changes by itself, the percentage
  // and how long ago it was, is left to the phone.
  show(next) {
    const rows = keepOrder(next, this.order, this.last)
      .map(e => ({ address: e.address, name: e.name, client: e.client, state: e.state, ...this.reading(e),
        ...(e.state === 'idle' ? { at: e.sample.session?.updatedAt || e.sample.observedAt } : e.state === 'running' ? {} : { detail: detailOf(e) }) }));
    const same = rows.length === this.island.length && rows.every((r, i) => { const o = this.island[i]; return r.address === o.address && r.name === o.name && r.state === o.state && r.level === o.level && r.detail === o.detail && Math.abs((r.percent ?? -99) - (o.percent ?? -99)) < PERCENT_STEP; });
    if (same && (this.last - this.islandAt < PERCENT_MS || JSON.stringify(rows) === JSON.stringify(this.island))) return;
    this.island = rows; this.islandAt = this.last; this.onIsland(rows);
  }
  message(event) {
    if (!this.wanted()) return;
    const found = messageAlert(event, this.seen, this.now());
    const { percent = null, level = 'unknown' } = this.island.find(row => row.address === found?.from.address) ?? {};
    if (found) this.raise('message', found.from, { percent, level, text: alertDetail('message', null, found.to), to: { name: found.to.name, client: found.to.client, address: found.to.address } });
  }
  raise(kind, session, extra = {}) {
    const alert = { n: ++this.count, at: new Date(this.now()).toISOString(), kind, address: session.address, name: session.name || '会话', client: session.client, ...extra };
    this.recent.push(alert); if (this.recent.length > KEEP) this.recent.shift();
    this.onAlert(alert);
  }
  // Where a phone is up to, and what it missed: the newest of each session.
  since(mark) {
    const [run, n] = String(mark ?? '').split(':'), newest = new Map();
    if (run === this.run) for (const alert of this.recent) if (alert.n > Number(n) && !alert.over && this.now() - Date.parse(alert.at) < KEEP_MS) { newest.delete(alert.address); newest.set(alert.address, alert); }
    return { mark: this.mark(), missed: [...newest.values()], island: this.island };
  }
  mark(n = this.count) { return `${this.run}:${n}`; }
  close() { clearTimeout(this.timer); this.timer = null; }
}
