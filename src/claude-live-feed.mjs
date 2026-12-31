// What a remote viewer needs to join a running session: the messages of the
// last turns, the block being written right now, open permission requests and
// queued prompts. Finished conversation text is read from the transcript; this
// only covers what the transcript does not have yet. Bounded, and large
// payloads are cut, so an idle viewer costs almost nothing.
const MAX_TEXT = 200000;
const cut = text => text.length > MAX_TEXT ? { text: text.slice(0, MAX_TEXT), omitted: text.length - MAX_TEXT } : { text };
const clip = text => { const c = cut(text); return c.omitted ? `${c.text}\n… (${c.omitted} more characters)` : c.text; };

function slimBlock(block, shown = false) {
  if (!block || typeof block !== 'object') return block;
  if (block.type === 'text') return { type: 'text', text: clip(String(block.text ?? '')) };
  if (block.type === 'thinking') return { type: 'thinking', ...(shown ? { shown: true } : {}) };
  if (block.type === 'image' || block.type === 'document') return { type: block.type, mediaType: block.source?.media_type ?? null, name: block.title ?? null };
  if (block.type === 'tool_result') return { type: 'tool_result', tool_use_id: block.tool_use_id, is_error: block.is_error === true,
    content: typeof block.content === 'string' ? clip(block.content) : Array.isArray(block.content) ? block.content.map(b => slimBlock(b)) : null };
  return block;
}
function slimResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return typeof result === 'string' ? clip(result) : null;
  const kept = {};
  for (const [key, value] of Object.entries(result)) {
    if (['originalFile', 'content', 'base64', 'file', 'task', 'results'].includes(key)) continue;
    kept[key] = typeof value === 'string' ? clip(value) : value;
  }
  return JSON.stringify(kept).length > 2 * MAX_TEXT ? null : kept;
}
// The same shape for a stream message and for a transcript line.
export function slimMessage(message) {
  const content = message.message?.content, shown = ['summarized', 'highlights'].includes(message.thinking_display ?? message.thinkingDisplay);
  const result = message.tool_use_result ?? message.toolUseResult, thinkingMs = message.thinking_duration_ms ?? message.thinkingDurationMs;
  return { type: message.type, uuid: message.uuid, parent: message.parent_tool_use_id ?? null, at: message.timestamp ?? null,
    ...(message.isReplay ? { replay: true } : {}), ...(message.isSynthetic ? { synthetic: true } : {}), ...(message.isMeta ? { meta: true } : {}),
    ...(message.isCompactSummary ? { summary: true } : {}), ...(message.origin?.kind ? { origin: message.origin.kind } : {}), ...(message.error ? { error: String(message.error) } : {}),
    ...(message.isApiErrorMessage || message.message?.model === '<synthetic>' && message.error ? { apiError: true } : {}), ...(Number.isFinite(thinkingMs) ? { thinkingMs } : {}), ...(result === undefined ? {} : { result: slimResult(result) }),
    message: { role: message.message?.role, id: message.message?.id, model: message.message?.model, usage: message.message?.usage ? slimUsage(message.message.usage) : undefined,
      content: typeof content === 'string' ? clip(content) : Array.isArray(content) ? content.map(block => slimBlock(block, shown)) : [] } };
}
function slimUsage(usage) {
  return { input: usage.input_tokens ?? 0, cacheRead: usage.cache_read_input_tokens ?? 0, cacheWrite: usage.cache_creation_input_tokens ?? 0, output: usage.output_tokens ?? 0,
    write1h: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0, write5m: usage.cache_creation?.ephemeral_5m_input_tokens ?? 0,
    thinking: usage.output_tokens_details?.thinking_tokens ?? null };
}
const SYSTEM = new Set(['compact_boundary', 'status', 'task_started', 'task_notification', 'task_updated', 'task_progress', 'api_retry', 'api_error', 'local_command',
  'informational', 'thinking_tokens', 'permission_denied', 'permission_check_status', 'model_fallback', 'background_tasks_changed']);

