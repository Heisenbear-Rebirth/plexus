import { randomUUID } from 'node:crypto';
import { SessionView } from './session-view.mjs';

// Everything a paired phone can ask for. There is no operation that runs a
// command, opens a file by name or reaches an address the phone chooses.
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIONS = new Set(['send', 'send-now', 'take-back', 'interrupt', 'answer', 'mode', 'model', 'effort']);
const EXPLAIN = { invalid_request: '这个操作无效。', invalid_text: '消息是空的，或者太长。', not_ready: '会话还没准备好，请稍后再试。', not_queued: '这条消息已经不在队列里。', unsupported: '这个版本的 Claude Code 不支持该操作。',
  already_answered: '这个请求已经处理过了。', unconfirmed: '没有收到 Claude 的确认，请看会话里的实际结果。', rejected: 'Claude 拒绝了这个操作。', failed: '操作失败。', request_id_reused: '操作编号重复。' };
const LIST_MS = 1000;

export class PhoneApi {
  // `sessions()` lists the sessions; `open(id)` gives what a SessionView needs;
  // `maintenance` holds Plexus's own actions.
  constructor({ sessions, open, maintenance, about }) { Object.assign(this, { sessions, open, maintenance, about }); this.views = new Map(); this.phones = new Set(); }
  connect({ device, send, close }) { const phone = new PhoneConnection(this, { device, send, close }); this.phones.add(phone); return phone; }
  view(id) {
    let view = this.views.get(id);
    if (!view) { view = new SessionView({ id, ...this.open(id) }); view.onStop = () => { if (this.views.get(id) === view) this.views.delete(id); }; this.views.set(id, view); }
    return view;
  }
  // Something about the sessions changed; watching phones get a new list soon.
  changed() { if (![...this.phones].some(p => p.listing)) return; this.timer ??= setTimeout(() => { this.timer = null; for (const phone of this.phones) if (phone.listing) void phone.pushList(); }, LIST_MS); for (const view of this.views.values()) view.changed(); }
  close() { clearTimeout(this.timer); for (const phone of [...this.phones]) phone.close(); }
}

class PhoneConnection {
  constructor(api, { device, send, close }) { Object.assign(this, { api, device, send, disconnect: close }); this.watching = new Set(); this.listing = false; this.lastList = ''; this.inFlight = 0; }
  push(event) { try { this.send(event); } catch { this.disconnect(); } }
  receive(message) {
    const { id, op, ...input } = message ?? {};
    if (!Number.isSafeInteger(id) || typeof op !== 'string') return this.disconnect();
    if (this.inFlight >= 32) return this.push({ id, error: '操作太多，请稍后再试。' });
    this.inFlight++;
    const run = Object.hasOwn(OPERATIONS, op) ? OPERATIONS[op] : null;
    Promise.resolve().then(() => { if (!run) throw new Error('手机应用的版本较新，请先更新电脑上的 Plexus。'); return run.call(this, input); })
      .then(result => this.push({ id, result: result ?? {} }), error => this.push({ id, error: error?.message || '操作失败。' })).finally(() => { this.inFlight--; });
  }
  async list() { return this.api.sessions(); }
  async pushList() { try { const sessions = await this.list(), text = JSON.stringify(sessions); if (this.listing && text !== this.lastList) { this.lastList = text; this.push({ ev: 'sessions', sessions }); } } catch { /* sent with the next change */ } }
  watched(session) { const view = SESSION.test(session || '') && this.watching.has(session) ? this.api.views.get(session) : null; if (!view) throw new Error('请先打开这个会话。'); return view; }
  close() { this.listing = false; for (const id of this.watching) this.api.views.get(id)?.detach(this); this.watching.clear(); this.api.phones.delete(this); }
}

const OPERATIONS = {
  about() { return this.api.about(); },
  async sessions() { this.listing = true; const sessions = await this.list(); this.lastList = JSON.stringify(sessions); return { sessions }; },
  async open({ session }) {
    if (!SESSION.test(session || '')) throw new Error('会话编号无效。');
    const known = (await this.list()).find(s => s.id === session); if (!known) throw new Error('找不到这个会话。');
    if (this.watching.size >= 4 && !this.watching.has(session)) throw new Error('同时打开的会话太多。');
    this.watching.add(session);
    try { return await this.api.view(session).attach(this); } catch (error) { this.watching.delete(session); throw error; }
  },
  close({ session }) { if (this.watching.delete(session)) this.api.views.get(session)?.detach(this); },
  older({ session, cursor }) { return this.watched(session).older(cursor); },
  detail({ session, key }) { return this.watched(session).detail(String(key)); },
  commands({ session }) { return { commands: this.watched(session).commands() }; },
  async act({ session, action, request, ...input }) {
    const view = this.watched(session);
    if (!ACTIONS.has(action)) throw new Error(EXPLAIN.invalid_request);
    if (!view.act) throw new Error('这个会话的面板需要重开一次，才能从手机操作。');
    const result = await view.act({ action, requestId: SESSION.test(request || '') ? request : randomUUID(), device: this.device.name, ...input });
    if (result.error) throw new Error(EXPLAIN[result.error] ?? '操作失败。');
    return result;
  },
  // Plexus's own actions.
  async compact({ session }) { this.watched(session); return this.api.maintenance.compact(session, this.device); },
  async 'stop-compact'({ session }) { this.watched(session); return this.api.maintenance.stop(session, this.device); },
  async 'auto-compact'({ session, enabled }) { this.watched(session); if (typeof enabled !== 'boolean') throw new Error(EXPLAIN.invalid_request); return this.api.maintenance.auto(session, enabled, this.device); },
};
