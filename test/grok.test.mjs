import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from './fixtures/temporary-directory.mjs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { GrokBridge, GROK_PREFIX, GROK_TOOLS, LOOP_LIMIT, payloadDirectory, grokDeliveryText } from '../src/grok-bridge.mjs';
import { installGrok, uninstallGrok, grokSetupStatus, HOOK_EVENTS, hookEntry, nodeRuntime } from '../src/grok-setup.mjs';
import { parseAddress } from '../src/address.mjs';
import { grokSendTool, grokInterfaceTool } from '../src/mcp.mjs';
import { evaluatePolicy } from '../src/context-policy.mjs';
import { sessionKey } from '../src/management-store.mjs';

const here = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const temporary = async () => mkdtemp(join(tmpdir(), 'plexus-grok-'));
// The ledger part the bridge uses: messages delivered to a pull receiver.
function fakeStore(messages = []) {
  return { messages, inbox: key => messages.filter(m => sessionKey(m.to) === key && m.status === 'submitted'), update: (id, patch) => Object.assign(messages.find(m => m.id === id), patch) };
}
const message = (id, to, text) => ({ id, to: { client: 'grok', id: to }, from: { client: 'codex', id: 'thread-123456', name: 'Codex 会话' }, text, status: 'submitted', transport: 'grok-hook', messageAffixes: { prefix: '', suffix: '' } });

test('hook events register Grok Build conversations, their activity and last tokens', async () => {
  const root = await temporary(), project = join(root, 'project');
  await mkdir(project);
  const bridge = new GrokBridge({ root });
  await bridge.handle({ event: 'sessionStart', payload: { conversation_id: 'conv-0001', workspace_roots: [project] } });
  let [session] = (await bridge.list({ directory: project })).sessions;
  assert.equal(session.client, 'grok'); assert.equal(session.status, 'idle'); assert.equal(session.live, true);
  await bridge.handle({ event: 'beforeSubmitPrompt', payload: { conversation_id: 'conv-0001', prompt: 'Refactor the parser\nand add tests', model: 'grok-4' } });
  session = await bridge.find('conv-0001');
  assert.equal(session.status, 'running'); assert.equal(session.name, 'Refactor the parser and add tests');
  await bridge.handle({ event: 'stop', payload: { conversation_id: 'conv-0001', status: 'completed', input_tokens: 1200, cache_read_tokens: 30000, cache_write_tokens: 800, output_tokens: 500 } });
  const status = await bridge.status('conv-0001');
  assert.equal(status.activity, 'idle'); assert.equal(status.connected, true);
  assert.equal(status.usage.usedTokens, 32000); assert.equal(status.usage.contextWindowTokens, null);
  assert.equal(status.capabilities.automaticMaintenance, false);
  assert.equal(evaluatePolicy({ policy: { enabled: true }, runtime: status, usage: status.usage }).action, 'disabled', 'Plexus does not take over Grok Build maintenance');
  await bridge.handle({ event: 'sessionEnd', payload: { conversation_id: 'conv-0001' } });
  assert.equal((await bridge.find('conv-0001')).live, false);
  assert.equal((await bridge.list({ directory: join(root, 'elsewhere') })).sessions.length, 0);
  await bridge.save();
  const reloaded = new GrokBridge({ root });
  assert.equal((await reloaded.find('conv-0001')).name, 'Refactor the parser and add tests');
  await rm(root, { recursive: true, force: true });
});

test('paths and prompts the shell could not encode are not trusted', () => {
  assert.equal(payloadDirectory({ workspace_roots: ['/e:/Projects/x'] }), join('e:', 'Projects', 'x').replace(/^e:/, 'e:'));
  assert.equal(payloadDirectory({ workspace_roots: ['E:\\????\\x'] }, ['E:\\项目\\x']), join('E:\\项目\\x'));
  assert.equal(payloadDirectory({}, [null, '']), null);
});

