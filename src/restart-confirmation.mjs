import { randomUUID } from 'node:crypto';

const keyOf = s => `${s.hostId || 'local'}:${s.client}:${s.id || s.sessionId}`;
const headOf = r => r?.quota?.turnId || r?.activeTurnId || r?.latestTurn?.id || r?.lastObservedInputId || r?.lastCompletedTurnId;
const prefix = 'restart-confirmation:';
// Work nobody touched for this long, in a session that is not open, waits
// quietly: it is listed, but the page does not open the dialog for it on every
// start. It asks once the session is opened again.
export const DORMANT_MS = 7 * 86400000;
const resumableQuota = q => ['waiting', 'sending', 'attention'].includes(q?.state);

// Consent belongs to one service boot and the specific persisted work presented
// to the user. It never replaces native identity, receipts or delivery evidence.
export class RestartConfirmation {
  constructor(store) { this.store = store; this.bootId = randomUUID(); this.startedAt = new Date().toISOString(); this.seen = new Set(); }
  get(session) { return this.store.getSetting(prefix + (typeof session === 'string' ? session : keyOf(session))); }
  save(record) { this.store.setSetting(prefix + keyOf(record.session), record); return record; }
  start() {
    this.wasRestart = Boolean(this.store.getSetting('service-started')) || Boolean(this.store.sql('SELECT 1 FROM snapshots LIMIT 1').get());
    this.store.setSetting('service-started', { bootId: this.bootId, startedAt: this.startedAt });
    const sessions = new Map();
    for (const row of this.store.sql('SELECT data FROM snapshots').all()) {
      const sample = JSON.parse(row.data); if (sample.session) sessions.set(keyOf(sample.session), sample.session);
    }
    for (const p of this.store.policies()) sessions.set(keyOf(p.session), { ...sessions.get(keyOf(p.session)), ...p.session });
    for (const c of this.store.activeCycles()) sessions.set(keyOf(c.session), c.session);
    const queued = this.store.sql("SELECT target_key,data FROM outbox WHERE status<>'done'").all();
    for (const row of queued) { const s = JSON.parse(row.data).to; if (s) sessions.set(row.target_key, s); }
    for (const session of sessions.values()) {
      const snapshot = this.store.getSnapshot(session), runtime = snapshot?.runtime;
      this.save({ id: randomUUID(), bootId: this.bootId, session, revision: 1, status: 'watching', work: [],
        baselineHead: headOf(runtime) || null, baselineActive: ['running', 'waiting_permission', 'waiting_input'].includes(runtime?.activity),
        watching: true, createdAt: this.startedAt });
      const cycle = this.store.activeCycle(session);
      if (cycle) this.require(session, 'maintenance:' + cycle.id, '接续上下文维护');
      const quota = this.store.getSetting('quota-recovery:' + keyOf(session));
      if (resumableQuota(quota)) this.require(session, 'quota:' + (quota.eventId || quota.turnId), '额度恢复后接续原任务');
      else if (runtime?.quota && !this.ended(session, runtime.quota.turnId)) this.require(session, 'quota:' + runtime.quota.turnId, '核对额度中断并接续');
      // Ordinary queued messages need no consent: they are delivered once the
      // receiver is reachable, as they would have been without the restart.
      const record = this.get(session);
      if (record.status !== 'pending') continue;
      const times = [cycle?.createdAt, resumableQuota(quota) ? quota.createdAt : null, snapshot?.session?.updatedAt]
        .map(value => typeof value === 'number' ? value : Date.parse(value)).filter(Number.isFinite);
      const lastActiveAt = times.length ? Math.max(...times) : null;
      const dormant = lastActiveAt !== null && Date.parse(this.startedAt) - lastActiveAt > DORMANT_MS;
      this.save({ ...record, lastActiveAt: lastActiveAt === null ? null : new Date(lastActiveAt).toISOString(), ...(dormant ? { status: 'deferred', dormant: true } : {}) });
    }
  }
  require(session, workKey, label) {
    let record = this.get(session);
    if (!record || record.bootId !== this.bootId) record = { id: randomUUID(), bootId: this.bootId, session, revision: 0, work: [], watching: false, createdAt: this.startedAt };
    if (record.work.some(w => w.key === workKey)) return record;
    return this.save({ ...record, session: { ...record.session, ...session }, revision: record.revision + 1,
      status: 'pending', work: [...record.work, { key: workKey, label }] });
  }
  // The user ended the continuation of this very interruption; it must not
  // come back on the next start while the old turn is still the latest one.
  ended(session, turnId) {
    const quota = this.store.getSetting('quota-recovery:' + keyOf(session));
    return Boolean(quota?.endedByUser) && (quota.eventId || quota.turnId) === turnId;
  }
  resolveWork(session, workKey) {
    const record = this.get(session);
    if (!record || record.bootId !== this.bootId) return;
    const work = record.work.filter(w => w.key !== workKey);
    if (work.length === record.work.length) return;
    return this.save({ ...record, work, revision: record.revision + 1, status: work.length ? record.status : 'resolved' });
  }
  observe(session, runtime) {
    if (!this.wasRestart) return;
    const key = keyOf(session), first = !this.seen.has(key); this.seen.add(key);
    let record = this.get(session);
    if (!runtime?.connected || ['offline', 'unloaded', 'initializing', 'unknown'].includes(runtime.activity) || runtime.quotaRestart?.pending) {
      if (first && !record) this.save({ id: randomUUID(), bootId: this.bootId, session, revision: 1, work: [], status: 'watching', watching: true, createdAt: this.startedAt });
      return;
    }
    if (record?.dormant && record.bootId === this.bootId && record.work.length) // opened again: now the question is worth asking
      record = this.save({ ...record, dormant: false, status: record.status === 'deferred' ? 'pending' : record.status, revision: record.revision + 1 });
    if (record?.work.some(w => w.key.startsWith('quota:')) && !runtime.quota && headOf(runtime)) {
      const work = record.work.filter(w => !w.key.startsWith('quota:')
        || w.key === 'quota:' + headOf(runtime) && runtime.activity !== 'idle');
      if (work.length !== record.work.length) record = this.save({ ...record, work, revision: record.revision + 1,
        status: work.length ? record.status : 'resolved' });
    }
    const watching = record?.watching || first;
    if (runtime.quota && watching && !this.ended(session, runtime.quota.turnId)) {
      record = this.require(session, 'quota:' + runtime.quota.turnId, '额度恢复后接续原任务');
      this.save({ ...record, watching: false }); return;
    }
    if (record?.watching) {
      // Keep watching a pre-shutdown turn that is still running: it can fail
      // after the manager reconnects. A new input retires that old watch.
      const keep = record.baselineActive && headOf(runtime) === record.baselineHead && ['running', 'waiting_permission', 'waiting_input'].includes(runtime.activity);
      if (!keep) this.save({ ...record, watching: false });
    }
  }
  blocks(session) { const r = this.get(session); return r?.bootId === this.bootId && ['pending', 'deferred'].includes(r.status); }
  canDrain(key) {
    const r = this.get(key);
    if (!r || r.bootId !== this.bootId || !r.work.length) return true;
    return !this.blocks(key) && this.seen.has(key) && this.store.getSnapshot(r.session)?.runtime?.connected === true;
  }
  assertAllowed(session) { if (this.blocks(session)) throw Error('项目已重启，请先在“待确认接续”中确认此会话。'); }
  statuses() { return new Map(this.store.sql('SELECT key, data FROM settings WHERE key LIKE ?').all(prefix + '%').map(row => [row.key.slice(prefix.length), JSON.parse(row.data)?.status || null])); }
  list() {
    return this.store.sql('SELECT data FROM settings WHERE key LIKE ?').all(prefix + '%').map(row => JSON.parse(row.data))
      .filter(r => r.bootId === this.bootId && ['pending', 'deferred'].includes(r.status))
      .map(r => ({ id: r.id, bootId: r.bootId, revision: r.revision, status: r.status, session: r.session, work: r.work, lastActiveAt: r.lastActiveAt || null,
        connected: this.store.getSnapshot(r.session)?.runtime?.connected === true }));
  }
  decide({ bootId, items, action }) {
    return this.store.transaction(() => {
      this.store.assertManager();
      if (bootId !== this.bootId || !['approve', 'defer', 'end'].includes(action) || !Array.isArray(items) || !items.length
        || new Set(items.map(i => i.id)).size !== items.length) throw Error('接续确认已过期或格式不正确，请刷新后重试。');
      const pending = this.list(), records = items.map(item => {
        const found = pending.find(r => r.id === item.id && r.revision === item.revision);
        if (!found) throw Error('待接续事项已改变，请刷新后重新确认。');
        return this.get(found.session);
      });
      if (action === 'end') { for (const r of records) this.end(r); }
      else for (const r of records) this.save({ ...r, dormant: false, status: action === 'approve' ? 'approved' : 'deferred', revision: r.revision + 1,
        decidedAt: new Date().toISOString() });
      if (action === 'approve') for (const r of records) {
        const key = 'quota-recovery:' + keyOf(r.session), quota = this.store.getSetting(key);
        if (quota?.state === 'waiting') this.store.setSetting(key, { ...quota, nextCheckAt: null });
      }
      this.store.event('restart_confirmation', { bootId, action, ids: records.map(r => r.id) });
      return this.list();
    });
  }
  // Give the interrupted work up for good. Maintenance ends as if cancelled on
  // the session's card (waiting messages go out as usual) and the task stopped
  // by the quota is not continued. The native session itself is not touched.
  end(record) {
    for (const { key } of record.work) {
      if (key.startsWith('maintenance:')) {
        const id = key.slice('maintenance:'.length), cycle = this.store.cycle(id);
        if (cycle && !['completed', 'cancelled'].includes(cycle.state)) { this.store.releaseCycle(id, { cancel: true }); this.store.setSetting('cycle-tokens:' + id, null); }
      } else if (key.startsWith('quota:')) {
        const setting = 'quota-recovery:' + keyOf(record.session), turnId = key.slice('quota:'.length), old = this.store.getSetting(setting);
        const value = { ...((old?.eventId || old?.turnId) === turnId ? old : { eventId: turnId, turnId }), state: 'cancelled', endedByUser: true, reason: '你选择了不再接续，不会自动继续。' };
        this.store.setSetting(setting, value);
        const snapshot = this.store.getSnapshot(record.session);
        if (snapshot?.quotaRecovery) this.store.saveSnapshot(record.session, { ...snapshot, quotaRecovery: value });
      }
    }
    const current = this.get(record.session);
    this.save({ ...current, work: [], dormant: false, watching: false, status: 'resolved', revision: current.revision + 1, decidedAt: new Date().toISOString() });
  }
}