export class LiveFeed {
  constructor({ maxEntries = 500, maxBytes = 3 * 1024 * 1024, now = Date.now } = {}) {
    Object.assign(this, { maxEntries, maxBytes, now });
    this.sequence = 0; this.entries = []; this.bytes = 0; this.listeners = new Set();
    this.partials = new Map(); this.permissions = new Map(); this.queue = new Map();
    this.models = []; this.commands = []; this.features = []; this.turnStartedAt = null; this.thinkingTokens = null; this.current = null; this.tasks = [];
  }
  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit(kind, data, keep = true) {
    const event = { seq: ++this.sequence, at: this.now(), kind, ...data };
    if (keep) {
      const size = JSON.stringify(event).length;
      this.entries.push({ event, size }); this.bytes += size;
      while (this.entries.length > this.maxEntries || this.bytes > this.maxBytes && this.entries.length > 1) this.bytes -= this.entries.shift().size;
    }
    for (const listener of this.listeners) listener(event);
  }
  snapshot() {
    return { seq: this.sequence, at: this.now(), events: this.entries.map(e => e.event), partials: [...this.partials.values()], permissions: [...this.permissions.values()],
      queue: [...this.queue.values()], models: this.models, commands: this.commands, features: this.features, turnStartedAt: this.turnStartedAt, thinkingTokens: this.thinkingTokens, tasks: this.tasks };
  }
  // A prompt or a control answer on its way to Claude, from the editor or from us.
  host(message) {
    if (message.type === 'user' && message.message?.role === 'user' && message.uuid && !message.parent_tool_use_id) {
      const entry = { uuid: message.uuid, content: slimMessage(message).message.content, at: this.now(), state: 'sent' };
      this.queue.set(message.uuid, entry);
      while (this.queue.size > 100) this.queue.delete(this.queue.keys().next().value);
      this.emit('queue', { entry }, false);
    }
    if (message.type === 'control_response') this.settlePermission(message.response?.request_id);
  }
  settlePermission(id) { if (this.permissions.delete(id)) this.emit('permission-closed', { id }, false); }
  child(message) {
    if (message.type === 'control_response') {
      const value = message.response?.response;
      if (Array.isArray(value?.models)) {
        this.models = value.models.slice(0, 40).map(m => ({ value: m.value, name: m.displayName, description: m.description, resolved: m.resolvedModel,
          efforts: m.supportsEffort && Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels : [], autoMode: m.supportsAutoMode === true }));
        this.commands = (Array.isArray(value.commands) ? value.commands : []).slice(0, 400).map(c => ({ name: c.name, description: String(c.description || '').slice(0, 200), hint: String(c.argumentHint || '').slice(0, 100), builtin: c.builtin === true }));
        this.emit('options', { models: this.models, commands: this.commands }, false);
      }
      if (this.permissions.has(message.response?.request_id)) this.settlePermission(message.response.request_id);
      return;
    }
    if (message.type === 'control_request' && message.request?.subtype === 'can_use_tool') {
      const r = message.request, entry = { id: message.request_id, at: this.now(), tool: r.tool_name, displayName: r.display_name ?? null, description: r.description ?? null,
        input: r.input ?? {}, suggestions: Array.isArray(r.permission_suggestions) ? r.permission_suggestions : [], blockedPath: r.blocked_path ?? null,
        reason: r.decision_reason ?? null, toolUseId: r.tool_use_id ?? null, agentId: r.agent_id ?? null, noAlways: r.suppress_always_allow_rule === true };
      this.permissions.set(entry.id, entry); this.emit('permission', { entry }, false); return;
    }
    if (message.type === 'control_cancel_request') return this.settlePermission(message.request_id);
    if (message.type === 'command_lifecycle') return this.lifecycle(message);
    if (message.type === 'stream_event') return this.stream(message);
    if (message.type === 'user' || message.type === 'assistant') {
      if (message.type === 'user' && message.isReplay && message.uuid) {
        this.dequeue(message.uuid);
        // Without a time it was merged into the prompt that follows, which repeats its text.
        if (!message.timestamp) return;
      }
      const slim = slimMessage(message);
      slim.at ??= new Date(this.now()).toISOString();
      return this.emit('message', { message: slim });
    }
    if (message.type === 'result') {
      this.turnStartedAt = null; this.thinkingTokens = null; this.partials.clear();
      return this.emit('result', { subtype: message.subtype, isError: message.is_error === true, durationMs: message.duration_ms ?? null,
        text: message.is_error && typeof message.result === 'string' ? clip(message.result) : null });
    }
    if (message.type === 'rate_limit_event') return this.emit('rate-limit', { info: message.rate_limit_info ?? null });
    if (message.type === 'system' && message.subtype === 'init') {
      this.features = Array.isArray(message.capabilities) ? message.capabilities.filter(c => typeof c === 'string') : [];
      return this.emit('init', { model: message.model ?? null, permissionMode: message.permissionMode ?? null, features: this.features });
    }
    if (message.type === 'system' && SYSTEM.has(message.subtype)) {
      if (message.subtype === 'thinking_tokens') this.thinkingTokens = message.estimated_tokens ?? null;
      // Which background tasks run right now; a long one outlives the event that started it.
      if (message.subtype === 'background_tasks_changed') this.tasks = (Array.isArray(message.tasks) ? message.tasks : []).slice(0, 200).map(t => t.task_id);
      const { type, subtype, session_id, uuid, written_at, ...rest } = message;
      const small = JSON.stringify(rest);
      return this.emit('system', { subtype, uuid, ...(small.length > 20000 ? {} : { data: rest }) }, subtype !== 'thinking_tokens');
    }
  }
  dequeue(uuid) { if (this.queue.delete(uuid)) this.emit('dequeue', { uuid }, false); }
  lifecycle(message) {
    const uuid = message.command_uuid, entry = this.queue.get(uuid);
    if (message.state === 'queued' && entry) { entry.state = 'queued'; this.emit('queue', { entry }, false); }
    if (message.state === 'started') { 
      this.turnStartedAt ??= this.now(); this.dequeue(uuid); this.emit('turn', { startedAt: this.turnStartedAt }, false);
      // Claude repeats a prompt only with its first answer. Until then this stands in for it.
      if (entry) this.emit('message', { message: { type: 'user', uuid, parent: null, at: new Date(entry.at).toISOString(), provisional: true, message: { role: 'user', content: entry.content } } });
    }
    if (['completed', 'cancelled', 'discarded', 'refused'].includes(message.state)) this.dequeue(uuid);
    this.emit('lifecycle', { uuid, state: message.state });
  }
  stream(message) {
    const event = message.event, parent = message.parent_tool_use_id ?? null, scope = parent || 'main';
    if (event?.type === 'message_start') {
      this.turnStartedAt ??= this.now();
      if (!parent) this.current = event.message?.id ?? null;
      return this.emit('message-start', { parent, id: event.message?.id, model: event.message?.model, usage: event.message?.usage ? slimUsage(event.message.usage) : null });
    }
    if (event?.type === 'message_delta') return event.usage ? this.emit('usage', { parent, usage: slimUsage(event.usage) }, false) : undefined;
    const key = `${scope}:${event?.index}`;
    if (event?.type === 'content_block_start') {
      const block = event.content_block || {};
      const partial = { key, parent, id: message.api_message_id ?? this.current, index: event.index, type: block.type === 'redacted_thinking' ? 'thinking' : block.type,
        ...(block.type === 'tool_use' ? { toolId: block.id, name: block.name } : {}), text: block.type === 'text' ? String(block.text || '') : '', at: this.now() };
      if (partial.type === 'thinking') this.thinkingTokens = null;
      this.partials.set(key, partial); return this.emit('block', { partial: { ...partial } }, false);
    }
    const partial = this.partials.get(key);
    if (!partial) return;
    if (event.type === 'content_block_delta') {
      const text = event.delta?.type === 'text_delta' ? event.delta.text : event.delta?.type === 'input_json_delta' ? event.delta.partial_json : null;
      if (text && partial.text.length < MAX_TEXT) { partial.text += text; this.emit('delta', { key, text }, false); }
    } else if (event.type === 'content_block_stop') { this.partials.delete(key); this.emit('block-end', { key }, false); }
  }
}
