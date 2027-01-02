import { managerProcessAlive } from './manager-process.mjs';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { POLICY_DEFAULTS, validatePolicy } from './context-policy.mjs';
import { matchesDirectories, containsDirectory } from './directory-service.mjs';
import { restartCandidate } from './maintenance-recovery.mjs';
import { RestartConfirmation } from './restart-confirmation.mjs';
import { accountQuotaBlocked } from './quota-state.mjs';
import { peerDeliveryEntries, peerDeliveryOutcome } from './peer-delivery.mjs';

const json = value => JSON.stringify(value);
const parse = row => row ? JSON.parse(row.data) : null;
const now = () => new Date().toISOString();
export const sessionKey = s => `${s.hostId || 'local'}:${s.client}:${s.id || s.sessionId}`;
// A message's ends as the page names sessions: client and ID, the ID in lower
// case except OpenCode's.
export const partyKey = s => `${s?.client}:${s?.client === 'opencode' ? s?.id : String(s?.id ?? '').toLowerCase()}`;
export const HELD_ON_CANCEL = '维护已取消，按你的选择保留，没有发送。可在通信记录里逐条发送或忽略；之后的新消息照常发送。';
const partiesOf = message => ({ createdAt: message.createdAt, from: partyKey(message.from), to: partyKey(message.to) });
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : json(value)).digest('hex');
// Sampling times change on every observation. A snapshot whose remaining
// content is unchanged is kept in memory only, not rewritten to disk.
const VOLATILE = new Set(['observedAt', 'queriedAt', 'nextCheckAt', 'verifiedAt']);
const stable = value => JSON.stringify(value, (key, item) => VOLATILE.has(key) ? undefined : item);

