// Antigravity (the 2.x desktop app) joins Plexus through what its own language
// server offers. Nothing goes into Antigravity except the Plexus MCP server
// (antigravity-setup.mjs).
// - The running server writes its port and CSRF token to
//   ~/.gemini/antigravity/daemon/hub_<port>.json (older files stay behind, so
//   the one whose process is alive counts). Its documented ConversationService
//   lists conversations with their run state; a project's folder is in
//   ~/.gemini/config/projects/<id>.json.
// - SendAgentMessage, what `agentapi send-message` calls, hands a conversation
//   a message: an idle one starts a turn at once, a working one reads it after
//   its current step. It arrives as a system message, so the Plexus envelope
//   names the sender.
// - The transcript records the tokens of every model call; the last one is the
//   context in use.
// - Each MCP tools/call carries _meta["antigravity.google/conversation_id"],
//   set by Antigravity itself, naming the calling conversation.
import { mkdir, open, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { messageEnvelope } from './address.mjs';
import { applyMessageAffixes, PROMPT_DEFAULTS } from '../public/prompt-templates.mjs';
import { containsDirectory } from './directory-service.mjs';
import { readAccessPolicy } from './access-policy.mjs';

export const ANTIGRAVITY_PREFIX = PROMPT_DEFAULTS.messages.opencode.prefix;
export const META_CONVERSATION = 'antigravity.google/conversation_id';
const CONVERSATIONS = 'product.v1.ConversationService', LANGUAGE_SERVER = 'exa.language_server_pb.LanguageServerService';
const ID = /^[A-Za-z0-9_-]{8,128}$/, LIST_MS = 4000, PROJECTS_MS = 30000, HUB_MS = 5000, HUB_OFFLINE_MS = 15000, TAIL_BYTES = 512 * 1024, PAGES = 5;
// Listing every conversation costs Antigravity over a second per hundred, so
// the full list is read every five minutes; in between, the twenty most
// recently changed ones (new and working conversations are always among them).
const FULL_LIST_MS = 5 * 60000, RECENT = 20;
// A usage reading that could not ask Antigravity for its context window is
// tried again after a minute even if the transcript has not changed.
const PARTIAL_USAGE_MS = 60000, MODELS_MS = 10 * 60000;
// Windows limits a command line to 32 767 characters; longer messages need the RPC.
const CLI_LIMIT = 30000;

// Messages arrive as system messages; the prefix says what they are.
export function antigravityDeliveryText(record) {
  const affixes = record.messageAffixes?.prefix || record.messageAffixes?.suffix ? record.messageAffixes : { prefix: ANTIGRAVITY_PREFIX, suffix: '' };
  return applyMessageAffixes(messageEnvelope(record.from, record.text, record.id), affixes);
}
export function antigravityHome(home = homedir()) { return join(home, '.gemini', 'antigravity'); }
// file:///e%3A/Projects/x → e:\Projects\x
export function uriPath(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('file://')) return null;
  let path;
  try { path = decodeURIComponent(new URL(uri).pathname); } catch { return null; }
  if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1);
  // Antigravity writes drive letters in lower case.
  return path ? resolve(path).replace(/^[a-z]:/, drive => drive.toUpperCase()) : null;
}
export function projectFolder(project) {
  for (const resource of Array.isArray(project?.projectResources?.resources) ? project.projectResources.resources : []) {
    const path = uriPath(resource?.folderUri) || uriPath(resource?.gitFolder?.folderUri);
    if (path) return path;
  }
  return null;
}
const activityOf = runState => runState === 'RUN_STATE_RUNNING' || runState === 'RUN_STATE_CANCELLING' ? 'running' : 'idle';
const conversationName = conversation => {
  const line = String(conversation?.annotations?.title || conversation?.state?.summary || '').replace(/\s+/g, ' ').trim();
  return line ? (line.length > 40 ? line.slice(0, 40) + '…' : line) : null;
};
const processAlive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const count = value => Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.round(Number(value)) : 0;
const MODEL_CALL = '"type":"PLANNER_RESPONSE"';
// The newest model response in the transcript (its tail is enough).
async function lastModelCall(file, size) {
  let text = '';
  const handle = await open(file, 'r');
  try {
    const length = Math.min(size, TAIL_BYTES), buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    text = buffer.toString('utf8');
    if (length < size) text = text.slice(text.indexOf('\n') + 1);
  } finally { await handle.close(); }
  for (const line of text.split('\n').reverse()) {
    if (!line.includes(MODEL_CALL)) continue;
    let step;
    try { step = JSON.parse(line); } catch { continue; }
    if (step.type !== 'PLANNER_RESPONSE') continue;
    return { model: typeof step.model === 'string' ? step.model : null, tokens: count(step.input_tokens) + count(step.cache_read_tokens) || null,
      outputTokens: Number.isFinite(Number(step.output_tokens)) ? count(step.output_tokens) : null, at: step.created_at || null };
  }
  return null;
}
async function countModelCalls(file) {
  const text = await readFile(file, 'utf8');
  let found = 0;
  for (let at = text.indexOf(MODEL_CALL); at >= 0; at = text.indexOf(MODEL_CALL, at + MODEL_CALL.length)) found++;
  return found;
}

