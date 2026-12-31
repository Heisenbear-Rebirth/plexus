import { readPage } from './transcript-tail.mjs';
import { presentMessages, presentPartial, presentWriting, isWriting, WRITING_AFTER_MS, presentPermission, presentLimit, presentRetry, fullText, taskEnding } from './present.mjs';

// One session as a phone shows it: finished messages from the transcript, live
// ones from the wrapper, both turned into the same display items. Phones that
// watch the same session share one view. It reads nothing while nobody watches.
const NOT_FOR_PHONES = new Set(['clear', 'workflow-launch-exec']);
const LIVE_LIMIT = 400, POLL_MS = 1500, RETRY_MS = 4000, FLUSH_MS = 80;

export class SessionView {
  constructor({ id, transcript, connect, extra = () => ({}), readPageImpl = readPage, statImpl, now = Date.now }) {
    Object.assign(this, { id, transcript, connect, extra, readPageImpl, statImpl, now });
    this.phones = new Set(); this.messages = []; this.seen = new Set(); this.cursor = null; this.partials = new Map(); this.sent = new Map(); this.order = [];
    this.permissions = new Map(); this.queue = new Map(); this.commandsRunning = new Map(); this.tasks = new Set(); this.ended = new Map(); this.checking = new Set(); this.runtime = null; this.options = { models: [], commands: [], features: [] };
    this.turn = null; this.waited = 0; this.waitingSince = null; this.thinking = null; this.limit = null; this.retry = null; this.version = 0; this.finished = null; this.mode = 'connecting'; this.generation = 0; this.lastStatus = '';
  }
  async attach(phone) {
    this.phones.add(phone);
    try { await (this.starting ??= this.start()); } catch (error) { this.phones.delete(phone); if (!this.phones.size) this.stop(); throw error; }
    this.flushNow();
    const items = this.order.map(key => this.sent.get(key).item);
    return { items, cursor: this.cursor, status: this.status(), now: this.now() };
  }
  detach(phone) { if (this.phones.delete(phone) && !this.phones.size) this.stop(); }
  stop() {
    this.generation++; this.starting = null; clearTimeout(this.writingTimer); this.writingTimer = null; clearTimeout(this.flushTimer); clearTimeout(this.pollTimer); clearTimeout(this.retryTimer); this.flushTimer = null;
    this.abort?.close?.(); this.abort = null; this.onStop?.();
  }
  async start() {
    const generation = this.generation;
    this.messages = []; this.seen = new Set(); this.sent = new Map(); this.order = []; this.partials.clear(); this.finished = null;
    await this.readTail();
    if (generation !== this.generation) return;
    await Promise.race([this.follow(generation), new Promise(done => setTimeout(done, 2500))]);
  }
  async readTail() {
    const file = await this.transcript(); if (!file) return;
    this.file = file;
    const page = await this.readPageImpl(file);
    if (!this.messages.length) { this.messages = page.messages; this.cursor = page.cursor; this.version++; for (const m of page.messages) this.seen.add(m.uuid); return; }
    // Later reads only add what is new; what the phone has stays in place.
    for (const m of page.messages) this.add(m);
  }
  add(message) {
    if (!message.uuid) return;
    if (this.seen.has(message.uuid)) {
      const at = message.provisional ? -1 : this.messages.findIndex(m => m.uuid === message.uuid && m.provisional);
      if (at < 0) return;
      // The prompt as Claude recorded it, together with those that were merged into it.
      this.messages[at] = message; this.version++;
      const texts = new Set((Array.isArray(message.message.content) ? message.message.content : []).map(b => b.text?.trim()));
      if (texts.size > 1) this.messages = this.messages.filter(m => !m.provisional || !texts.has(m.message.content.map(b => b.text ?? '').join('\n').trim()));
      return;
    }
    this.seen.add(message.uuid); this.messages.push(message); this.version++;
    if (this.messages.length > LIVE_LIMIT * 2) { // The dropped part can be read again as an older page.
      const cut = this.messages.length - LIVE_LIMIT; for (const m of this.messages.splice(0, cut)) this.seen.delete(m.uuid);
    }
  }
  // Follow the wrapper; without one, or with one from an older version, follow the file.
  async follow(generation) {
    let opened;
    try { opened = await this.connect(); }
    catch { opened = { state: 'offline' }; }
    if (generation !== this.generation) { opened.close?.(); return; }
    this.act = opened.act ?? null;
    if (!opened.stream) {
      this.mode = opened.state; this.runtime = opened.runtime ?? null; this.permissions.clear(); this.queue.clear(); this.partials.clear(); this.turn = this.thinking = null; this.waiting(); this.changed();
      this.poll(generation); this.retryTimer = setTimeout(() => void this.follow(generation), RETRY_MS); this.retryTimer.unref?.(); return;
    }
    clearTimeout(this.pollTimer);
    const abort = this.abort = opened;
    await new Promise(ready => {
      void (async () => {
        try { for await (const event of opened.stream) { if (generation !== this.generation) break; this.event(event); if (event.kind === 'snapshot') ready(); } }
        catch { /* The panel closed or the connection broke; followed again below. */ }
        ready(); opened.close?.();
        if (generation === this.generation && this.abort === abort) { this.abort = null; this.act = null; this.mode = 'connecting'; await this.readTail().catch(() => {}); if (generation === this.generation) void this.follow(generation); }
      })();
    });
  }
  poll(generation) {
    clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(async () => {
      if (generation !== this.generation) return;
      try { const size = this.file ? await this.statImpl(this.file) : null; if (size !== this.fileSize) { this.fileSize = size; await this.readTail(); this.changed(); } } catch { /* read again next time */ }
      if (generation === this.generation && !this.abort) this.poll(generation);
    }, POLL_MS); this.pollTimer.unref?.();
  }

