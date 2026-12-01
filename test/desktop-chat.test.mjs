import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/http-server.mjs';
import { createDesktopAdapter } from '../src/adapters/desktop.mjs';
import { parseAddress } from '../src/address.mjs';

const agent = { client: 'claude', id: '77777777-7777-4777-8777-777777777777', name: 'researcher', status: 'running', live: true };
async function fixture(t) {
  const root = await mkdtemp(join(resolve('.'), '.http-test-desktop-')), cwd = join(root, 'work'); await mkdir(cwd);
  const sessions = [{ ...agent, cwd }], payloads = [];
  const server = await startServer({ root, port: 0, startMonitoring: false,
    adapters: { claude: { find: async id => sessions.find(s => s.id === id) || null, list: async () => ({ sessions, warnings: [] }),
      send: async payload => { payloads.push(payload); return { status: 'submitted', transport: 'fixture' }; } }, desktop: createDesktopAdapter({ root }) },
    runtimeFactory: () => ({ status: async () => ({ connected: true, activity: 'idle', capabilities: {} }), close() {} }) });
  t.after(async () => { await server.close(); assert.ok(root.startsWith(resolve('.') + sep)); await rm(root, { recursive: true, force: true }); });
  const connection = JSON.parse(await readFile(join(root, '.plexus', 'connection.json'), 'utf8'));
  const call = async (path, body) => { const response = await fetch(server.url + path, { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + connection.token }, body: JSON.stringify(body) }); return { status: response.status, body: await response.json() }; };
  return { root, payloads, call };
}

test('the desktop chat has one address and is not part of session discovery', async () => {
  assert.deepEqual(parseAddress('desktop:claude-chat'), { client: 'desktop', id: 'claude-chat' });
  const adapter = createDesktopAdapter({ root: 'E:/Tools/Plexus' });
  assert.deepEqual(await adapter.find('CLAUDE-CHAT'), { client: 'desktop', id: 'claude-chat', name: 'Claude 桌面聊天', cwd: 'E:/Tools/Plexus', status: 'mailbox', live: false, updatedAt: null });
  assert.equal(await adapter.find('other-chat'), null);
  assert.deepEqual((await adapter.list({ directory: 'E:/Tools/Plexus' })).sessions, []);
});

test('a session reply waits in the desktop inbox, is read once, and the chat can answer that session', async t => {
  const f = await fixture(t);
  const toChat = await f.call('/api/send', { from: { client: 'claude', id: agent.id }, to: 'desktop:claude-chat', message: '评审完成，见 out/review.md' });
  assert.equal(toChat.status, 200); assert.equal(toChat.body.status, 'submitted'); assert.equal(toChat.body.to, 'desktop:claude-chat');
  const first = (await f.call('/api/inbox/read', { for: 'desktop:claude-chat' })).body;
  assert.equal(first.messages.length, 1); assert.equal(first.remaining, 0); assert.equal(first.messages[0].from, 'claude:' + agent.id);
  assert.match(first.messages[0].text, new RegExp(`^发送方：claude://researcher:${agent.id}\\n发送方地址：claude:${agent.id}\\n消息编号：[0-9a-f-]{36}\\n\\n评审完成，见 out/review.md$`));
  assert.deepEqual((await f.call('/api/inbox/read', { for: 'desktop:claude-chat' })).body.messages, [], 'a message is returned once');
  const answer = await f.call('/api/send', { from: { client: 'desktop', id: 'claude-chat' }, to: 'claude:' + agent.id, message: '收到，继续' });
  assert.equal(answer.body.status, 'submitted');
  assert.match(f.payloads[0].text, /^发送方：desktop:\/\/Claude 桌面聊天:claude-chat\n发送方地址：desktop:claude-chat\n/);
  const pushed = await f.call('/api/inbox/read', { for: 'claude:' + agent.id });
  assert.equal(pushed.status, 400); assert.match(pushed.body.error, /只有 Claude 桌面聊天/);
  assert.equal((await f.call('/api/inbox/read', { for: 'desktop:claude-chat', extra: 1 })).status, 400);
});

test('the desktop MCP offers only send_message and check_messages, and names the chat address', async t => {
  const bin = fileURLToPath(new URL('../bin/plexus.mjs', import.meta.url));
  const child = spawn(process.execPath, [bin, 'mcp', '--client', 'desktop'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  t.after(() => child.kill());
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const ask = async (id, method) => { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: {} }) + '\n'); return JSON.parse((await replies.next()).value).result; };
  assert.match((await ask(1, 'initialize')).instructions, /desktop:claude-chat/);
  assert.deepEqual((await ask(2, 'tools/list')).tools.map(tool => tool.name), ['send_message', 'check_messages']);
});