export class AntigravityBridge {
  constructor({ root, home = homedir(), fetch = globalThis.fetch, alive = processAlive, now = Date.now, agentapi = null, onChange = () => {} } = {}) {
    this.root = root; this.home = home; this.fetch = fetch; this.alive = alive; this.now = now; this.onChange = onChange;
    this.agentapiPath = agentapi || join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Programs', 'Antigravity', 'resources', 'bin', 'language_server.exe');
    this.file = join(root, '.plexus', 'antigravity', 'sessions.json');
    this.hubCache = null; this.listCache = null; this.fullList = null; this.projectCache = null; this.usageCache = new Map(); this.generations = new Map(); this.snapshot = null; this.signature = '';
  }

  // Discovery asks for every project directory at once; while one reading is
  // under way, later callers share it instead of starting their own.
  shared(name, work) {
    this.pending ||= new Map();
    if (this.pending.has(name)) return this.pending.get(name);
    const promise = work().finally(() => this.pending.delete(name));
    this.pending.set(name, promise);
    return promise;
  }

  // ——— The running language server ———
  async hub() {
    // Not running: its old files stay behind, so they are looked at less often.
    if (this.hubCache && this.now() - this.hubCache.at < (this.hubCache.value ? HUB_MS : HUB_OFFLINE_MS)) return this.hubCache.value;
    return this.shared('hub', () => this.readHub());
  }
  async readHub() {
    const folder = join(antigravityHome(this.home), 'daemon'), found = [];
    let names = [];
    try { names = await readdir(folder); } catch { /* Antigravity was never started. */ }
    for (const name of names) {
      if (!/^hub_\d+\.json$/.test(name)) continue;
      try {
        const file = join(folder, name), data = JSON.parse(await readFile(file, 'utf8'));
        if (Number.isInteger(data.pid) && Number.isInteger(data.httpPort) && typeof data.csrfToken === 'string' && this.alive(data.pid))
          found.push({ address: `127.0.0.1:${data.httpPort}`, token: data.csrfToken, pid: data.pid, mtime: (await stat(file)).mtimeMs });
      } catch { /* A file being rewritten is read next time. */ }
    }
    const value = found.sort((a, b) => b.mtime - a.mtime)[0] || null;
    this.hubCache = { at: this.now(), value };
    return value;
  }
  async call(service, method, body = {}, timeoutMs = 8000) {
    const hub = await this.hub();
    if (!hub) throw Object.assign(new Error('Antigravity 没有运行。'), { offline: true });
    let response;
    try {
      response = await this.fetch(`http://${hub.address}/${service}/${method}`, { method: 'POST', signal: AbortSignal.timeout(timeoutMs),
        headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': hub.token }, body: JSON.stringify(body) });
    } catch (error) {
      this.hubCache = null;
      throw Object.assign(new Error('连接不上 Antigravity：' + (error.cause?.code || error.message)), { offline: true });
    }
    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { /* reported below */ }
    if (!response.ok) throw Object.assign(new Error(data.message || `Antigravity 返回 ${response.status}`), { status: response.status, code: data.code });
    return data;
  }

  // ——— Conversations ———
  async projects() {
    if (this.projectCache && this.now() - this.projectCache.at < PROJECTS_MS) return this.projectCache.value;
    return this.shared('projects', () => this.readProjects());
  }
  async readProjects() {
    const folder = join(this.home, '.gemini', 'config', 'projects'), value = new Map();
    let names = [];
    try { names = await readdir(folder); } catch { /* no projects yet */ }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try { const project = JSON.parse(await readFile(join(folder, name), 'utf8')); const path = projectFolder(project); if (project.id && path) value.set(project.id, path); } catch { /* skip */ }
    }
    this.projectCache = { at: this.now(), value };
    return value;
  }
  record(conversation, projects) {
    const id = conversation?.id;
    const cwd = projects.get(conversation?.metadata?.projectId);
    if (!ID.test(id || '') || !cwd) return null;
    return { id, name: conversationName(conversation), cwd, activity: activityOf(conversation.state?.runState),
      updatedAt: conversation.state?.updateTime || conversation.metadata?.createTime || null };
  }
  session(record, live) {
    return { client: 'antigravity', id: record.id, name: record.name || 'Antigravity 会话', cwd: record.cwd,
      status: live ? record.activity : 'offline', live, updatedAt: record.updatedAt, ...(live ? { nativeActivity: record.activity } : {}), entrypoint: 'antigravity' };
  }
  // Live list from the running app; the last one seen while it is closed.
  async conversations() {
    if (this.listCache && this.now() - this.listCache.at < LIST_MS) return this.listCache.value;
    return this.shared('conversations', () => this.readConversations());
  }
  async readConversations() {
    let value;
    try {
      const projects = await this.projects(), full = !this.fullList || this.now() - this.fullList.at >= FULL_LIST_MS;
      const found = new Map();
      let pageToken = '';
      for (let page = 0; page < (full ? PAGES : 1); page++) {
        const data = await this.call(CONVERSATIONS, 'ListConversations', { pageSize: full ? 100 : RECENT, ...(pageToken ? { pageToken } : {}) });
        for (const conversation of data.conversations || []) { const record = this.record(conversation, projects); if (record) found.set(record.id, record); }
        pageToken = data.nextPageToken || '';
        if (!pageToken) break;
      }
      // Between full reads, the recent ones update the last full list.
      if (full) this.fullList = { at: this.now(), records: found };
      else for (const [id, record] of found) this.fullList.records.set(id, record);
      const records = [...this.fullList.records.values()].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      value = { live: true, records };
      void this.remember(records);
    } catch (error) {
      if (!error.offline) throw error;
      value = { live: false, records: await this.remembered() };
    }
    this.listCache = { at: this.now(), value };
    return value;
  }
  async remembered() {
    if (this.snapshot) return this.snapshot;
    try { const data = JSON.parse(await readFile(this.file, 'utf8')); this.snapshot = (data.sessions || []).filter(r => ID.test(r?.id || '') && typeof r.cwd === 'string').map(r => ({ ...r, activity: 'idle' })); }
    catch { this.snapshot = []; }
    return this.snapshot;
  }
  async remember(records) {
    const kept = records.map(({ id, name, cwd, updatedAt }) => ({ id, name, cwd, updatedAt }));
    const signature = JSON.stringify(records.map(r => [r.id, r.name, r.cwd, r.activity]));
    this.snapshot = kept.map(r => ({ ...r, activity: 'idle' }));
    if (signature === this.signature) return;
    const first = !this.signature; this.signature = signature;
    if (!first) this.onChange();
    try {
      await mkdir(join(this.root, '.plexus', 'antigravity'), { recursive: true });
      const temporary = this.file + '.' + process.pid + '.tmp';
      await writeFile(temporary, JSON.stringify({ version: 1, sessions: kept }, null, 1));
      await rename(temporary, this.file);
    } catch { /* The snapshot only helps while Antigravity is closed. */ }
  }
  async list({ directory, recursive = false }) {
    const { live, records } = await this.conversations(), access = await readAccessPolicy();
    return { sessions: records.filter(r => containsDirectory(r.cwd, directory, recursive) && access.permits(r.cwd)).map(r => this.session(r, live)), warnings: [] };
  }
  async find(id) {
    if (!ID.test(id || '')) return null;
    try {
      const conversation = await this.call(CONVERSATIONS, 'GetConversation', { conversationId: id });
      const record = this.record(conversation, await this.projects());
      return record ? this.session(record, true) : null;
    } catch (error) {
      if (!error.offline) return null;
      const record = (await this.remembered()).find(r => r.id === id);
      return record ? this.session(record, false) : null;
    }
  }
  async status(id) {
    const session = await this.find(id);
    return { client: 'antigravity', sessionId: id, connected: Boolean(session?.live), activity: session?.live ? session.nativeActivity : 'offline',
      observedAt: new Date(this.now()).toISOString(), instanceId: 'antigravity', capabilities: { automaticMaintenance: false, sendMessage: true },
      maintenanceNote: 'Antigravity 自己管理上下文；Plexus 只显示用量，不接管维护。', usage: session ? await this.usage(id) : null };
  }

  // ——— Context in use ———
  // Antigravity's own accounting, as it decides when to compact: before each
  // model call it records the estimated tokens in use and the conversation's
  // limit. The transcript (read only when it changed) supplies the model name
  // and, if Antigravity cannot be asked, the last call's tokens without a limit.
  async usage(id) {
    const file = join(antigravityHome(this.home), 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
    let info;
    try { info = await stat(file); } catch { return null; }
    const cached = this.usageCache.get(id);
    if (cached && cached.size === info.size && cached.mtime === info.mtimeMs && (cached.complete || this.now() - cached.at < PARTIAL_USAGE_MS)) return cached.value;
    const step = await lastModelCall(file, info.size);
    let window = null;
    try { window = await this.contextWindow(id, file); } catch { /* closed, or a later Antigravity changed the method */ }
    let value = null;
    if (window) value = { client: 'antigravity', sessionId: id, source: 'antigravity-context-window', available: true, model: step?.model || window.model || null,
      usedTokens: window.used, contextWindowTokens: window.max, usedPercent: Math.round(window.used * 1000 / window.max) / 10, outputTokens: step?.outputTokens ?? null, measuredAt: step?.at || null };
    else if (step?.tokens) value = { client: 'antigravity', sessionId: id, source: 'antigravity-transcript', available: true, model: step.model,
      usedTokens: step.tokens, contextWindowTokens: null, usedPercent: null, outputTokens: step.outputTokens, measuredAt: step.at };
    this.usageCache.set(id, { size: info.size, mtime: info.mtimeMs, at: this.now(), complete: Boolean(window), value });
    return value;
  }
  // Model calls name their model by an internal code; the model list maps the
  // current ones to their names (a retired model stays unnamed).
  async modelName(code) {
    if (typeof code !== 'string' || !code) return null;
    if (!this.models || this.now() - this.models.at > MODELS_MS) {
      const names = new Map();
      try { for (const c of (await this.call(LANGUAGE_SERVER, 'GetCascadeModelConfigData', {})).clientModelConfigs || []) if (c?.modelOrAlias?.model && c.modelId) names.set(c.modelOrAlias.model, c.modelId); }
      catch { /* names are optional */ }
      this.models = { at: this.now(), names };
    }
    return this.models.names.get(code) || (code.startsWith('MODEL_PLACEHOLDER') ? null : code);
  }
  // The last model call's context window. The method lists one entry per model
  // call from an offset; Plexus asks for the newest only. The first time, the
  // number of model responses in the transcript is a close guess of the count,
  // and the offset steps back until an entry comes back.
  async contextWindow(id, file) {
    let offset = this.generations.has(id) ? this.generations.get(id) : await countModelCalls(file);
    offset = Math.max(0, offset - 1);
    for (let back = 1, tries = 0; tries < 16; tries++, back *= 2) {
      const data = await this.call(LANGUAGE_SERVER, 'GetCascadeTrajectoryGeneratorMetadata', { cascadeId: id, includeMessages: false, generatorMetadataOffset: offset }, 15000);
      const list = Array.isArray(data.generatorMetadata) ? data.generatorMetadata : [];
      if (list.length) {
        this.generations.set(id, offset + list.length);
        for (const entry of list.reverse()) {
          const window = entry?.chatModel?.chatStartMetadata?.contextWindowMetadata;
          if (count(window?.maxContextTokens) > 0) return { used: count(window.estimatedTokensUsed), max: count(window.maxContextTokens), model: await this.modelName(entry.chatModel?.model) };
        }
        return null;
      }
      if (offset === 0) return null;
      offset = Math.max(0, offset - back);
    }
    return null;
  }

  // ——— Messages ———
  async deliver(id, text) {
    try { await this.call(LANGUAGE_SERVER, 'SendAgentMessage', { recipient: id, content: text }); return; }
    catch (error) {
      // A later Antigravity may move the method; its own command line still works.
      if (error.offline || ![404, 501].includes(error.status) && error.code !== 'unimplemented' || text.length > CLI_LIMIT) throw error;
    }
    const hub = await this.hub();
    await new Promise((resolve, reject) => execFile(this.agentapiPath, ['agentapi', 'send-message', id, text], { windowsHide: true, timeout: 30000,
      env: { ...process.env, ANTIGRAVITY_LS_ADDRESS: hub.address, ANTIGRAVITY_CSRF_TOKEN: hub.token } },
    (error, stdout, stderr) => error ? reject(new Error(String(stderr || stdout || error.message).trim().slice(0, 300))) : resolve()));
  }
  async send({ targetId, text }) {
    let conversation;
    try { conversation = await this.call(CONVERSATIONS, 'GetConversation', { conversationId: targetId }); }
    catch (error) {
      if (error.offline) return { status: 'deferred', notSubmitted: true, detail: 'Antigravity 没有运行，消息已保留；打开 Antigravity 后自动送达。' };
      return { status: 'failed', transport: 'antigravity-message', error: '找不到这个 Antigravity 会话：' + error.message };
    }
    try { await this.deliver(targetId, text); }
    catch (error) {
      if (error.offline) return { status: 'deferred', notSubmitted: true, detail: 'Antigravity 没有运行，消息已保留；打开 Antigravity 后自动送达。' };
      throw error;
    }
    this.listCache = null;
    const working = activityOf(conversation.state?.runState) === 'running';
    return { status: 'submitted', transport: 'antigravity-message', targetId, submittedAt: new Date(this.now()).toISOString(),
      detail: working ? '已送入 Antigravity 会话，它会在当前步骤完成后读取。' : '已送入 Antigravity 会话并唤醒它。' };
  }
  // The conversation named by Antigravity in an MCP call's _meta.
  async caller(id) {
    if (!ID.test(id || '')) throw new Error('无法确认 Antigravity 会话身份：调用里没有会话编号。请在 Plexus 设置 → 连接 里接入 Antigravity，然后重试。');
    const session = await this.find(id);
    if (!session?.live) throw new Error('找不到发起调用的 Antigravity 会话，或它不属于任何 Antigravity 项目。Plexus 按项目文件夹管理会话，请在项目里的会话中使用。');
    return session;
  }
  // Refreshing restarts every MCP server of Antigravity, so it only follows a
  // change of the Plexus entry.
  async refreshMcpServers() {
    try { await this.call(LANGUAGE_SERVER, 'RefreshMcpServers', {}, 30000); return true; }
    catch { return false; }
  }
  // Turns the app to a conversation, for the Dynamic Island; bringing the
  // window to the front is left to the desktop app. False when Antigravity is
  // not running or does not know the conversation.
  async focus(id) {
    if (!ID.test(String(id || ''))) return false;
    try { await this.call(LANGUAGE_SERVER, 'SmartFocusConversation', { cascadeId: id }, 5000); return true; }
    catch { return false; }
  }

  adapter() {
    return { list: input => this.list(input), find: id => this.find(id), status: id => this.status(id), send: payload => this.send(payload) };
  }
}

export class AntigravityRuntime {
  constructor(id, bridge) { this.id = id; this.bridge = bridge; }
  status() { return this.bridge.status(this.id); }
  async context() { return { usage: (await this.status()).usage }; }
  close() {}
}