  event(e) {
    if (e.kind === 'snapshot') {
      this.mode = 'live'; this.runtime = e.runtime; this.options = { models: e.models, commands: e.commands, features: e.features };
      this.commandsRunning.clear(); this.tasks.clear(); this.checking.clear();
      const last = Date.parse(this.messages.at(-1)?.at ?? 0) || 0;
      for (const old of e.events) if (old.kind === 'message' && !(this.messages.length && Date.parse(old.message.at) < last)) this.add(old.message);
        else if (old.kind === 'rate-limit') this.limit = old.info;
        else if (old.kind === 'system') this.system(old, last);
      if (e.tasks) this.tasks = new Set(e.tasks); // Not told by a wrapper from before 0.13.
      this.partials = new Map(e.partials.filter(p => !p.parent).map(p => [p.key, p])); this.permissions = new Map(e.permissions.map(p => [p.id, p])); this.queue = new Map(e.queue.map(q => [q.uuid, q]));
      this.watchWriting(); this.turn = e.turnStartedAt; this.waited = 0; this.waiting(); this.thinking = this.partials.size && [...this.partials.values()].some(p => p.type === 'thinking') ? { startedAt: [...this.partials.values()].find(p => p.type === 'thinking').at, tokens: e.thinkingTokens } : null;
      return this.changed();
    }
    switch (e.kind) {
      case 'message': this.settle(e.message); this.add(e.message); break;
      case 'block': if (!e.partial.parent) { this.partials.set(e.partial.key, { ...e.partial }); if (e.partial.type === 'thinking') this.thinking = { startedAt: e.partial.at, tokens: null }; if (isWriting(e.partial)) this.watchWriting(); } break;
      case 'delta': { const p = this.partials.get(e.key); if (!p) return; p.text += e.text; if (p.type === 'tool_use') return; break; } // A call's input shows once a second, not with every piece.
      case 'block-end': { if (this.partials.get(e.key)?.type === 'thinking') this.thinking = null; this.partials.delete(e.key); break; }
      case 'turn': if (this.turn !== e.startedAt) { this.turn = e.startedAt; this.waited = 0; } break;
      case 'result': this.turn = null; this.thinking = null; this.retry = null; this.compacting = false; this.partials.clear(); this.version++; void this.readTail().then(() => this.changed()).catch(() => {}); break;
      case 'message-start': this.retry = null; if (!e.parent) for (const [key, p] of this.partials) if (p.id !== e.id) this.partials.delete(key); break;
      case 'queue': this.queue.set(e.entry.uuid, e.entry); break;
      case 'dequeue': this.queue.delete(e.uuid); break;
      case 'permission': this.permissions.set(e.entry.id, e.entry); this.checking.delete(e.entry.toolUseId); this.waiting(); break;
      case 'permission-closed': this.permissions.delete(e.id); this.waiting(); break;
      case 'runtime': this.runtime = e.runtime; break;
      case 'options': this.options = { ...this.options, models: e.models, commands: e.commands }; break;
      case 'init': this.options = { ...this.options, features: e.features }; break;
      case 'rate-limit': this.limit = e.info; break;
      case 'system': this.system(e, 0); break;
      default: return;
    }
    this.changed();
  }
  // Commands and agents, from start to end. A foreground command is told of only
  // after a few seconds; the ones in the background are listed as a whole.
  task(subtype, d) {
    const id = d.task_id, over = subtype === 'task_notification' ? d.status : d.patch?.status;
    if (d.tool_use_id && subtype !== 'permission_check_status') this.checking.delete(d.tool_use_id);
    if (subtype === 'permission_check_status') { if (d.status === 'checking') this.checking.add(d.tool_use_id); else this.checking.delete(d.tool_use_id); }
    else if (subtype === 'background_tasks_changed') this.tasks = new Set((d.tasks ?? []).map(t => t.task_id));
    else if (subtype === 'task_started') { if (d.is_backgrounded === false) { if (d.tool_use_id) this.commandsRunning.set(id, d.tool_use_id); } else this.tasks.add(id); }
    else {
      if (d.patch?.is_backgrounded) { this.commandsRunning.delete(id); this.tasks.add(id); }
      const how = { completed: 'finished', failed: 'failed', killed: 'stopped', stopped: 'stopped' }[over]; if (!how) return;
      this.commandsRunning.delete(id); this.tasks.delete(id); this.ended.set(id, how); if (this.ended.size > 500) this.ended.delete(this.ended.keys().next().value);
    }
  }
  taskState(id) { return this.ended.get(id) ?? (this.mode === 'live' && this.tasks.has(id) ? 'running' : 'unknown'); }
  system(e, last) {
    if (e.subtype.startsWith('task_') || ['background_tasks_changed', 'permission_check_status'].includes(e.subtype)) { if (e.data && e.subtype !== 'task_progress') { this.task(e.subtype, e.data); this.version++; } return; }
    if (e.subtype === 'thinking_tokens') { if (this.thinking) this.thinking.tokens = e.data?.estimated_tokens ?? this.thinking.tokens; return; }
    if (e.subtype === 'status') { this.compacting = e.data?.status === 'compacting'; return; }
    if (['compact_boundary', 'local_command', 'informational', 'api_error'].includes(e.subtype) && e.at >= last) this.add({ type: 'system', subtype: e.subtype, uuid: e.uuid, at: new Date(e.at).toISOString(), data: e.data });
    if (e.subtype === 'api_retry') this.retry = presentRetry(e.data, e.at);
  }
  // Time spent waiting for the user does not count as working time.
  waiting() {
    this.version++;
    if (this.permissions.size) { this.waitingSince ??= this.now(); return; }
    if (this.waitingSince !== null) { this.waited += this.now() - this.waitingSince; this.waitingSince = null; }
  }
  // A finished block takes the key of the one being written, so nothing shows
  // twice and nothing jumps.
  settle(message) {
    this.retry = null;
    if (message.type !== 'assistant' || message.parent) return;
    const block = message.message.content[0];
    for (const [key, p] of this.partials) if (p.id === message.message.id && p.type === block?.type && (p.type !== 'tool_use' || p.toolId === block.id)) {
      if (p.type === 'text') message.key = `${p.id}:${p.index}`;
      if (p.type === 'thinking') this.thinking = null;
      this.partials.delete(key); break;
    }
  }