test('waiting messages go in when a turn finishes, or with the user\'s next prompt', async () => {
  const root = await temporary(), seen = [];
  const store = fakeStore([message('m1', 'conv-0002', 'first'), message('m2', 'conv-0002', 'second')]);
  const bridge = new GrokBridge({ root, store, onMessage: id => seen.push(id) });
  await bridge.handle({ event: 'sessionStart', payload: { conversation_id: 'conv-0002', workspace_roots: [root] } });
  // A turn the user stopped is not continued.
  assert.deepEqual(await bridge.handle({ event: 'stop', payload: { conversation_id: 'conv-0002', status: 'aborted' } }), {});
  assert.deepEqual(await bridge.handle({ event: 'stop', payload: { conversation_id: 'conv-0002', status: 'completed', loop_count: LOOP_LIMIT } }), {});
  const answer = await bridge.handle({ event: 'stop', payload: { conversation_id: 'conv-0002', status: 'completed', loop_count: 0 } });
  assert.ok(answer.followup_message.startsWith(GROK_PREFIX), 'a follow-up is submitted as user text, so it says it is not the user');
  assert.match(answer.followup_message, /发送方地址：codex:thread-123456[\s\S]*first[\s\S]*second/);
  assert.deepEqual(seen, ['m1', 'm2']);
  assert.ok(store.messages.every(m => m.readAt && /本轮结束后/.test(m.detail)));
  assert.equal((await bridge.find('conv-0002')).status, 'running', 'the follow-up starts a new turn');
  // Nothing left: nothing more is sent.
  assert.deepEqual(await bridge.handle({ event: 'stop', payload: { conversation_id: 'conv-0002', status: 'completed' } }), {});
  store.messages.push(message('m3', 'conv-0002', 'third'));
  const prompt = await bridge.handle({ event: 'beforeSubmitPrompt', payload: { conversation_id: 'conv-0002', prompt: 'hi' } });
  assert.match(prompt.additional_context, /third/);
  assert.match(store.messages[2].detail, /下一条消息/);
  await bridge.save();
  await rm(root, { recursive: true, force: true });
});

test('a Plexus MCP call gets a one-time proof of the calling conversation', async () => {
  const root = await temporary();
  const bridge = new GrokBridge({ root });
  await bridge.handle({ event: 'sessionStart', payload: { conversation_id: 'conv-0003', workspace_roots: [root] } });
  assert.deepEqual(await bridge.handle({ event: 'preToolUse', payload: { conversation_id: 'conv-0003', tool_name: 'Shell' } }), {});
  assert.deepEqual(await bridge.handle({ event: 'preToolUse', payload: { conversation_id: 'conv-0003', tool_name: 'MCP:send_message' } }), {}, 'another server\'s tool of the same short name');
  const answer = await bridge.handle({ event: 'preToolUse', payload: { conversation_id: 'conv-0003', tool_name: 'MCP:plexus_send_message' } });
  const proof = answer.updated_input.plexus_caller;
  assert.match(proof, /^[0-9a-f]{64}$/);
  assert.equal((await bridge.redeemProof(proof)).id, 'conv-0003');
  await assert.rejects(bridge.redeemProof(proof), /无法确认 Grok Build 会话身份/);
  await assert.rejects(bridge.redeemProof('forged'), /无法确认/);
  // The MCP tools carry the field the hook fills, under names its matcher selects.
  for (const tool of [grokSendTool, grokInterfaceTool]) { assert.ok(tool.inputSchema.properties.plexus_caller); assert.match('MCP:' + tool.name, GROK_TOOLS); assert.match(tool.name, new RegExp(hookEntry(root, 'preToolUse').matcher)); }
  assert.deepEqual(parseAddress('grok:conv-0003'), { client: 'grok', id: 'conv-0003' });
  await bridge.save();
  await rm(root, { recursive: true, force: true });
});

test('delivery text keeps the envelope and adds the safety prefix', () => {
  const text = grokDeliveryText(message('m9', 'conv-9', 'hello'));
  assert.ok(text.startsWith(GROK_PREFIX)); assert.match(text, /消息编号：m9\n\nhello$/);
});

test('connecting Grok Build adds only Plexus entries and takes exactly those back', async () => {
  const root = await temporary(), home = join(root, 'home'), cursor = join(home, '.cursor');
  await mkdir(cursor, { recursive: true });
  const theirs = { version: 1, hooks: { stop: [{ command: 'their-stop.sh' }], afterFileEdit: [{ command: 'format.sh' }] } };
  await writeFile(join(cursor, 'hooks.json'), JSON.stringify(theirs));
  await writeFile(join(cursor, 'mcp.json'), JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }));
  const execPath = 'C:\\Program Files\\nodejs\\node.exe';
  let status = await installGrok({ root, home, execPath });
  assert.equal(status.installed, true); assert.equal(status.upToDate, true);
  await installGrok({ root, home, execPath });
  const hooks = JSON.parse(await readFile(join(cursor, 'hooks.json'), 'utf8')), mcp = JSON.parse(await readFile(join(cursor, 'mcp.json'), 'utf8'));
  for (const event of HOOK_EVENTS) assert.equal(hooks.hooks[event].filter(h => h.command.includes('plexus-grok-hook.mjs')).length, 1, event + ' once');
  assert.deepEqual(hooks.hooks.stop[0], { command: 'their-stop.sh' }); assert.deepEqual(hooks.hooks.afterFileEdit, [{ command: 'format.sh' }]);
  assert.equal(hooks.hooks.stop[1].loop_limit, LOOP_LIMIT);
  assert.match(hooks.hooks.stop[1].command, /^"C:\\Program Files\\nodejs\\node\.exe" ".*plexus-grok-hook\.mjs" stop$/);
  assert.deepEqual(mcp.mcpServers.github, { command: 'gh-mcp' });
  assert.deepEqual(mcp.mcpServers.plexus.args.slice(1), ['mcp', '--client', 'grok']);
  assert.ok(existsSync(join(root, '.plexus', 'grok', 'backup', 'hooks.json')), 'the original is backed up');
  status = await uninstallGrok({ root, home, execPath });
  assert.equal(status.installed, false);
  assert.deepEqual(JSON.parse(await readFile(join(cursor, 'hooks.json'), 'utf8')), theirs);
  assert.deepEqual(JSON.parse(await readFile(join(cursor, 'mcp.json'), 'utf8')), { mcpServers: { github: { command: 'gh-mcp' } } });
  await rm(root, { recursive: true, force: true });
});

