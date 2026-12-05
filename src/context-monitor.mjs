import { publicSession } from './address.mjs';
import { createRuntime } from './runtime/factory.mjs';
import { IncrementalContextReader } from './context-usage.mjs';
import { evaluatePolicy } from './context-policy.mjs';
import { sessionKey } from './management-store.mjs';
import { readAccessPolicy } from './access-policy.mjs';

// How soon a session is read again. Connected ones closely; closed ones that
// are open somewhere or were active in the last half hour every 10 s; the rest
// (most of them: old sessions nobody has touched) once a minute, since nothing
// about them changes until discovery reports them active, which is read at once.
export const RECENT_MS = 30 * 60000;
export function sampleInterval(sample, session, now = Date.now()) {
  if (sample.runtime?.connected) return 1800;
  const age = now - Date.parse(session.updatedAt);
  return session.live || !(age >= RECENT_MS) ? 10000 : 60000;
}

export class ContextMonitor {
  constructor({ store, service, runtimeFactory, onUpdate = () => {}, onSessions = () => {} }) {
    this.store = store; this.service = service; this.onUpdate = onUpdate; this.onSessions = onSessions; this.clients = new Map(); this.readers = new Map();
    this.injectedRuntime = Boolean(runtimeFactory);
    this.runtimeFactory = runtimeFactory || service.runtimeFactory || (session => createRuntime(session, { opencode: service.adapters?.opencode, grok: service.grok, antigravity: service.antigravity }));
    this.inFlight = new Map(); this.discovered = []; this.discoveryAt = 0; this.discoverySignature = ''; this.closed = false;
    this.nextSampleAt = new Map(); this.nativeQueryAt = new Map(); this.missing = new Map(); this.sampledMark = new Map();
  }
  runtime(session) { const key = sessionKey(session); if (!this.clients.has(key)) this.clients.set(key, this.runtimeFactory(session)); return this.clients.get(key); }
  async observeAll() {
    if (this.closed) return new Map();
    const directories = this.store.directories(), signature = JSON.stringify(directories);
    if (signature !== this.discoverySignature || Date.now() - this.discoveryAt >= 15000) {
      const result = await this.service.sessions({ directories });
      this.discovered = result.sessions;
      const listed = JSON.stringify(result.sessions.map(s => [s.address, s.name, s.cwd, s.status, s.live]));
      if (this.listed !== undefined && listed !== this.listed) this.onSessions();
      this.listed = listed;
      this.discoverySignature = signature; this.discoveryAt = Date.now();
      const retained = new Set([...this.discovered, ...this.store.policies().filter(p => p.enabled).map(p => p.session),
        ...this.store.activeCycles().map(c => c.session)].map(sessionKey));
      for (const [key, client] of this.clients) if (!retained.has(key)) {
        client.close(); this.clients.delete(key); this.readers.delete(key); this.nextSampleAt.delete(key); this.nativeQueryAt.delete(key); this.sampledMark.delete(key);
      }
    }
    const result = new Map();
    // Pausing maintenance must not freeze its connection/settings display.
    // Retain paused sessions even when native discovery temporarily omits them.
    // A session kept only by its paused cycle was not found running just now:
    // the record saved with the cycle may say live, and that is long past.
    const paused = new Map(this.store.activeCycles().filter(c => ['needs_attention', 'user_intervened'].includes(c.state))
      .map(c => { const { nativeActivity, entrypoint, ...session } = c.session; return [sessionKey(session), { ...session, live: false, status: 'offline' }]; }));
    const sessions = [...new Map([...paused, ...this.discovered.map(s => [sessionKey(s), s])]).values()]; let index = 0;
    // Keep large directory sets from starting unbounded native operations.
    const worker = async () => {
      while (!this.closed && index < sessions.length) {
        const session = sessions[index++], key = sessionKey(session);
        const cycle = this.store.activeCycle(session);
        if (cycle && !['needs_attention', 'user_intervened'].includes(cycle.state)) continue;
        // Discovery (every 15 s) says when a session opened, wrote or changed
        // state; any such change is read at once, whatever the schedule.
        const mark = JSON.stringify([session.status, session.live, session.updatedAt, session.nativeActivity]);
        if (Date.now() < (this.nextSampleAt.get(key) || 0) && this.sampledMark.get(key) === mark) { const cached = this.store.getSnapshot(session); if (cached) result.set(key, cached); continue; }
        const sample = await this.sample(session); result.set(key, sample); this.sampledMark.set(key, mark);
        this.nextSampleAt.set(key, Date.now() + sampleInterval(sample, session));
      }
    };
    await Promise.allSettled(Array.from({ length: Math.min(4, sessions.length) }, worker)); return result;
  }
  sample(session, { native = false } = {}) {
    const key = sessionKey(session); if (this.inFlight.has(key)) return this.inFlight.get(key);
    // An enabled policy can outlive its session. Searching every client record
    // for it on each 2 s tick cost most of the idle file I/O; retry once a minute.
    const missing = this.missing.get(key);
    if (!native && missing && Date.now() < missing.until) return Promise.reject(missing.error);
    const work = this.readSample(session, native).finally(() => this.inFlight.delete(key)); this.inFlight.set(key, work); return work;
  }
  async readSample(session, native) {
    const access = await readAccessPolicy();
    const key = sessionKey(session);
    const metadata = session.cwd ? session : await this.service.adapters?.[session.client]?.find(session.id);
    if (metadata?.cwd) { access.assert(metadata.cwd); this.missing.delete(key); }
    else if (!this.injectedRuntime) {
      const error = new Error('无法在获准目录内确认该会话，停止原生观察。');
      this.missing.set(key, { error, until: Date.now() + 60000 }); throw error;
    }
    const adapter = this.runtime(session);
    let runtime, usage, error;
    try {
      runtime = await adapter.status();
      if (session.client === 'claude') {
        usage = runtime.usage;
        if (runtime.activity === 'idle' && (native || !usage || !(usage.contextWindowTokens > 0) || usage.historyChangedAfterMeasurement)
          && (native || Date.now() - (this.nativeQueryAt.get(key) || 0) >= 15000)) {
          this.nativeQueryAt.set(key, Date.now());
          try { usage = (await adapter.context()).usage; runtime = await adapter.status(); usage = runtime.usage || usage; }
          catch (e) { error = e.message; }
        }
      } else if (['opencode', 'grok', 'antigravity'].includes(session.client)) {
        usage = runtime.usage;
      } else if (session.client === 'codex') {
        if (!this.readers.has(key)) this.readers.set(key, new IncrementalContextReader(session.client, session.id));
        try { usage = await this.readers.get(key).read(); } catch (e) { error = e.message; }
      }
    } catch (e) { error = e.message; runtime = { connected: false, activity: 'offline', observedAt: new Date().toISOString(), capabilities: {} }; this.clients.delete(key); adapter.close(); }
    if (session.client === 'claude' && runtime.connected) {
      try { for (const id of this.store.observePeerDeliveries?.(session, runtime) || []) this.service.onMessage?.(id); }
      catch { /* Ledger sync retries on the next sample; observation must not stop. */ }
    }
    if (!usage && ['codex', 'claude'].includes(session.client)) {
      try {
        if (!this.readers.has(key)) this.readers.set(key, new IncrementalContextReader(session.client, session.id));
        usage = await this.readers.get(key).read();
      } catch { /* No native process or saved record is represented as unknown, never zero. */ }
    }
    const policy = this.store.getPolicy(session);
    const cycle = this.store.activeCycle(session), lastCycle = this.store.lastCycle(session);
    const decision = evaluatePolicy({ policy, runtime, usage, cycle, lastCycle });
    // With no reading now (the session closed, its app is not running), the
    // last one is kept apart, with its own time, so pages can still show how
    // full the context was; decisions only ever use a current reading.
    const previous = usage ? null : this.store.getSnapshot(session), lastUsage = previous?.usage || previous?.lastUsage || null;
    const sample = { session: { ...publicSession(session), hostId: session.hostId || 'local' }, runtime, usage: usage || null, ...(lastUsage ? { lastUsage } : {}), decision,
      quotaRecovery: this.store.getSetting('quota-recovery:' + key), error: error || null, observedAt: new Date().toISOString() };
    // Pages are told about real changes only.
    if (this.store.saveSnapshot(session, sample) !== false) this.onUpdate(session);
    return sample;
  }
  close() { this.closed = true; for (const adapter of this.clients.values()) adapter.close(); this.clients.clear(); }
}
