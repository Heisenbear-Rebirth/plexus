import { randomUUID } from 'node:crypto';
import { SessionView } from './session-view.mjs';

// Everything a paired phone can ask for. There is no operation that runs a
// command or reaches an address the phone chooses. Files are in files.mjs.
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIONS = new Set(['send', 'send-now', 'take-back', 'interrupt', 'answer', 'mode', 'model', 'effort']);
const DECISIONS = new Set(['reconcile', 'retry', 'restart-current', 'cancel-release', 'cancel-hold']);
const EXPLAIN = { invalid_request: '这个操作无效。', invalid_text: '消息是空的，或者太长。', not_ready: '会话还没准备好，请稍后再试。', not_queued: '这条消息已经不在队列里。', unsupported: '这个版本的 Claude Code 不支持该操作。',
  already_answered: '这个请求已经处理过了。', unconfirmed: '没有收到 Claude 的确认，请看会话里的实际结果。', rejected: 'Claude 拒绝了这个操作。', failed: '操作失败。', request_id_reused: '操作编号重复。' };
const LIST_MS = 1000;

export class PhoneApi {
  // `sessions()` lists the sessions; `open(id)` gives what a SessionView needs;
  // `maintenance` holds Plexus's own actions.
  // `arrangement` holds the directories and the user's groups, `mail` the messages
  // between sessions, `release` the phone app that came with this Plexus, `power` turns the computer off, `programs` closes what runs on it,
  // `traffic` knows how much all this sends, `kind` hears what a device is, `files()` are those of the computer unless the user has closed them,
  // `boxes` keep what is written in a session and not sent.
  constructor({ sessions, open, maintenance, about, alerts, arrangement, mail, release, power, programs, traffic, kind, files = () => null, boxes = null }) { Object.assign(this, { sessions, open, maintenance, about, alerts, arrangement, mail, release, power, programs, traffic, kind, files, boxes }); this.views = new Map(); this.phones = new Set(); }
  connect({ device, send, close }) { const phone = new PhoneConnection(this, { device, send, close }); this.phones.add(phone); return phone; }
  view(id) {
    let view = this.views.get(id);
    if (!view) { view = new SessionView({ id, ...this.open(id) }); view.onStop = () => { if (this.views.get(id) === view) this.views.delete(id); }; this.views.set(id, view); }
    return view;
  }
  alert(alert) { for (const phone of this.phones) if (phone.alerting) phone.push({ ev: 'alert', mark: this.alerts.mark(alert.n), alert }); }
  alertClosed(alert) { for (const phone of this.phones) if (phone.alerting) phone.push({ ev: 'alert-closed', address: alert.address, n: alert.n }); }
  // Also for a phone that rests: that the computer goes off, or could not, is news.
  shutdown() { if (this.power) for (const phone of this.phones) if (phone.listing || phone.alerting) phone.push({ ev: 'shutdown', shutdown: this.power.status() }); }
  // What is in a session's message box, to all who look at it but the one who wrote it.
  draft(session, draft, from) { for (const phone of this.phones) if (phone.watching.has(session) && phone.device.id !== from) phone.push({ ev: 'draft', session, draft }); }
  island(sessions) { for (const phone of this.phones) if (phone.alerting) phone.push({ ev: 'island', sessions }); }
  // Something about the sessions changed; watching phones get a new list soon.
  changed() { if (![...this.phones].some(p => p.listing)) return; this.timer ??= setTimeout(() => { this.timer = null; for (const phone of this.phones) if (phone.listing) { void phone.pushList(); phone.pushMail(); } }, LIST_MS); for (const view of this.views.values()) view.changed(); }
  close() { clearTimeout(this.timer); for (const phone of [...this.phones]) phone.close(); }
}