test('files that only held Plexus entries go away; unreadable or foreign ones are left alone', async () => {
  const root = await temporary(), home = join(root, 'home'), cursor = join(home, '.cursor');
  await mkdir(cursor, { recursive: true });
  // Inside the desktop app, Node is Plexus.exe and needs ELECTRON_RUN_AS_NODE.
  const execPath = 'C:\\Programs\\Plexus\\Plexus.exe';
  assert.ok(nodeRuntime(root, execPath).electron);
  await installGrok({ root, home, execPath });
  assert.match(await readFile(join(root, '.plexus', 'grok', 'run-node.cmd'), 'utf8'), /set ELECTRON_RUN_AS_NODE=1\r\n"C:\\Programs\\Plexus\\Plexus\.exe" %\*/);
  assert.deepEqual(JSON.parse(await readFile(join(cursor, 'mcp.json'), 'utf8')).mcpServers.plexus.env, { ELECTRON_RUN_AS_NODE: '1' });
  await uninstallGrok({ root, home, execPath });
  assert.equal(existsSync(join(cursor, 'hooks.json')), false); assert.equal(existsSync(join(cursor, 'mcp.json')), false);
  await writeFile(join(cursor, 'hooks.json'), '{ // comment\n "version": 1 }');
  await assert.rejects(installGrok({ root, home, execPath }), /不是标准 JSON/);
  assert.match((await grokSetupStatus({ root, home, execPath })).error, /不是标准 JSON/);
  await writeFile(join(cursor, 'hooks.json'), '{}');
  await writeFile(join(cursor, 'mcp.json'), JSON.stringify({ mcpServers: { plexus: { command: 'node', args: ['other.js'] } } }));
  await assert.rejects(installGrok({ root, home, execPath }), /已经有一个名为 plexus/);
  await rm(root, { recursive: true, force: true });
});

function runHook(root, event, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(here, 'bin', 'plexus-grok-hook.mjs'), event], { env: { ...process.env, PLEXUS_HOOK_ROOT: root } });
    let out = ''; child.stdout.on('data', d => out += d); child.on('error', reject);
    child.on('exit', code => resolve({ code, out }));
    child.stdin.end(input);
  });
}

test('the hook script forwards an event and answers in plain ASCII; without Plexus it lets Grok Build carry on', async () => {
  const root = await temporary();
  assert.deepEqual(await runHook(root, 'stop', '{"conversation_id":"conv-0004"}'), { code: 0, out: '{}' });
  let received;
  const server = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    received = { auth: request.headers.authorization, path: request.url, body: JSON.parse(body) };
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ response: { followup_message: '你好' } }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  await mkdir(join(root, '.plexus'), { recursive: true });
  await writeFile(join(root, '.plexus', 'connection.json'), JSON.stringify({ url: `http://127.0.0.1:${server.address().port}/`, token: 'secret' }));
  const result = await runHook(root, 'stop', JSON.stringify({ conversation_id: 'conv-0004', status: 'completed', tool_output: 'x'.repeat(1000), prompt: 'p'.repeat(1000) }));
  server.close();
  assert.equal(result.code, 0);
  assert.equal(result.out, '{"followup_message":"\\u4f60\\u597d"}');
  assert.deepEqual(JSON.parse(result.out), { followup_message: '你好' });
  assert.equal(received.auth, 'Bearer secret'); assert.equal(received.path, '/api/grok/hook');
  assert.equal(received.body.event, 'stop'); assert.equal(received.body.payload.conversation_id, 'conv-0004');
  assert.equal(received.body.payload.tool_output, undefined, 'large fields are not forwarded');
  assert.equal(received.body.payload.prompt.length, 300);
  await rm(root, { recursive: true, force: true });
});
