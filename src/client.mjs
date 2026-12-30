// Read synchronously: the first asynchronous read starts Node's four file
// threads, 32 MB of committed memory in every session's MCP process.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
export async function sendViaManager(root, payload) {
  return requestManager(root, '/api/send', payload);
}
export async function checkpointViaManager(root, payload) {
  return requestManager(root, '/api/checkpoint', payload);
}
// A pull-only receiver (Claude Desktop chat) reads its delivered messages.
export async function inboxViaManager(root, payload) {
  return requestManager(root, '/api/inbox/read', payload);
}
// The calling session's own interface; identity comes from detectSender.
export async function sessionHookViaManager(root, payload) {
  return requestManager(root, '/api/session-hook/self', payload);
}
// The calling Claude session's background tasks; identity comes from detectSender.
export async function backgroundTasksViaManager(root, payload) {
  return requestManager(root, '/api/claude/background-tasks', payload);
}
// Grok Build: the caller is proved by a one-time value its hook added to the
// tool's input; the service redeems it.
export async function grokViaManager(root, endpoint, payload) {
  return requestManager(root, endpoint === 'send' ? '/api/grok/send' : '/api/grok/session-interface', payload);
}
// Antigravity: the caller is the conversation Antigravity named in the MCP
// call; the service checks it with Antigravity.
export async function antigravityViaManager(root, endpoint, payload) {
  return requestManager(root, endpoint === 'send' ? '/api/antigravity/send' : '/api/antigravity/session-interface', payload);
}
// External programs authenticate with the session interface key only.
export async function notifyViaManager(root, { key, text, source }) {
  if (typeof key !== 'string' || !key.trim()) throw new Error('请提供会话接口密钥（--hook 或环境变量 PLEXUS_HOOK_KEY）。');
  return requestManager(root, '/api/hooks/notify', { text, ...(source ? { source } : {}) }, key.trim());
}
async function requestManager(root, endpoint, payload, bearer) {
  let connection;
  try { connection = JSON.parse(readFileSync(join(root, '.plexus', 'connection.json'), 'utf8')); }
  catch { throw new Error('管理台尚未启动。请在 Codex 会话的终端运行 node bin/plexus.mjs serve。'); }
  const url = new URL(connection.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('通信服务必须是本机地址。');
  let response;
  try {
    response = await fetch(new URL(endpoint, url), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer || connection.token}` }, body: JSON.stringify(payload), signal: AbortSignal.timeout(60000) });
  } catch (error) { throw new Error(error.name === 'TimeoutError' ? '发送结果待确认，请在管理台核对；不会自动重发。' : '无法连接本地管理台，请检查它是否仍在运行。'); }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '发送失败。');
  return result;
}