class PhoneConnection {
  constructor(api, { device, send, close }) { Object.assign(this, { api, device, send, disconnect: close }); this.watching = new Set(); this.listing = this.alerting = this.all = false; this.lastList = ''; this.lastLayout = this.mailSeen = null; this.inFlight = 0; }
  push(event, part) { try { this.send(event, part); } catch { this.disconnect(); } }
  receive(message) {
    const { id, op, ...input } = message ?? {};
    if (!Number.isSafeInteger(id) || typeof op !== 'string') return this.disconnect();
    if (this.inFlight >= 32) return this.push({ id, error: '操作太多，请稍后再试。' });
    this.inFlight++;
    const run = Object.hasOwn(OPERATIONS, op) ? OPERATIONS[op] : null;
    Promise.resolve().then(() => { if (!run) throw new Error('这个应用的版本较新，请先更新电脑上的 Plexus。'); return run.call(this, input); })
      .then(result => Buffer.isBuffer(result) ? this.push({ id }, result) : this.push({ id, result: result ?? {} }), error => this.push({ id, error: error?.message || '操作失败。' })).finally(() => { this.inFlight--; });
  }
  async list() { return this.api.sessions({ all: this.all }); }
  layout() { const layout = this.api.arrangement.layout(); this.lastLayout = JSON.stringify(layout); return layout; }
  pushLayout() { if (this.lastLayout === null) return; const before = this.lastLayout, layout = this.layout(); if (this.lastLayout !== before) this.push({ ev: 'layout', layout }); }
  // Only that there is something new: the phone asks for the part it shows.
  pushMail() { if (this.mailSeen === null || this.mailSeen === this.api.mail.revision) return; this.mailSeen = this.api.mail.revision; this.push({ ev: 'mail' }); }
  async pushList() {
    try {
      this.pushLayout();
      const sessions = await this.list(); if (!this.listing) return;
      if (!this.differences) { const text = JSON.stringify(sessions); if (text !== this.lastList) { this.lastList = text; this.push({ ev: 'sessions', sessions }); } return; }
      // Only the rows that changed. A session at work writes all the time; that alone is not news.
      const set = sessions.filter(s => { const old = this.rows.get(s.id); return !old || Object.keys(s).some(k => k === 'updatedAt' ? Math.abs(Date.parse(s.updatedAt) - Date.parse(old.updatedAt)) > 60000 : s[k] !== old[k]); });
      const order = sessions.map(s => s.id), moved = order.join() !== this.order.join(); if (!set.length && !moved) return;
      for (const s of set) this.rows.set(s.id, s); if (moved) { this.order = order; for (const id of [...this.rows.keys()]) if (!order.includes(id)) this.rows.delete(id); }
      this.push({ ev: 'sessions', ...(set.length ? { set } : {}), ...(moved ? { order } : {}) });
    } catch { /* sent with the next change */ }
  }
  files() { const files = this.api.files(); if (!files) throw new Error('电脑上关闭了文件访问。'); return files; }
  watched(session) { const view = SESSION.test(session || '') && this.watching.has(session) ? this.api.views.get(session) : null; if (!view) throw new Error('请先打开这个会话。'); return view; }
  close() { this.listing = this.alerting = false; this.mailSeen = null; for (const id of this.watching) this.api.views.get(id)?.detach(this); this.watching.clear(); this.api.phones.delete(this); this.api.files()?.left(this.device); }
}

