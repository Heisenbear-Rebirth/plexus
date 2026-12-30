import { spawn } from 'node:child_process';
import { access, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join, posix, win32 } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { readAccessPolicy } from '../access-policy.mjs';

const USER_SESSION_SOURCES = new Set(['cli', 'vscode', 'exec', 'mcp', 'app', 'desktop']);
const MAX_SESSION_NAME_LENGTH = 120;

function homeDirectory(value) {
  return value || process.env.CODEX_HOME || join(homedir(), '.codex');
}

function adapterError(code, message, outcome = 'not_submitted') {
  return Object.assign(new Error(message), { code, outcome, retryable: false });
}

function plainDirectory(value) {
  const portable = value.replaceAll('\\', '/');
  if (/^\/\/\?\/UNC\//i.test(portable)) return `//${portable.slice(8)}`;
  return portable.startsWith('//?/') ? portable.slice(4) : portable;
}

function normalizeDirectory(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  value = plainDirectory(value);
  const windowsPath = /^[a-z]:[\\/]/i.test(value) || value.startsWith('//');
  const pathApi = windowsPath ? win32 : posix;
  let normalized = pathApi.normalize(value.replaceAll('\\', '/')).replaceAll('\\', '/');
  if (normalized.length > 1) normalized = normalized.replace(/\/+$/, '');
  return windowsPath || process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function matchesDirectory(cwd, directory, recursive) {
  if (directory == null) return true;
  const target = normalizeDirectory(directory);
  const candidate = normalizeDirectory(cwd);
  if (!target || !candidate) return false;
  return candidate === target || (recursive && candidate.startsWith(target.endsWith('/') ? target : `${target}/`));
}

function timestamp(row) {
  for (const [key, scale] of [['updated_at_ms', 1], ['updated_at', 1000], ['created_at_ms', 1], ['created_at', 1000]]) {
    if (row[key] == null) continue;
    const number = Number(row[key]);
    if (!Number.isFinite(number) || number <= 0) continue;
    const date = new Date(number * scale);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return null;
}

// Where the conversation was started (cli, vscode, exec, app…), or null for
// anything that is not a user conversation.
function sourceOf(row) {
  let source = row.source;
  if (typeof source === 'string') {
    try { source = JSON.parse(source); } catch { /* Legacy values are plain strings. */ }
  }
  return typeof source === 'string' && USER_SESSION_SOURCES.has(source) ? source : null;
}

function isUserSession(row) {
  if (typeof row.agent_role === 'string' && row.agent_role.trim()) return false;
  if (typeof row.agent_path === 'string' && row.agent_path.trim() && row.agent_path !== '/root') return false;
  if (row.thread_source != null && row.thread_source !== '' && row.thread_source !== 'user') return false;
  // Structured sources describe internal agents (including approval reviewers).
  // Missing provenance cannot establish that a database row is a user conversation.
  return sourceOf(row) !== null;
}

function sessionName(row) {
  if (typeof row.name === 'string' && row.name.trim()) {
    const name = row.name.trim().replace(/\s+/gu, ' ');
    const characters = Array.from(name);
    return characters.length > MAX_SESSION_NAME_LENGTH
      ? `${characters.slice(0, MAX_SESSION_NAME_LENGTH - 1).join('')}…` : name;
  }
  // Older databases may put the entire first input into title. Do not publish it.
  const title = typeof row.title === 'string' ? row.title.trim() : '';
  if (title && !/[\r\n]/.test(title) && Array.from(title).length <= MAX_SESSION_NAME_LENGTH) return title;
  return '未命名 Codex 会话';
}

function toSession(row) {
  const source = sourceOf(row);
  return {
    client: 'codex',
    id: String(row.id),
    name: sessionName(row),
    cwd: row.cwd ? plainDirectory(row.cwd) : null,
    status: 'unknown',
    live: false,
    updatedAt: timestamp(row),
    ...(source ? { entrypoint: source } : {}),
  };
}

// Discovery lists sessions every 15 s from a state database of tens of MB. While
// neither the database nor its WAL has changed, the previous listing is reused.
const listings = new Map();
async function databaseSignature(file) {
  return (await Promise.all([file, file + '-wal'].map(name => stat(name).then(info => `${info.size}:${info.mtimeMs}`, () => '-')))).join('/');
}

async function readSessions({ codexHome, id } = {}) {
  const policy = await readAccessPolicy();
  const warnings = [];
  let databases;
  try {
    databases = (await readdir(homeDirectory(codexHome), { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /^state_\d+\.sqlite$/.test(entry.name))
      .sort((a, b) => Number(b.name.match(/\d+/)[0]) - Number(a.name.match(/\d+/)[0]));
  } catch (error) {
    warnings.push(error.code === 'ENOENT' ? 'Codex history directory was not found.' : 'Codex history directory could not be read.');
    return { sessions: [], warnings };
  }
  if (databases.length === 0) return { sessions: [], warnings: ['No Codex history database was found.'] };

  // A newer schema replaces older state databases. Do not merge stale generations.
  for (const entry of databases) {
    const file = join(homeDirectory(codexHome), entry.name);
    const signature = id == null ? `${policy.denied.join('\n')}|${await databaseSignature(file)}` : null;
    const cached = signature && listings.get(file);
    if (cached?.signature === signature) return { sessions: cached.sessions, warnings: [...warnings, ...cached.warnings] };
    let database;
    try {
      database = new DatabaseSync(file, { readOnly: true });
      database.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 1000;');
      const columns = new Set(database.prepare('PRAGMA table_info(threads)').all().map((column) => column.name));
      if (!columns.has('id') || !columns.has('cwd')) {
        warnings.push(`Unsupported Codex history schema in ${entry.name}.`);
        continue;
      }
      // Never SELECT *: these tables also contain prompts, previews and history paths.
      // History never says whether a conversation is running; that is shown per
      // session from its runtime or record file, not as a page-wide warning.
      const found = columns.has('source') ? []
        : [`Codex history schema in ${entry.name} cannot identify user conversations; unverified rows are hidden.`];
      const selected = ['id', 'name', 'title', 'cwd', 'updated_at_ms', 'updated_at', 'created_at_ms', 'created_at', 'source', 'thread_source', 'agent_role', 'agent_path']
        .filter((column) => columns.has(column));
      database.function('plexus_directory_allowed', { deterministic: true }, cwd => policy.permits(plainDirectory(cwd || '')) ? 1 : 0);
      const statement = database.prepare(`SELECT ${selected.map((column) => `"${column}"`).join(', ')} FROM threads WHERE plexus_directory_allowed(cwd)=1${id == null ? '' : ' AND id = ?'}`);
      const rows = id == null ? statement.all() : statement.all(id);
      const sessions = rows.filter((row) => policy.permits(plainDirectory(row.cwd || '')) && typeof row.id === 'string' && row.id && isUserSession(row)).map(toSession);
      if (signature) listings.set(file, { signature, sessions, warnings: found });
      return { sessions, warnings: [...warnings, ...found] };
    } catch {
      warnings.push(`Codex history database ${entry.name} could not be read.`);
    } finally {
      database?.close();
    }
  }
  return { sessions: [], warnings };
}

// Directory scans run in parallel; concurrent ones share one database read.
const sessionReads = new Map();
function sharedSessions(codexHome) {
  const key = homeDirectory(codexHome);
  if (!sessionReads.has(key)) sessionReads.set(key, readSessions({ codexHome }).finally(() => sessionReads.delete(key)));
  return sessionReads.get(key);
}

export async function listCodexSessions({ directory, recursive = false, codexHome } = {}) {
  if (directory != null) (await readAccessPolicy()).assert(directory, recursive);
  if (directory != null && (typeof directory !== 'string' || !directory.trim())) {
    throw adapterError('CODEX_INVALID_DIRECTORY', 'A non-empty directory is required.');
  }
  const result = await sharedSessions(codexHome);
  return {
    ...result,
    sessions: result.sessions.filter((session) => matchesDirectory(session.cwd, directory, recursive))
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '') || a.id.localeCompare(b.id)),
  };
}

export async function findCodexSession(id, { codexHome } = {}) {
  if (typeof id !== 'string' || !id.trim()) return null;
  const { sessions } = await readSessions({ codexHome, id: id.trim() });
  return sessions[0] || null;
}

// The Codex CLI, the VS Code extension and the Desktop app share the queue in
// CODEX_HOME. Whichever app-server has the thread loaded takes a queued message
// within seconds (idle) or after its current turn; an unloaded thread takes it
// when it is next opened. Verified 2026-12-01 with CLI 0.164.
const QUEUED = /Queued message ([0-9a-f-]{36}) for thread/i;
// The text is one command-line argument; Windows limits the whole line to
// 32,767 UTF-16 units, and quoting can double some characters.
export const MAX_CODEX_QUEUE_CHARS = 24000;
let resolvedCodex, missingUntil = 0;
async function firstExisting(paths) {
  for (const candidate of paths) { try { await access(candidate); return candidate; } catch { /* next */ } }
  return null;
}
async function newestBundled(folder, pattern, relative) {
  try {
    const names = (await readdir(folder)).filter(name => pattern.test(name)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    return await firstExisting(names.map(name => join(folder, name, ...relative)));
  } catch { return null; }
}
// Only a native executable is started, never through a shell: the message text
// is an argument, and a .cmd shim would let cmd.exe interpret it.
// A missing executable is searched for again after a minute, or at once on refresh.
export async function resolveCodexExecutable({ refresh = false } = {}) {
  if (process.env.PLEXUS_CODEX_BIN) return process.env.PLEXUS_CODEX_BIN;
  if (resolvedCodex) return resolvedCodex;
  if (!refresh && Date.now() < missingUntil) return null;
  const name = process.platform === 'win32' ? 'codex.exe' : 'codex';
  resolvedCodex = await firstExisting((process.env.PATH || '').split(delimiter).filter(Boolean).map(dir => join(dir, name)));
  if (!resolvedCodex && process.platform === 'win32') {
    resolvedCodex = await newestBundled(join(homedir(), '.vscode', 'extensions'), /^openai\.chatgpt-/, ['bin', 'windows-x86_64', 'codex.exe'])
      || await newestBundled(join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'OpenAI', 'Codex', 'bin'), /./, ['codex.exe']);
  }
  if (!resolvedCodex) missingUntil = Date.now() + 60000;
  return resolvedCodex;
}

/** Queue one message for an existing Codex conversation with `codex queue`. */
export async function queueCodexMessage({ targetId, text, command, timeoutMs = 30000 } = {}) {
  if (typeof targetId !== 'string' || !/^[0-9a-f-]{36}$/i.test(targetId.trim()) || typeof text !== 'string' || !text.trim())
    throw adapterError('CODEX_INVALID_MESSAGE', 'A Codex conversation UUID and non-empty message are required.');
  if ([...text].length > MAX_CODEX_QUEUE_CHARS)
    throw adapterError('CODEX_MESSAGE_TOO_LONG', `发给 Codex 的消息最多 ${MAX_CODEX_QUEUE_CHARS} 个字符，请拆分后发送。`);
  const [file, ...prefix] = command || [await resolveCodexExecutable()];
  if (!file) throw adapterError('CODEX_CLI_MISSING', '未找到 Codex 可执行文件。请安装 Codex CLI，或设置 PLEXUS_CODEX_BIN。');
  const args = [...prefix, 'queue', '--thread', targetId.trim(), '--message', text];
  return new Promise((resolveQueue, reject) => {
    const child = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    let stdout = '', stderr = '', settled = false;
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolveQueue(value); };
    // Started but unanswered: the message may already be queued. Never resend.
    const timer = setTimeout(() => { child.kill(); finish(adapterError('CODEX_QUEUE_TIMEOUT', 'Codex 未在时限内确认排队，投递结果未知；请核对接收会话，不要重复发送。', 'unknown')); }, timeoutMs);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { if (stderr.length < 4000) stderr += chunk; });
    child.once('error', () => finish(adapterError('CODEX_CLI_START_FAILED', '无法启动 Codex 可执行文件。')));
    child.once('close', code => {
      // Exit 0 is the success signal; the confirmation line only adds the queue ID.
      const queued = QUEUED.exec(stdout);
      if (code === 0) return finish(null, { status: 'submitted', transport: 'codex-queue', targetId: targetId.trim(), queueId: queued?.[1].toLowerCase() || null, submittedAt: new Date().toISOString(),
        detail: '已进入 Codex 原生队列：会话空闲时立即处理，正在回复时在本轮结束后处理，未打开时在下次打开时处理。' });
      // Diagnostics name the thread and paths only; the message text is never echoed.
      const reason = stderr.split(/\r?\n/).map(line => line.trim()).find(line => line && !/rmcp::transport/.test(line)) || `exit ${code}`;
      finish(adapterError('CODEX_QUEUE_REJECTED', `Codex 拒绝排队：${reason.slice(0, 200)}`));
    });
  });
}

/**
 * Read the account usage windows once from a short-lived `codex app-server`
 * (stdio JSON-RPC). Read-only: no thread is loaded and no model is called.
 * A login without a ChatGPT account, such as an API key, has no windows and
 * fails with CODEX_NO_ACCOUNT. Verified 2026-12-02 with CLI 0.164.
 */
export async function readCodexRateLimits({ command, timeoutMs = 15000 } = {}) {
  const [file, ...prefix] = command || [await resolveCodexExecutable()];
  if (!file) throw adapterError('CODEX_CLI_MISSING', '未找到 Codex 可执行文件。');
  const child = spawn(file, [...prefix, 'app-server'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], shell: false });
  const pending = new Map(), lines = createInterface({ input: child.stdout });
  child.stdin.on('error', () => {}); // EPIPE after an early exit is reported by `close`.
  let next = 1, timer;
  const stopped = new Promise((_, reject) => {
    child.once('error', () => reject(adapterError('CODEX_QUOTA_UNAVAILABLE', '无法启动 Codex app-server。')));
    child.once('close', () => reject(adapterError('CODEX_QUOTA_UNAVAILABLE', 'Codex app-server 提前退出。')));
    timer = setTimeout(() => reject(adapterError('CODEX_QUOTA_UNAVAILABLE', 'Codex 额度读取超时。')), timeoutMs);
  });
  stopped.catch(() => {});
  lines.on('line', line => {
    let message; try { message = JSON.parse(line); } catch { return; }
    const waiter = message.method === undefined && pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id); message.error ? waiter.reject(message.error) : waiter.resolve(message.result);
  });
  const write = message => { if (child.stdin.writable) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); };
  const request = (method, params) => Promise.race([stopped, new Promise((resolveReply, reject) => {
    const id = next++; pending.set(id, { resolve: resolveReply, reject }); write({ id, method, params });
  })]);
  try {
    await request('initialize', { clientInfo: { name: 'plexus', title: 'Plexus', version: '0.12.0' } });
    write({ method: 'initialized' });
    const { account } = await request('account/read', { refreshToken: false });
    if (!account || account.type === 'apiKey') throw adapterError('CODEX_NO_ACCOUNT', 'Codex 未使用 ChatGPT 账户登录（例如使用 API key），没有账户额度可读。');
    return await request('account/rateLimits/read', { excludeResetCreditDetails: true });
  } catch (error) {
    throw typeof error?.code === 'string' ? error : adapterError('CODEX_QUOTA_UNAVAILABLE', 'Codex 额度读取失败。');
  } finally {
    clearTimeout(timer); lines.close();
    // The app-server exits when its input ends; a stuck one is killed.
    child.stdin.end();
    const exited = child.exitCode !== null || await new Promise(done => {
      const wait = setTimeout(() => done(false), 2000); child.once('close', () => { clearTimeout(wait); done(true); });
    });
    if (!exited) child.kill();
  }
}