  // The row of a call being written appears after two seconds and then keeps count once a second.
  watchWriting() {
    if (this.writingTimer) return;
    const written = [...this.partials.values()].filter(isWriting); if (!written.length) return;
    const wait = Math.min(...written.map(p => p.row ? 1000 : Math.max(0, p.at + WRITING_AFTER_MS - this.now())));
    this.writingTimer = setTimeout(() => {
      this.writingTimer = null; const plan = this.runtime?.permissionMode === 'plan';
      for (const p of this.partials.values()) if (isWriting(p) && this.now() - p.at >= WRITING_AFTER_MS) p.row = presentWriting(p, { plan });
      this.changed(); this.watchWriting();
    }, wait); this.writingTimer.unref?.();
  }
  // Only differences are sent, at most every FLUSH_MS.
  changed() { this.flushTimer ??= setTimeout(() => { this.flushTimer = null; this.flushNow(); }, FLUSH_MS); }
  flushNow() {
    clearTimeout(this.flushTimer); this.flushTimer = null;
    const busy = this.busy(), waitingFor = this.permissions.values().next().value?.toolUseId ?? null, stamp = `${this.version}:${busy}:${waitingFor}`;
    // While text streams in, the finished part is not worked out again.
    if (this.finished?.stamp !== stamp) {
      const asked = new Set([...this.permissions.values()].map(p => p.toolUseId));
      this.finished = { stamp, items: presentMessages(this.messages, { busy, waitingFor, asked, started: new Set(this.commandsRunning.values()), checking: this.checking, task: id => this.taskState(id) }).map(item => ({ item, text: JSON.stringify(item) })) };
    }
    const entries = [...this.finished.items, ...[...this.partials.values()].map(p => p.row ?? presentPartial(p)).filter(Boolean).map(item => ({ item, text: item.t === 'text' ? null : JSON.stringify(item) }))];
    const set = [], append = [], order = entries.map(e => e.item.k), next = new Map();
    for (const entry of entries) {
      const { item } = entry, old = this.sent.get(item.k); next.set(item.k, entry);
      if (old === entry || old && entry.text !== null && old.text === entry.text) continue;
      if (old?.item.t === 'text' && item.t === 'text' && item.text.startsWith(old.item.text) && item.live === old.item.live) { if (item.text.length > old.item.text.length) append.push([item.k, item.text.slice(old.item.text.length)]); }
      else set.push(item);
    }
    const status = this.status(), statusText = JSON.stringify(status), reordered = order.length !== this.order.length || order.some((k, i) => k !== this.order[i]);
    this.sent = next; this.order = order;
    if (!set.length && !append.length && !reordered && statusText === this.lastStatus) return;
    const patch = { ev: 'view', session: this.id, ...(set.length ? { set } : {}), ...(append.length ? { append } : {}), ...(reordered ? { order } : {}), ...(statusText === this.lastStatus ? {} : { status }) };
    this.lastStatus = statusText;
    for (const phone of this.phones) phone.push(patch);
  }
  busy() { return this.mode === 'live' && (this.turn !== null || ['running', 'waiting_permission', 'waiting_input'].includes(this.runtime?.activity)); }
  // When the prompt cache runs out: its lifetime counts from the last request.
  cache() {
    let reply = -1, asked = null, tokens = 0, ttl = null, compacted = false;
    for (let i = this.messages.length - 1; i >= 0; i--) { const m = this.messages[i];
      if (reply < 0 && m.subtype === 'compact_boundary') compacted = true;
      if (m.parent || m.type === 'system') continue;
      const u = m.message.usage;
      if (reply < 0 && m.type === 'assistant' && u && u.input + u.cacheRead + u.cacheWrite > 0) { reply = i; tokens = u.input + u.cacheRead + u.cacheWrite; const id = m.message.id; while (i > 0 && this.messages[i - 1].message?.id === id) i--; }
      if (reply >= 0 && m.type === 'assistant' && u) ttl ??= u.write1h ? 3600e3 : u.write5m ? 300e3 : null;
      if (reply >= 0 && asked === null && this.messages[i - 1]?.type === 'user') asked = Date.parse(this.messages[i - 1].at);
      if (ttl !== null && asked !== null) break;
    }
    return reply < 0 || ttl === null ? null : { ttl, from: asked ?? Date.parse(this.messages[reply].at), tokens, ...(compacted ? { compacted } : {}) };
  }
  status() {
    const r = this.runtime, usage = r?.usage, features = this.options.features, model = this.options.models.find(m => m.resolved === r?.model || m.value === r?.model), busy = this.busy();
    const limit = usage?.contextWindowTokens ? usage.contextWindowTokens - 33000 : null; // What the panel counts against: room for the answer and for compacting is set aside.
    return {
      mode: this.mode, busy, activity: r?.activity ?? null, turnStartedAt: this.turn === null ? null : this.turn + this.waited, thinking: this.thinking ? { tokens: this.thinking.tokens } : null,
      compacting: this.compacting === true, retry: this.retry, limit: presentLimit(this.limit), backgroundTasks: r?.backgroundTasks ?? 0,
      model: r?.model ?? null, modelName: model?.name ?? r?.model ?? null, effort: r?.effort ?? null, efforts: model?.efforts ?? [], models: this.options.models.map(({ value, name, description }) => ({ value, name, description, current: value === model?.value })),
      permissionMode: r?.permissionMode ?? null, autoMode: this.options.models.some(m => m.autoMode),
      context: limit > 0 ? { used: usage.usedTokens, percent: Math.min(100, usage.usedTokens * 100 / limit), window: usage.contextWindowTokens, windowPercent: usage.usedPercent } : null, cache: this.cache(),
      queue: [...this.queue.values()].filter(q => q.state === 'queued').map(q => ({ uuid: q.uuid, text: q.content.map(b => b.text ?? '').join('\n').slice(0, 4000), images: q.content.filter(b => b.type === 'image').length })),
      queueActions: features.includes('lifecycle_idle_v1') && features.includes('interrupt_send_now_v1'),
      permissions: [...this.permissions.values()].map(p => presentPermission(p, { autoMode: model?.autoMode === true })), canAct: Boolean(this.act), ...this.extra(r),
    };
  }
  // What can be typed after a slash. Claude also lists commands meant for its
  // own servers and removed ones; clearing would end the session being watched.
  commands() {
    const own = this.options.commands.some(c => c.builtin !== undefined);
    return this.options.commands.filter(c => !c.name.startsWith('__') && !NOT_FOR_PHONES.has(c.name) && !/^\(removed\)/i.test(c.description))
      .map(({ name, description, hint, builtin }) => ({ name, description, hint, ...(own ? { builtin: builtin === true } : {}) })).sort((a, b) => a.name.localeCompare(b.name));
  }
  async older(cursor) {
    if (!cursor || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0 || cursor.want !== null && typeof cursor.want !== 'string' || !this.file) throw new Error('没有更早的内容。');
    const page = await this.readPageImpl(this.file, { cursor: { offset: cursor.offset, want: cursor.want } });
    for (const m of this.messages) { const end = taskEnding(m); if (end) this.ended.set(...end); } // An older command may have ended on a page that is here already.
    return { items: presentMessages(page.messages, { busy: false, waitingFor: null, task: id => this.taskState(id) }), cursor: page.cursor };
  }
  // The whole input or output of a tool call that was shortened in the list.
  detail(key) { return fullText(this.messages, key); }
}