const OPERATIONS = {
  about() { return this.api.about(); },
  // `all` adds the sessions of other programs, which a phone can see but not open.
  async sessions({ differences, all }) {
    this.listing = true; this.differences = differences === true; this.all = all === true;
    const sessions = await this.list(); this.lastList = this.differences ? '' : JSON.stringify(sessions); this.rows = new Map(sessions.map(s => [s.id, s])); this.order = sessions.map(s => s.id); return { sessions };
  },
  // The app went to the background: only alerts are worth waking the phone for.
  rest() { this.listing = false; this.mailSeen = null; },
  // Directories, groups and what waits for consent after a restart. Kept up to date like the list.
  layout() { return this.layout(); },
  async 'group-save'({ group, revision, name, members }) { await this.api.arrangement.save({ id: group, revision, name, members }, this.device); return this.layout(); },
  async 'group-remove'({ group, revision }) { await this.api.arrangement.remove({ id: group, revision }, this.device); return this.layout(); },
  async 'group-order'({ ids }) { await this.api.arrangement.reorder({ ids }, this.device); return this.layout(); },
  async restart({ bootId, items, action }) { await this.api.maintenance.restart({ bootId, items, action }, this.device); return this.layout(); },
  // The messages between sessions, of all of them or of one. The phone is told of news until it stops looking.
  mail({ session, q, unsent, limit }) {
    if (session !== undefined && !SESSION.test(session)) throw new Error('会话编号无效。');
    this.mailSeen = this.api.mail.revision; return this.api.mail.list({ session, q: typeof q === 'string' ? q : '', unsent: unsent === true, limit });
  },
  'mail-close'() { this.mailSeen = null; },
  'mail-read'({ message }) { return this.api.mail.one(String(message)); },
  'mail-decide'({ message, action }) { return this.api.maintenance.mail(String(message), action, this.device); },
  // Turning the computer off, now or once all work is done; without an action, how things stand.
  shutdown({ action, enabled }) { if (!this.api.power) throw new Error('这台电脑不能远程关机。'); return action === undefined ? this.api.power.status() : this.api.power.perform({ action, enabled }, this.device); },
  // The programs on the computer: what runs, closing windows the normal way, and
  // what of the tray ends before a shutdown. Only what was listed can be named.
  programs({ known }) { if (!this.api.programs) throw new Error('这台电脑不能管理程序。'); return this.api.programs.list({ icons: true, known }); },
  'programs-close'({ ids, despite }) { if (!this.api.programs) throw new Error('这台电脑不能管理程序。'); return this.api.programs.close({ ids, despite }, this.device); },
  'programs-first'({ program, on }) { if (!this.api.programs) throw new Error('这台电脑不能管理程序。'); return this.api.programs.choose({ id: program, on }); },
  // The newest phone app this computer has, and the parts of it; or which Mac app there is.
  async update({ platform }) { await this.api.kind(this.device, platform === 'mac' ? 'mac' : 'android'); return platform === 'mac' ? this.api.release.mac() : await this.api.release.offer() ?? {}; },
  async 'update-part'({ sha256, offset }) { return { data: await this.api.release.part(sha256, offset) }; },
  // The network traffic of remote control in a day, a week or a month.
  traffic({ period, at }) { return this.api.traffic.report({ period, at }); },
  // The files of the computer: looking into a folder, fetching, and bringing new ones (files.mjs).
  files({ path, from, hidden }) { return path === undefined ? this.files().places() : this.files().list({ path, from, hidden }); },
  'file-info'({ path }) { return this.files().info({ path }); },
  'file-tree'({ path }) { return this.files().tree({ path }); },
  'file-read'(input) { return this.files().read(input, this.device); },
  'file-sum'(input) { return this.files().sum(input, this.device); },
  'file-folder'(input) { return this.files().folder(input, this.device); },
  'file-new'(input) { return this.files().begin(input, this.device); },
  'file-write'(input) { return this.files().write(input, this.device); },
  'file-state'(input) { return this.files().state(input, this.device); },
  'file-done'(input) { return this.files().finish(input, this.device); },
  'file-cancel'(input) { return this.files().cancel(input, this.device); },
  // `mark` is where the phone is up to; without one, nothing counts as missed.
  async alerts({ on, mark }) {
    if (typeof on !== 'boolean') throw new Error(EXPLAIN.invalid_request);
    this.alerting = on; await this.api.alerts.want(this.device, on);
    return on ? this.api.alerts.since(mark) : {};
  },
  async open({ session }) {
    if (!SESSION.test(session || '')) throw new Error('会话编号无效。');
    const known = (await this.list()).find(s => s.id === session); if (!known) throw new Error('找不到这个会话。');
    if (this.watching.size >= 4 && !this.watching.has(session)) throw new Error('同时打开的会话太多。');
    this.watching.add(session);
    try { const page = await this.api.view(session).attach(this); if (!this.api.boxes) return page; this.api.boxes.refresh(session); return { ...page, draft: this.api.boxes.read(session) }; } catch (error) { this.watching.delete(session); throw error; }
  },
  close({ session }) { if (this.watching.delete(session)) this.api.views.get(session)?.detach(this); },
  older({ session, cursor }) { return this.watched(session).older(cursor); },
  detail({ session, key }) { return this.watched(session).detail(String(key)); },
  commands({ session }) { return { commands: this.watched(session).commands() }; },
  async act({ session, action, request, ...input }) {
    const view = this.watched(session);
    if (!ACTIONS.has(action)) throw new Error(EXPLAIN.invalid_request);
    if (!view.act) throw new Error('这个会话的面板需要重开一次，才能从这里操作。');
    if (action === 'send' && /^\s*\/(clear|reset|new)(\s|$)/.test(input.text)) throw new Error('清空会话会换成一个新会话，这里跟不过去。请在电脑上清空。');
    const result = await view.act({ action, requestId: SESSION.test(request || '') ? request : randomUUID(), device: this.device.name, ...input });
    if (result.error) throw new Error(EXPLAIN[result.error] ?? '操作失败。');
    if (action === 'send') this.api.boxes?.sent(session, input.text);
    return result;
  },
  // What is written in the message box, before it is sent.
  draft({ session, text, revision }) { this.watched(session); if (!this.api.boxes) throw new Error(EXPLAIN.unsupported); return this.api.boxes.write(session, { text, revision }, this.device.id); },
  // Opens a known session in VS Code on the computer, where it is closed now.
  async wake({ session }) { this.watched(session); return this.api.maintenance.wake(session, this.device); },
  // Plexus's own actions.
  async compact({ session }) { this.watched(session); return this.api.maintenance.compact(session, this.device); },
  // What the user decides about a maintenance that stopped; `cycle` is the one shown on the phone.
  async maintenance({ session, cycle, action }) { this.watched(session); if (!DECISIONS.has(action)) throw new Error(EXPLAIN.invalid_request); return this.api.maintenance.act(session, cycle, action, this.device); },
  async held({ session, action, count }) { this.watched(session); if (!['send', 'discard'].includes(action)) throw new Error(EXPLAIN.invalid_request); return this.api.maintenance.held(session, action, count, this.device); },
  async thresholds({ session, soft, hard, revision }) { this.watched(session); return this.api.maintenance.thresholds(session, { soft, hard, revision }, this.device); },
  async 'stop-compact'({ session }) { this.watched(session); return this.api.maintenance.stop(session, this.device); },
  async 'auto-compact'({ session, enabled }) { this.watched(session); if (typeof enabled !== 'boolean') throw new Error(EXPLAIN.invalid_request); return this.api.maintenance.auto(session, enabled, this.device); },
};