export class ManagementStore {
  constructor(directory) { this.directory = directory; this.file = join(directory, 'management.sqlite'); this.warnings = []; this.managerToken = null; }
  async init() {
    await mkdir(this.directory, { recursive: true });
    this.db = new DatabaseSync(this.file); this.statements = new Map(); this.settings = new Map();
    if (this.sql('PRAGMA user_version').get().user_version > 1) { this.close(); throw new Error('管理数据库版本高于当前程序，请使用匹配版本。'); }
    this.db.exec(`PRAGMA busy_timeout=2000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS manager (id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL, pid INTEGER NOT NULL, epoch INTEGER NOT NULL, started_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS directories (id TEXT PRIMARY KEY, normalized TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS policies (session_key TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS snapshots (session_key TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mailboxes (session_key TEXT PRIMARY KEY, next_sequence INTEGER NOT NULL DEFAULT 0, locked_cycle TEXT, blocked INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS cycles (id TEXT PRIMARY KEY, session_key TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS active_cycle_per_session ON cycles(session_key) WHERE state NOT IN ('completed','cancelled');
      CREATE TABLE IF NOT EXISTS checkpoints (cycle_id TEXT NOT NULL, stage TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(cycle_id,stage));
      CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, target_key TEXT NOT NULL, sequence INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, target_key TEXT NOT NULL, sequence INTEGER NOT NULL, priority INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS dispatch_order ON outbox(target_key,priority,sequence);
      CREATE INDEX IF NOT EXISTS messages_by_time ON messages(created_at);
      CREATE TABLE IF NOT EXISTS events (sequence INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS session_hooks (id TEXT PRIMARY KEY, session_key TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS cycles_by_session ON cycles(session_key);
      CREATE TABLE IF NOT EXISTS traffic (hour INTEGER NOT NULL, kind TEXT NOT NULL, received INTEGER NOT NULL, sent INTEGER NOT NULL, PRIMARY KEY(hour,kind)) WITHOUT ROWID;
      PRAGMA user_version=1;`);
    this.snapshots = new Map(this.sql('SELECT session_key, data FROM snapshots').all()
      .map(row => [row.session_key, { data: row.data, signature: stable(JSON.parse(row.data)) }]));
    this.messageRevision = 0; this.cycleRevision = 0; this.loadPolicies();
    return this;
  }
  // The maintenance tick reads policies, settings and cycles for every session
  // every 2 s. Only this store writes them, so reads are served from memory and
  // each statement is compiled once; on Windows every query also locks the files.
  sql(text) {
    let statement = this.statements.get(text);
    if (!statement) this.statements.set(text, statement = this.db.prepare(text));
    return statement;
  }
  loadPolicies() { this.policyTexts = new Map(this.sql('SELECT session_key, data FROM policies').all().map(row => [row.session_key, row.data])); }
  transaction(fn) {
    if (this.transactionDepth) return fn();
    this.db.exec('BEGIN IMMEDIATE'); this.transactionDepth = 1; this.snapshotWrites = new Set();
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (e) {
      this.db.exec('ROLLBACK'); this.messageRevision++; this.cycleRevision++; this.parties = null;
      // A rolled-back snapshot write must be written again on the next sample.
      for (const key of this.snapshotWrites) { const entry = this.snapshots.get(key); if (entry) entry.signature = null; }
      this.settings.clear(); this.loadPolicies();
      throw e;
    } finally { this.transactionDepth = 0; this.snapshotWrites = null; }
  }
  event(type, data) { this.sql('INSERT INTO events(type,at,data) VALUES(?,?,?)').run(type, now(), json(data)); }
  // The network traffic of remote control (src/remote/traffic.mjs).
  addTraffic(rows) { this.transaction(() => { for (const row of rows) this.sql('INSERT INTO traffic VALUES(?,?,?,?) ON CONFLICT(hour,kind) DO UPDATE SET received=received+excluded.received, sent=sent+excluded.sent').run(...row); }); }
  trafficBetween(from, to) { return this.sql('SELECT * FROM traffic WHERE hour>=? AND hour<?').all(from, to); }
  firstTraffic() { return this.sql('SELECT min(hour) AS hour FROM traffic').get().hour; }
  getSetting(key) {
    if (!this.settings.has(key)) this.settings.set(key, this.sql('SELECT data FROM settings WHERE key=?').get(key)?.data ?? null);
    const text = this.settings.get(key); return text == null ? null : JSON.parse(text);
  }
  setSetting(key, value) { const text = json(value); this.sql('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data').run(key, text); this.settings.set(key, text); }
  acquireManager() {
    return this.transaction(() => {
      const existing = this.sql('SELECT * FROM manager WHERE id=1').get();
      if (existing && managerProcessAlive(existing)) throw new Error('此项目已有管理服务实例；请使用现有服务。');
      this.managerToken = randomUUID();
      this.sql('INSERT INTO manager VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET token=excluded.token,pid=excluded.pid,epoch=excluded.epoch,started_at=excluded.started_at')
        .run(this.managerToken, process.pid, (existing?.epoch || 0) + 1, now());
      this.recoverInFlight();
      this.restartConfirmation = new RestartConfirmation(this); this.restartConfirmation.start();
      return this.managerToken;
    });
  }
  assertManager() {
    if (this.managerToken && this.sql('SELECT token FROM manager WHERE id=1').get()?.token !== this.managerToken) throw new Error('管理服务的所有权已改变。');
  }
  recoverInFlight() {
    for (const row of this.sql("SELECT * FROM outbox WHERE status='sending'").all()) {
      this.finishOutbox(row.id, { status: 'unknown', error: '上次服务退出前未确认发送结果，请核对原会话。' });
    }
    for (const cycle of this.activeCycles()) {
      if (cycle.state === 'user_intervened' || cycle.recoveryBlocked || cycle.state === 'waiting_client') continue;
      // A reload does not turn an already confirmed failure into a crashed
      // in-flight operation. Keep its cause, lock and receipts unchanged.
      if (cycle.state === 'needs_attention' && !restartCandidate(cycle)) continue;
      this.updateCycle(cycle.id, 'needs_attention', { previousState: ['needs_attention', 'user_intervened', 'waiting_client'].includes(cycle.state) ? cycle.previousState : cycle.state,
        serviceRestartPending: true, reason: '服务重启，需核对上一次外部操作及原生轮次后继续。' });
    }
  }
  close() {
    if (!this.db) return;
    if (this.managerToken) this.sql('DELETE FROM manager WHERE id=1 AND token=?').run(this.managerToken);
    this.statements.clear(); this.db.close(); this.db = null;
  }
  get messages() { return new Map(this.sql('SELECT id,data FROM messages').all().map(row => [row.id, parse(row)])); }
  getMessage(id) { return parse(this.sql('SELECT data FROM messages WHERE id=?').get(id)); }
  // Messages delivered to a pull-only receiver, oldest first.
  inbox(key) { return this.sql("SELECT data FROM messages WHERE target_key=? AND status='submitted' ORDER BY sequence, created_at").all(key).map(parse); }
  create(message) {
    this.sql('INSERT INTO messages VALUES(?,?,?,?,?,?)').run(message.id, sessionKey(message.to), message.sequence || 0, message.status, message.createdAt, json(message));
    this.messageRevision++; this.parties?.set(message.id, partiesOf(message));
  }
  update(id, patch) {
    const message = this.getMessage(id); if (!message) throw new Error('消息不存在。');
    Object.assign(message, patch);
    this.sql('UPDATE messages SET status=?,data=? WHERE id=?').run(message.status, json(message), id);
    this.messageRevision++; this.parties?.set(id, partiesOf(message));
    return message;
  }
  // When every message was sent and between whom, kept in memory so a list of
  // some sessions' messages reads only those messages' text. Built from the
  // database on first use (without reading the text); create() and update()
  // keep it current, and a rolled-back transaction makes it rebuild.
  messageParties() {
    if (!this.parties) {
      this.parties = new Map();
      for (const row of this.sql("SELECT id, created_at, json_extract(data,'$.from.client') AS fc, json_extract(data,'$.from.id') AS fi, json_extract(data,'$.to.client') AS tc, json_extract(data,'$.to.id') AS ti FROM messages").all())
        this.parties.set(row.id, { createdAt: row.created_at, from: partyKey({ client: row.fc, id: row.fi }), to: partyKey({ client: row.tc, id: row.ti }) });
    }
    return this.parties;
  }
  list({ directories = [], directory = '', recursive = false, q = '', client = 'all' } = {}) {
    return this.page({ directories, directory, recursive, q, client, limit: Infinity }).messages;
  }
  // Newest first, stopping once `limit` matches are found (`more` tells
  // whether older ones exist). With `parties` (session keys, see partyKey)
  // only the messages to or from those sessions are read, found through
  // messageParties(); otherwise rows are read one at a time along the time
  // index. Either way the other filters apply to the full record. `status`
  // is one of them, 'all', or a list of those that count.
  page({ directories = [], directory = '', recursive = false, q = '', client = 'all', status = 'all', parties = null, limit = 200 } = {}) {
    const scopes = directories.length ? directories : directory ? [{ path: directory, recursive }] : [];
    const query = String(q).toLocaleLowerCase(), statuses = Array.isArray(status) ? new Set(status) : null;
    let rows;
    if (parties) {
      const one = this.sql('SELECT data FROM messages WHERE id=?');
      const ids = [...this.messageParties()].filter(([, p]) => parties.has(p.from) || parties.has(p.to))
        .sort((a, b) => (a[1].createdAt < b[1].createdAt ? 1 : a[1].createdAt > b[1].createdAt ? -1 : 0)).map(([id]) => id);
      rows = (function* () { for (const id of ids) { const row = one.get(id); if (row) yield row; } })();
    } else {
      const statement = this.sql(`SELECT data FROM messages ${statuses ? 'WHERE status IN (SELECT value FROM json_each(?)) ' : ''}ORDER BY created_at DESC`), only = statuses ? [json([...statuses])] : [];
      rows = typeof statement.iterate === 'function' ? statement.iterate(...only) : statement.all(...only);
    }
    const messages = []; let more = false;
    for (const row of rows) {
      const message = parse(row);
      if (!message || !matchesDirectories(message, scopes) || (parties && !parties.has(partyKey(message.from)) && !parties.has(partyKey(message.to)))
        || (client !== 'all' && message.from.client !== client && message.to.client !== client) || (statuses ? !statuses.has(message.status) : status !== 'all' && message.status !== status)
        || (query && ![message.text, message.from.displayAddress, message.to.displayAddress, message.id, message.error].some(v => String(v || '').toLocaleLowerCase().includes(query)))) continue;
      if (messages.length >= limit) { more = true; break; } // leaving the loop releases the statement
      messages.push(message);
    }
    return { messages, more };
  }
  directories() { return this.sql('SELECT data FROM directories ORDER BY rowid').all().map(parse); }
  saveDirectory(directory) {
    const old = parse(this.sql('SELECT data FROM directories WHERE normalized=?').get(directory.normalized));
    const record = { id: old?.id || directory.id || randomUUID(), label: directory.label || directory.path, recursive: false, enabled: true, ...old, ...directory };
    this.sql('INSERT INTO directories VALUES(?,?,?) ON CONFLICT(normalized) DO UPDATE SET data=excluded.data').run(record.id, record.normalized, json(record));
    return record;
  }
  removeDirectory(id) {
    const directory = this.directories().find(d => d.id === id); if (!directory) return;
    const active = this.activeCycles().filter(c => containsDirectory(c.session.cwd, directory.path, directory.recursive));
    if (active.length) throw new Error('该目录有正在维护的会话，请先完成或取消维护。');
    this.sql('DELETE FROM directories WHERE id=?').run(id);
  }
  getPolicy(session) { const text = this.policyTexts.get(sessionKey(session)); return text ? JSON.parse(text) : null; }
  savePolicy(session, patch = {}) {
    const old = this.getPolicy(session);
    const policy = validatePolicy({ enabled: false, ...POLICY_DEFAULTS[session.client], session: { client: session.client, id: session.id, hostId: session.hostId || 'local' },
      mode: 'observe', usageBasis: 'full-context-window', ...old, ...patch, revision: (old?.revision || 0) + 1 });
    if (!['observe', 'automatic'].includes(policy.mode)) throw new Error('未知的管理模式。');
    const key = sessionKey(session), text = json(policy);
    this.sql('INSERT INTO policies VALUES(?,?) ON CONFLICT(session_key) DO UPDATE SET data=excluded.data').run(key, text); this.policyTexts.set(key, text);
    this.event('policy_saved', policy); return policy;
  }
  policies() { return [...this.policyTexts.values()].map(text => JSON.parse(text)); }
  // Returns whether anything other than sampling times changed. Only such a
  // change is written; the latest sample is always served from memory.
  saveSnapshot(session, data) {
    this.restartConfirmation?.observe(data.session || session, data.runtime);
    const key = sessionKey(session), text = json(data), signature = stable(data), changed = this.snapshots.get(key)?.signature !== signature;
    if (changed) { this.sql('INSERT INTO snapshots VALUES(?,?) ON CONFLICT(session_key) DO UPDATE SET data=excluded.data').run(key, text); this.snapshotWrites?.add(key); }
    this.snapshots.set(key, { data: text, signature });
    return changed;
  }
  snapshotList() { return [...this.snapshots.values()].map(entry => JSON.parse(entry.data)); }
  // One external interface per session. The key is "hk_<id>.<secret>"; the id
  // is safe to log, the secret is compared in constant time.
  sessionHook(session) { return parse(this.sql('SELECT data FROM session_hooks WHERE session_key=?').get(sessionKey(session))); }
  saveSessionHook(session, { rotate = false, enabled, createdBy = 'ui' } = {}) {
    return this.transaction(() => {
      const key = sessionKey(session), old = this.sessionHook(session), at = now();
      const hook = old ? { ...old } : { id: randomBytes(8).toString('hex'), session, enabled: true, createdAt: at, createdBy, uses: 0, lastUsedAt: null };
      if (!old || rotate) { hook.secret = randomBytes(24).toString('hex'); if (old) hook.rotatedAt = at; }
      if (typeof enabled === 'boolean') hook.enabled = enabled;
      hook.session = { client: session.client, id: session.id, name: session.name || hook.session?.name || null, cwd: session.cwd || hook.session?.cwd || null };
      this.sql('INSERT INTO session_hooks VALUES(?,?,?) ON CONFLICT(session_key) DO UPDATE SET data=excluded.data').run(hook.id, key, json(hook));
      if (!old || rotate || hook.enabled !== old.enabled) this.event('session_hook_saved', { id: hook.id, targetKey: key, enabled: hook.enabled, rotated: Boolean(old && rotate), createdBy });
      return hook;
    });
  }
  verifySessionHook(value) {
    const match = /^hk_([0-9a-f]{16})\.([0-9a-f]{48})$/.exec(typeof value === 'string' ? value.trim() : '');
    const hook = match && parse(this.sql('SELECT data FROM session_hooks WHERE id=?').get(match[1]));
    if (!hook?.secret || !timingSafeEqual(Buffer.from(hook.secret), Buffer.from(match[2]))) return null;
    return hook;
  }
  touchSessionHook(hook) {
    const current = parse(this.sql('SELECT data FROM session_hooks WHERE id=?').get(hook.id)); if (!current) return;
    this.sql('UPDATE session_hooks SET data=? WHERE id=?').run(json({ ...current, uses: (current.uses || 0) + 1, lastUsedAt: now() }), hook.id);
  }
  getSnapshot(session) { return parse(this.snapshots.get(typeof session === 'string' ? session : sessionKey(session))); }
  mailbox(key) { this.sql('INSERT OR IGNORE INTO mailboxes(session_key) VALUES(?)').run(key); return this.sql('SELECT * FROM mailboxes WHERE session_key=?').get(key); }
  // Every cycle write bumps cycleRevision; until then these are served from memory.
  activeCycleTexts() {
    if (this.activeCycleCache?.revision !== this.cycleRevision) this.activeCycleCache = { revision: this.cycleRevision,
      texts: new Map(this.sql("SELECT session_key, data FROM cycles WHERE state NOT IN ('completed','cancelled')").all().map(row => [row.session_key, row.data])) };
    return this.activeCycleCache.texts;
  }
  activeCycle(session) { const text = this.activeCycleTexts().get(sessionKey(session)); return text ? JSON.parse(text) : null; }
  activeCycles() { return [...this.activeCycleTexts().values()].map(text => JSON.parse(text)); }
  cycle(id) { return parse(this.sql('SELECT data FROM cycles WHERE id=?').get(id)); }
  lastCycle(session) { const text = this.lastCycleTexts().get(sessionKey(session)); return text ? JSON.parse(text) : null; }
  createCycle(data) {
    return this.transaction(() => {
      this.assertManager(); const key = sessionKey(data.session); const box = this.mailbox(key);
      if (box.locked_cycle || box.blocked || this.sql("SELECT 1 FROM outbox WHERE target_key=? AND status='sending'").get(key)) throw new Error('会话已有维护流程或未确认的投递。');
      const cycle = { ...data, id: data.id || randomUUID(), revision: 1, createdAt: now(), updatedAt: now() };
      this.sql('INSERT INTO cycles VALUES(?,?,?,?)').run(cycle.id, key, cycle.state, json(cycle)); this.cycleRevision++;
      this.sql('UPDATE mailboxes SET locked_cycle=? WHERE session_key=?').run(cycle.id, key);
      this.event('cycle_created', { id: cycle.id, session: cycle.session, state: cycle.state }); return cycle;
    });
  }
  updateCycle(id, state, patch = {}, expectedRevision) {
    this.assertManager(); const current = this.cycle(id); if (!current) throw new Error('维护流程不存在。');
    if (expectedRevision !== undefined && current.revision !== expectedRevision) throw new Error('维护流程版本已改变。');
    const next = { ...current, ...patch, state, revision: current.revision + 1, updatedAt: now() };
    this.sql('UPDATE cycles SET state=?,data=? WHERE id=?').run(state, json(next), id); this.cycleRevision++;
    this.event('cycle_state', { id, state, revision: next.revision }); return next;
  }
  // After the data directory moved, an unfinished cycle of a session working in
  // the installation directory points at its handoff under the new location.
  relocateActiveHandoffs(from, to) {
    const same = path => path.replaceAll('\\', '/').toLowerCase();
    this.transaction(() => {
      for (const cycle of this.activeCycles()) if (typeof cycle.handoffPath === 'string' && same(cycle.handoffPath).startsWith(same(from) + '/')) {
        this.sql('UPDATE cycles SET data=? WHERE id=?').run(json({ ...cycle, handoffPath: to + cycle.handoffPath.slice(from.length) }), cycle.id);
        this.cycleRevision++;
      }
    });
  }
  checkpoint(cycleId, stage) { return parse(this.sql('SELECT data FROM checkpoints WHERE cycle_id=? AND stage=?').get(cycleId, stage)); }
  saveCheckpoint(cycleId, stage, receipt) { this.sql('INSERT INTO checkpoints VALUES(?,?,?)').run(cycleId, stage, json(receipt)); this.event('checkpoint', { cycleId, stage, at: receipt.at }); }
  admit(message) {
    return this.transaction(() => {
      this.assertManager(); const key = sessionKey(message.to); const box = this.mailbox(key); const sequence = box.next_sequence + 1;
      this.sql('UPDATE mailboxes SET next_sequence=? WHERE session_key=?').run(sequence, key);
      const saved = { ...message, sequence, status: 'queued', ...(box.locked_cycle ? { cycleId: box.locked_cycle, detail: '接收会话正在维护，消息已持久排队。' } : {}) };
      this.create(saved);
      this.sql('INSERT INTO outbox VALUES(?,?,?,?,?,?)').run(saved.id, key, sequence, 1, 'ready', json({ kind: 'message', messageId: saved.id, to: saved.to }));
      this.event('message_admitted', { id: saved.id, targetKey: key, sequence, cycleId: box.locked_cycle }); return saved;
    });
  }
  claimNext(key) {
    return this.transaction(() => {
      this.assertManager(); const box = this.mailbox(key); if (box.locked_cycle || box.blocked) return null;
      if (this.restartConfirmation && !this.restartConfirmation.canDrain(key)) return null;
      const quota = this.getSetting('quota-recovery:' + key);
      const snapshot = this.getSnapshot(key);
      if (snapshot?.runtime?.quota || accountQuotaBlocked(snapshot?.runtime) || ['waiting', 'sending', 'attention'].includes(quota?.state)) return null;
      // Held messages wait for the user's decision on each of them; they do
      // not stop later messages. Blocking those too left a session's whole
      // queue unsent for hours with nobody told (2026-12-17).
      if (this.sql("SELECT 1 FROM outbox WHERE target_key=? AND status='sending'").get(key)) return null;
      const row = this.sql("SELECT * FROM outbox WHERE target_key=? AND status='ready' ORDER BY priority,sequence LIMIT 1").get(key);
      if (!row) return null;
      this.sql("UPDATE outbox SET status='sending' WHERE id=?").run(row.id);
      const data = parse(row); if (data.kind === 'message') this.update(data.messageId, { status: 'pending' });
      this.event('dispatch_intent', { id: row.id, targetKey: key }); return { id: row.id, targetKey: key, ...data };
    });
  }
  deferOutbox(id, result) {
    return this.transaction(() => {
      this.assertManager();
      const row = this.sql("SELECT * FROM outbox WHERE id=? AND status='sending'").get(id);
      if (!row || result.notSubmitted !== true) throw new Error('消息暂缓状态不可确认。');
      const item = parse(row); if (item.kind !== 'message') throw new Error('仅普通消息可暂缓。');
      this.sql("UPDATE outbox SET status='ready' WHERE id=?").run(id);
      this.update(item.messageId, { status: 'queued', detail: result.detail, error: null });
      if ((result.runtime?.quota || accountQuotaBlocked(result.runtime)) && result.runtime.sessionId === item.to.id) {
        const previous = this.getSnapshot(item.to);
        this.saveSnapshot(item.to, { ...previous, session: previous?.session || item.to, runtime: result.runtime,
          decision: { action: 'wait_quota', reason: result.detail }, observedAt: new Date().toISOString() });
      }
      this.event('dispatch_deferred', { id, reason: result.reason || 'receiver_quota' });
    });
  }
  finishOutbox(id, result) {
    return this.transaction(() => {
    const row = this.sql('SELECT * FROM outbox WHERE id=?').get(id); if (!row) throw new Error('出站记录不存在。');
    const data = parse(row); const uncertain = result.status === 'unknown';
    const resumeFailed = data.kind === 'resume' && result.status !== 'submitted';
    this.sql('UPDATE outbox SET status=? WHERE id=?').run(uncertain ? 'unknown' : resumeFailed ? 'failed' : 'done', id);
    if (uncertain || resumeFailed) this.sql('UPDATE mailboxes SET blocked=1 WHERE session_key=?').run(row.target_key);
    // A submitted Claude peer may already carry the receiver's native verdict.
    const native = result.status === 'submitted' ? peerDeliveryOutcome(result.nativeDelivery) : null;
    if (data.kind === 'message') this.update(data.messageId, { ...result, status: native?.status || result.status,
      detail: native?.detail || result.detail || null, error: result.error || null, completedAt: now() });
    this.event('dispatch_result', { id, ...result });
    });
  }
  observePeerDeliveries(session, runtime) {
    // Native holds settle minutes after submission. Only Claude peer-inbox
    // messages to this exact session move, and an undelivered result is final.
    const key = sessionKey(session);
    const read = entry => parse(this.sql("SELECT data FROM messages WHERE id=? AND target_key=? AND status IN ('submitted','receiver_held')").get(entry.messageId, key));
    const changes = entry => {
      const message = read(entry), previous = message?.nativeDelivery;
      if (message?.transport !== 'claude-peer-inbox' || !peerDeliveryOutcome(entry)) return null;
      if (previous?.state === entry.state && previous?.cause === entry.cause && previous?.outcome === entry.outcome) return null;
      // An ordinary acceptance needs no rewrite; it only clears an earlier hold.
      return ['released', 'received'].includes(entry.state) && !['held', 'released'].includes(previous?.state) ? null : message;
    };
    const pending = peerDeliveryEntries(runtime).filter(changes);
    if (!pending.length) return [];
    return this.transaction(() => {
      this.assertManager(); const changed = [];
      for (const entry of pending) {
        const message = changes(entry); if (!message) continue;
        const outcome = peerDeliveryOutcome(entry);
        const nativeDelivery = Object.fromEntries(['state', 'cause', 'outcome', 'heldAt', 'observedAt'].filter(k => entry[k] !== undefined).map(k => [k, entry[k]]));
        this.update(message.id, { status: outcome.status, detail: outcome.detail, nativeDelivery });
        this.event('peer_delivery_observed', { id: message.id, targetKey: key, ...nativeDelivery }); changed.push(message.id);
      }
      return changed;
    });
  }
  // Whole-table views for the monitoring list: one query each instead of
  // several per session. The latest cycle per session is reused until one changes.
  lastCycleTexts() {
    if (this.lastCycleCache?.revision !== this.cycleRevision) this.lastCycleCache = { revision: this.cycleRevision, cycles: null,
      texts: new Map(this.sql('SELECT session_key, data FROM cycles WHERE rowid IN (SELECT max(rowid) FROM cycles GROUP BY session_key)').all().map(row => [row.session_key, row.data])) };
    return this.lastCycleCache.texts;
  }
  // Shared parsed copies for read-only serialization; lastCycle() returns a private copy.
  lastCycles() {
    const texts = this.lastCycleTexts();
    return this.lastCycleCache.cycles ||= new Map([...texts].map(([key, text]) => [key, JSON.parse(text)]));
  }
  queueStates() {
    const states = new Map();
    for (const row of this.sql("SELECT target_key, status, count(*) AS n FROM outbox WHERE status<>'done' GROUP BY target_key, status").all())
      states.set(row.target_key, { ...states.get(row.target_key), [row.status]: row.n });
    return states;
  }
  queueCount(session) { return this.sql("SELECT count(*) AS n FROM outbox WHERE target_key=? AND status<>'done'").get(sessionKey(session)).n; }
  queueState(session) { return Object.fromEntries(this.sql("SELECT status,count(*) AS n FROM outbox WHERE target_key=? AND status<>'done' GROUP BY status").all(sessionKey(session)).map(row => [row.status, row.n])); }
  unknownMessages(key) {
    return this.sql("SELECT m.data FROM outbox o JOIN messages m ON m.id=o.id WHERE o.target_key=? AND o.status='unknown' ORDER BY o.sequence").all(key).map(parse);
  }
  confirmNativeDelivery(id, receipt) {
    return this.transaction(() => {
      this.assertManager();
      const row = this.sql("SELECT * FROM outbox WHERE id=? AND status='unknown'").get(id);
      if (!row) return false;
      const item = parse(row), message = this.getMessage(id);
      if (item.kind !== 'message' || item.to.client !== 'codex' || receipt?.kind !== 'codex-native-receipt'
        || receipt.messageId !== id || receipt.sessionId !== item.to.id || !/^[a-f0-9]{64}$/.test(receipt.contentHash || '')
        || !(Date.parse(receipt.receivedAt) >= Date.parse(message.createdAt))) throw Error('原生投递回执与消息不匹配。');
      this.sql("UPDATE outbox SET status='done' WHERE id=?").run(id);
      this.update(id, { status: 'submitted', detail: '已从接收会话核对完整消息，自动恢复队列。', error: null,
        deliveryReceipt: receipt, submittedAt: receipt.receivedAt, completedAt: now() });
      const uncertain = this.sql("SELECT 1 FROM outbox WHERE target_key=? AND status IN ('unknown','failed')").get(row.target_key);
      this.sql('UPDATE mailboxes SET blocked=? WHERE session_key=?').run(uncertain ? 1 : 0, row.target_key);
      this.event('delivery_reconciled', { id, receipt }); return true;
    });
  }
  resolveDelivery(id, outcome) {
    return this.transaction(() => {
      const row = this.sql('SELECT * FROM outbox WHERE id=?').get(id);
      if (!row || !['unknown', 'failed'].includes(row.status) || !['submitted', 'not_submitted'].includes(outcome)) throw new Error('该出站记录不支持此确认操作。');
      this.sql('UPDATE outbox SET status=? WHERE id=?').run(outcome === 'submitted' ? 'done' : 'ready', id);
      const item = parse(row);
      if (item.kind === 'message') this.update(item.messageId, { status: outcome === 'submitted' ? 'submitted' : 'queued',
        detail: outcome === 'submitted' ? '用户核对原会话后确认已提交。' : '用户确认未提交，允许重新投递。', error: null });
      const uncertain = this.sql("SELECT 1 FROM outbox WHERE target_key=? AND status IN ('unknown','failed')").get(row.target_key);
      this.sql('UPDATE mailboxes SET blocked=? WHERE session_key=?').run(uncertain ? 1 : 0, row.target_key);
      this.event('delivery_manually_resolved', { id, outcome }); return row.target_key;
    });
  }
  // All of a session's held messages, or only the given ones (by message ID,
  // which is also their queue entry's ID). Returns the queues to drain.
  releaseHeld(session, ids = null) {
    return this.transaction(() => {
      const rows = ids ? [...new Set(ids)].map(id => this.sql("SELECT id,target_key,data FROM outbox WHERE id=? AND status='held'").get(id))
        : this.sql("SELECT id,target_key,data FROM outbox WHERE target_key=? AND status='held'").all(sessionKey(session));
      if (rows.some(row => !row)) throw new Error('这条消息已不在保留状态，请刷新后再试。');
      const keys = ids ? [...new Set(rows.map(row => row.target_key))] : [sessionKey(session)];
      if (keys.some(key => this.mailbox(key).locked_cycle)) throw new Error('该会话仍在维护，暂不能释放队列。');
      for (const row of rows) {
        this.sql("UPDATE outbox SET status='ready' WHERE id=?").run(row.id);
        const item = parse(row); if (item.kind === 'message') this.update(item.messageId, { status: 'queued', detail: '用户释放了保留的消息。' });
      }
      for (const key of keys) this.event('held_messages_released', { targetKey: key, ...(ids ? { ids: rows.filter(row => row.target_key === key).map(row => row.id) } : {}) });
      return keys;
    });
  }
  // The user ignores held messages: they are never sent, but stay in the
  // record. Either the given ones, or all of a session's; `count` is how many
  // the user was shown, so one held since then is not dropped unseen.
  discardHeld(ids) {
    return this.transaction(() => {
      const rows = [...new Set(ids)].map(id => this.sql("SELECT id,target_key,data FROM outbox WHERE id=? AND status='held'").get(id));
      if (!rows.length || rows.some(row => !row)) throw new Error('这条消息已不在保留状态，请刷新后再试。');
      for (const row of rows) {
        this.sql("UPDATE outbox SET status='done' WHERE id=?").run(row.id);
        const item = parse(row); if (item.kind === 'message') this.update(item.messageId, { status: 'discarded', detail: '你选择了忽略，这条消息没有发送。', error: null, completedAt: now() });
        this.event('held_message_discarded', { id: row.id, targetKey: row.target_key });
      }
      return rows.map(row => row.id);
    });
  }
  discardAllHeld(session, count) {
    return this.transaction(() => {
      const ids = this.sql("SELECT id FROM outbox WHERE target_key=? AND status='held'").all(sessionKey(session)).map(row => row.id);
      if (ids.length !== count) throw new Error('保留的消息数量变了，请刷新后再确认。');
      return this.discardHeld(ids);
    });
  }
  // Held messages to or from these sessions (all of them without `parties`), oldest first.
  heldMessageIds(parties = null) {
    const ids = this.sql("SELECT id, data FROM outbox WHERE status='held'").all().filter(row => parse(row).kind === 'message').map(row => row.id);
    if (!ids.length) return ids;
    const known = this.messageParties();
    return ids.filter(id => { const p = known.get(id); return p && (!parties || parties.has(p.from) || parties.has(p.to)); })
      .sort((a, b) => known.get(a).createdAt < known.get(b).createdAt ? -1 : 1);
  }
  // Why the next ready message for this session is not being sent, in words a
  // sender can act on; null when nothing but the ordinary order holds it.
  queueBlocker(key) {
    const box = this.mailbox(key);
    if (box.locked_cycle) return '接收会话正在维护，消息已持久排队，维护结束后按顺序发送。';
    if (box.blocked) return '接收会话前面有一条消息投递结果不明，需要用户在 Plexus 管理页核对后才会继续发送。';
    if (this.restartConfirmation && !this.restartConfirmation.canDrain(key)) return '接收会话要等用户在 Plexus 确认是否接续后才会继续发送。';
    const quota = this.getSetting('quota-recovery:' + key), runtime = this.getSnapshot(key)?.runtime;
    if (runtime?.quota || accountQuotaBlocked(runtime) || ['waiting', 'sending', 'attention'].includes(quota?.state)) return '接收会话额度不足，额度恢复后按顺序发送。';
    return null;
  }
  readyTargets() { return this.sql("SELECT DISTINCT target_key FROM outbox WHERE status IN ('ready','unknown')").all().map(r => r.target_key); }
  releaseCycle(cycleId, { resumeText, cancel = false, releaseMessages = true } = {}) {
    return this.transaction(() => {
      this.assertManager(); const cycle = this.cycle(cycleId); if (!cycle) throw new Error('维护流程不存在。');
      const key = sessionKey(cycle.session); const box = this.mailbox(key);
      if (box.locked_cycle !== cycleId) throw new Error('会话锁与当前流程不一致。');
      if (resumeText) this.sql('INSERT INTO outbox VALUES(?,?,?,?,?,?)').run('continue:' + cycleId, key, 0, 0, 'ready', json({ kind: 'resume', text: resumeText, to: cycle.session, cycleId }));
      if (!releaseMessages) {
        for (const row of this.sql("SELECT id,data FROM outbox WHERE target_key=? AND status='ready'").all(key)) {
          this.sql("UPDATE outbox SET status='held' WHERE id=?").run(row.id);
          const item = parse(row); if (item.kind === 'message') this.update(item.messageId, { status: 'held', detail: HELD_ON_CANCEL });
        }
      }
      const snapshot = this.getSnapshot(cycle.session), runtime = snapshot?.runtime;
      const observationAge = Date.now() - Date.parse(snapshot?.observedAt || runtime?.observedAt);
      const cancelledDuringTurn = cancel && runtime?.connected && ['running','waiting_permission','waiting_input'].includes(runtime.activity)
        && runtime.activeTurnId && runtime.instanceId && observationAge >= 0 && observationAge < 10000
        ? { turnId: runtime.activeTurnId, instanceId: runtime.instanceId } : null;
      this.updateCycle(cycleId, cancel ? 'cancelled' : 'completed', { completedAt: now(), resumed: Boolean(resumeText),
        ...(cancelledDuringTurn ? { cancelledDuringTurn } : {}) });
      this.restartConfirmation?.resolveWork(cycle.session, 'maintenance:' + cycleId);
      this.sql('UPDATE mailboxes SET locked_cycle=NULL WHERE session_key=?').run(key); return cycle;
    });
  }
  async migrateLegacy({ dryRun = false } = {}) {
    const source = join(this.directory, 'messages.jsonl'); let content;
    try { content = await readFile(source, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { sourceFound: false, imported: 0 }; throw e; }
    const sourceHash = hash(content), old = this.getSetting('legacy_migration');
    if (old) { if (old.sourceHash !== sourceHash) throw new Error('旧 JSONL 在迁移后发生变化；请停止旧服务并核对两份记录。'); return { ...old, alreadyImported: true }; }
    const messages = new Map();
    for (const [index, line] of content.split('\n').entries()) {
      if (!line.trim()) continue;
      let event; try { event = JSON.parse(line); } catch { throw new Error(`旧日志第 ${index + 1} 行不完整；原文已保留，迁移未执行。`); }
      if (event.type === 'created' && event.message?.id) messages.set(event.message.id, event.message);
      else if (event.type === 'status' && messages.has(event.id)) Object.assign(messages.get(event.id), event.patch);
    }
    const verificationHash = hash([...messages.values()].map(m => ({ id: m.id, text: m.text, from: m.from, to: m.to, status: m.status })));
    const report = { sourceFound: true, sourceHash, verificationHash, imported: messages.size, at: now() };
    if (dryRun) return report;
    const backup = join(this.directory, 'backups', 'messages-' + sourceHash.slice(0, 16) + '.jsonl');
    await mkdir(join(this.directory, 'backups'), { recursive: true });
    try { await writeFile(backup, content, { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (hash(await readFile(backup, 'utf8')) !== sourceHash) throw new Error('旧消息日志备份校验失败。');
    this.transaction(() => {
      for (const message of messages.values()) {
        const existing = this.getMessage(message.id);
        if (existing && hash(existing) !== hash(message)) throw new Error('迁移发现重复消息 ID 内容冲突。');
        if (!existing) this.create(message);
      }
      const imported = [...messages.keys()].map(id => this.getMessage(id));
      if (hash(imported.map(m => ({ id: m.id, text: m.text, from: m.from, to: m.to, status: m.status }))) !== verificationHash) throw new Error('迁移内容校验失败。');
      for (const message of imported.filter(m => m.status === 'pending')) this.update(message.id, { status: 'unknown', error: '迁移前未确认投递结果，不会自动重发。' });
      this.setSetting('legacy_migration', report); this.event('legacy_migrated', report);
    });
    return report;
  }
}
