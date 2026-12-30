import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from './fixtures/temporary-directory.mjs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { AntigravityBridge, antigravityDeliveryText, ANTIGRAVITY_PREFIX, projectFolder, uriPath, META_CONVERSATION } from '../src/antigravity.mjs';
import { installAntigravity, uninstallAntigravity, antigravitySetupStatus, antigravityConfigFile, antigravityMcpEntry } from '../src/antigravity-setup.mjs';
import { parseAddress } from '../src/address.mjs';
import { evaluatePolicy } from '../src/context-policy.mjs';

const here = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const temporary = async () => mkdtemp(join(tmpdir(), 'plexus-agy-'));
const PROJECT_ID = 'proj-0001', CONV = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222';

// A home with Antigravity's files: one live server, one stale, a project whose
// folder is `project`, and a transcript for CONV.
async function antigravityHome(root, project) {
  const home = join(root, 'home'), daemon = join(home, '.gemini', 'antigravity', 'daemon'), projects = join(home, '.gemini', 'config', 'projects');
  await mkdir(daemon, { recursive: true }); await mkdir(projects, { recursive: true });
  await writeFile(join(daemon, 'hub_4327.json'), JSON.stringify({ pid: 5268, httpPort: 4327, csrfToken: 'stale' }));
  await writeFile(join(daemon, 'hub_3672.json'), JSON.stringify({ pid: 8416, httpPort: 3672, csrfToken: 'csrf-live' }));
  await writeFile(join(projects, PROJECT_ID + '.json'), JSON.stringify({ id: PROJECT_ID, name: 'Demo', projectResources: { resources: [{ gitFolder: { folderUri: pathToFileURL(project).href.replace(/^file:\/\/\/([A-Za-z]):/, (m, d) => `file:///${d.toLowerCase()}%3A`) } }] } }));
  const logs = join(home, '.gemini', 'antigravity', 'brain', CONV, '.system_generated', 'logs');
  await mkdir(logs, { recursive: true });
  await writeFile(join(logs, 'transcript.jsonl'), [
    { step_index: 0, type: 'USER_INPUT', content: 'hi' },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-3.5-flash-lite', input_tokens: 12431, cache_read_tokens: 0, output_tokens: 1, created_at: '2026-12-04T04:18:01Z' },
    { step_index: 2, type: 'SYSTEM_MESSAGE', content: 'x' },
    { step_index: 3, type: 'PLANNER_RESPONSE', model: 'gemini-3.5-flash-lite', input_tokens: 2379, cache_read_tokens: 10149, output_tokens: 1, created_at: '2026-12-04T04:18:09Z' },
    { step_index: 4, type: 'GENERIC', content: 'tool output' },
  ].map(s => JSON.stringify(s)).join('\n') + '\n');
  return home;
}
// The language server: ConversationService and SendAgentMessage over Connect JSON.
function fakeServer({ conversations, sent = [], running = new Set(), generations = {} }) {
  const calls = [];
  const window = ([used, max]) => ({ stepIndices: [1], chatModel: { chatStartMetadata: { contextWindowMetadata: { estimatedTokensUsed: used, maxContextTokens: max, tokenBreakdown: {} } } }, plannerConfig: { big: 'x'.repeat(100) } });
  const fetch = async (url, init) => {
    const { pathname, host } = new URL(url), body = JSON.parse(init.body), method = pathname.split('/').pop();
    calls.push({ host, method, token: init.headers['x-antigravity-csrf-token'], body });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
    const find = id => conversations.find(c => c.id === id);
    const withState = c => ({ ...c, state: { ...c.state, runState: running.has(c.id) ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE' } });
    if (method === 'ListConversations') return reply({ conversations: conversations.map(withState) });
    if (method === 'GetConversation') return find(body.conversationId) ? reply(withState(find(body.conversationId))) : reply({ code: 'not_found', message: 'conversation not found' }, 404);
    if (method === 'SendAgentMessage') { sent.push(body); return reply({}); }
    if (method === 'RefreshMcpServers') return reply({});
    if (method === 'GetCascadeModelConfigData') return reply({ clientModelConfigs: [{ label: 'Gemini 4 Carbon (Medium)', modelOrAlias: { model: 'MODEL_PLACEHOLDER_M437' }, modelId: 'gemini-4-carbon-medium' }] });
    if (method === 'GetCascadeTrajectoryGeneratorMetadata' && generations[body.cascadeId]) {
      const list = generations[body.cascadeId].slice(body.generatorMetadataOffset || 0);
      return reply(list.length ? { generatorMetadata: list.map(window) } : {});
    }
    return reply({ code: 'unimplemented', message: 'no' }, 404);
  };
  return { fetch, calls, sent, running };
}
const conversation = (id, projectId, title) => ({ id, metadata: { createTime: '2026-12-04T03:57:49Z', projectId }, annotations: { title }, state: { summary: 'summary of ' + id, updateTime: '2026-12-04T04:08:50Z' } });

test('file URIs of Antigravity projects become folders', () => {
  assert.equal(uriPath('file:///e%3A/Projects/Sample'), 'E:\\Projects\\Sample');
  assert.equal(uriPath('file:///e%3A/%E6%9D%90%E6%96%99'), 'E:\\材料');
  assert.equal(uriPath('https://example.com'), null);
  assert.equal(projectFolder({ projectResources: { resources: [{ gitFolder: { folderUri: 'file:///d%3A/x' } }] } }), 'D:\\x');
  assert.equal(projectFolder({ projectResources: {} }), null);
  assert.deepEqual(parseAddress('antigravity:' + CONV), { client: 'antigravity', id: CONV });
});

test('conversations of the live server are listed by project folder, with run state and context in use', async () => {
  const root = await temporary(), project = join(root, 'project'); await mkdir(project);
  const home = await antigravityHome(root, project);
  const server = fakeServer({ conversations: [conversation(CONV, PROJECT_ID, 'Analyze Project'), conversation(OTHER, 'outside-of-project', 'loose chat')], running: new Set([CONV]) });
  const bridge = new AntigravityBridge({ root, home, fetch: server.fetch, alive: pid => pid === 8416 });
  const { sessions } = await bridge.list({ directory: project });
  assert.equal(sessions.length, 1, 'a conversation outside any project has no folder to show it in');
  assert.deepEqual({ ...sessions[0] }, { client: 'antigravity', id: CONV, name: 'Analyze Project', cwd: project, status: 'running', live: true,
    updatedAt: '2026-12-04T04:08:50Z', nativeActivity: 'running', entrypoint: 'antigravity' });
  assert.ok(server.calls.every(c => c.host === '127.0.0.1:3672' && c.token === 'csrf-live'), 'only the server whose process is alive is used');
  assert.equal((await bridge.list({ directory: join(root, 'elsewhere') })).sessions.length, 0);
  const status = await bridge.status(CONV);
  assert.equal(status.connected, true); assert.equal(status.activity, 'running');
  assert.equal(status.usage.usedTokens, 2379 + 10149, 'without Antigravity\'s own accounting: the last model call\'s new plus cached input');
  assert.equal(status.usage.model, 'gemini-3.5-flash-lite'); assert.equal(status.usage.contextWindowTokens, null);
  assert.equal(evaluatePolicy({ policy: { enabled: true }, runtime: status, usage: status.usage }).action, 'disabled', 'Plexus does not take over Antigravity maintenance');
  await rm(root, { recursive: true, force: true });
});

test('context in use is Antigravity\'s own estimate against the conversation\'s limit, fetched from the newest entry', async () => {
  const root = await temporary(), project = join(root, 'project'); await mkdir(project);
  const home = await antigravityHome(root, project);
  // More model calls than the transcript shows (2): the first read finds the end.
  const generations = { [CONV]: Array.from({ length: 40 }, (_, i) => [1000 * (i + 1), 128000]) };
  const server = fakeServer({ conversations: [conversation(CONV, PROJECT_ID, 'Analyze Project')], generations });
  let clock = 0;
  const bridge = new AntigravityBridge({ root, home, fetch: server.fetch, alive: pid => pid === 8416, now: () => clock });
  let usage = await bridge.usage(CONV);
  assert.deepEqual({ used: usage.usedTokens, max: usage.contextWindowTokens, percent: usage.usedPercent, model: usage.model, source: usage.source },
    { used: 40000, max: 128000, percent: 31.3, model: 'gemini-3.5-flash-lite', source: 'antigravity-context-window' });
  const asked = () => server.calls.filter(c => c.method === 'GetCascadeTrajectoryGeneratorMetadata');
  assert.equal(asked()[0].body.generatorMetadataOffset, 1); assert.equal(asked()[0].body.includeMessages, false);
  // Unchanged transcript: no new question.
  clock += 120000; await bridge.usage(CONV); assert.equal(asked().length, 1);
  // A new model call: only the newest entries are asked for.
  generations[CONV].push([52000, 128000]);
  const transcript = join(home, '.gemini', 'antigravity', 'brain', CONV, '.system_generated', 'logs', 'transcript.jsonl');
  await writeFile(transcript, (await readFile(transcript, 'utf8')) + JSON.stringify({ step_index: 5, type: 'PLANNER_RESPONSE', model: 'gemini-4-carbon-medium', input_tokens: 1, cache_read_tokens: 2, created_at: '2026-12-04T05:00:00Z' }) + '\n');
  usage = await bridge.usage(CONV);
  assert.equal(usage.usedTokens, 52000); assert.equal(usage.model, 'gemini-4-carbon-medium');
  assert.equal(asked().at(-1).body.generatorMetadataOffset, 39);
  // Fewer model calls than the transcript shows: the offset steps back.
  generations[CONV] = [[7000, 256000]];
  const fresh = new AntigravityBridge({ root, home, fetch: server.fetch, alive: pid => pid === 8416 });
  usage = await fresh.usage(CONV);
  assert.equal(usage.usedTokens, 7000); assert.equal(usage.contextWindowTokens, 256000);
  assert.deepEqual(asked().slice(-3).map(c => c.body.generatorMetadataOffset), [2, 1, 0]);
  await rm(root, { recursive: true, force: true });
});

test('internal model codes become model names; retired ones stay unnamed', async () => {
  const root = await temporary(), project = join(root, 'project'); await mkdir(project);
  const home = await antigravityHome(root, project);
  const server = fakeServer({ conversations: [] });
  const bridge = new AntigravityBridge({ root, home, fetch: server.fetch, alive: pid => pid === 8416 });
  assert.equal(await bridge.modelName('MODEL_PLACEHOLDER_M437'), 'gemini-4-carbon-medium');
  assert.equal(await bridge.modelName('MODEL_PLACEHOLDER_M318'), null);
  assert.equal(await bridge.modelName(undefined), null);
  assert.equal(server.calls.filter(c => c.method === 'GetCascadeModelConfigData').length, 1, 'the model list is read once');
  await rm(root, { recursive: true, force: true });
});

test('the full list is read every five minutes; in between only the most recent conversations', async () => {
  const root = await temporary(), project = join(root, 'project'); await mkdir(project);
  const home = await antigravityHome(root, project);
  const conversations = [conversation(CONV, PROJECT_ID, 'Analyze Project')];
  const server = fakeServer({ conversations });
  let clock = 0;
  const bridge = new AntigravityBridge({ root, home, fetch: server.fetch, alive: pid => pid === 8416, now: () => clock });
  const sizes = () => server.calls.filter(c => c.method === 'ListConversations').map(c => c.body.pageSize);
  await bridge.list({ directory: project });
  clock += 15000; await bridge.list({ directory: project });
  conversations.unshift(conversation(OTHER, PROJECT_ID, 'New one'));
  clock += 15000; const { sessions } = await bridge.list({ directory: project });
  assert.deepEqual(sessions.map(s => s.id).sort(), [CONV, OTHER].sort(), 'a new conversation shows up between full reads');
  clock += 5 * 60000; await bridge.list({ directory: project });
  assert.deepEqual(sizes(), [100, 20, 20, 100]);
  await rm(root, { recursive: true, force: true });
});

test('while Antigravity is closed its conversations stay listed as offline and messages wait', async () => {
  const root = await temporary(), project = join(root, 'project'); await mkdir(project);
  const home = await antigravityHome(root, project);
  const server = fakeServer({ conversations: [conversation(CONV, PROJECT_ID, 'Analyze Project')] });
  let up = true, clock = 1000;
  const bridge = new AntigravityBridge({ root, home, fetch: server.fetch, alive: pid => up && pid === 8416, now: () => clock });
  await bridge.list({ directory: project });
  await new Promise(r => setTimeout(r, 50)); // the snapshot is written in the background
  up = false; clock += 60000;
  const closed = new AntigravityBridge({ root, home, fetch: server.fetch, alive: () => false });
  const [session] = (await closed.list({ directory: project })).sessions;
  assert.equal(session.id, CONV); assert.equal(session.live, false); assert.equal(session.status, 'offline');
  assert.equal((await closed.find(CONV)).live, false);
  assert.equal((await closed.status(CONV)).connected, false);
  const result = await closed.send({ targetId: CONV, text: 'hello' });
  assert.equal(result.status, 'deferred'); assert.equal(result.notSubmitted, true);
  assert.equal(server.sent.length, 0);
  await rm(root, { recursive: true, force: true });
});

test('a message is handed to the conversation whether it is idle or working', async () => {
  const root = await temporary(), project = join(root, 'project'); await mkdir(project);
  const home = await antigravityHome(root, project);
  const server = fakeServer({ conversations: [conversation(CONV, PROJECT_ID, 'Analyze Project')] });
  const bridge = new AntigravityBridge({ root, home, fetch: server.fetch, alive: pid => pid === 8416 });
  let result = await bridge.send({ targetId: CONV, text: '你好' });
  assert.equal(result.status, 'submitted'); assert.match(result.detail, /唤醒/);
  server.running.add(CONV);
  result = await bridge.send({ targetId: CONV, text: 'x'.repeat(200000) });
  assert.equal(result.status, 'submitted'); assert.match(result.detail, /当前步骤完成后/);
  assert.deepEqual(server.sent.map(s => [s.recipient, s.content.length]), [[CONV, 2], [CONV, 200000]], 'long messages go through the RPC, not a command line');
  assert.equal((await bridge.send({ targetId: OTHER, text: 'x' })).status, 'failed');
  await rm(root, { recursive: true, force: true });
});

test('the caller of a Plexus MCP tool is the project conversation Antigravity named', async () => {
  const root = await temporary(), project = join(root, 'project'); await mkdir(project);
  const home = await antigravityHome(root, project);
  const server = fakeServer({ conversations: [conversation(CONV, PROJECT_ID, 'Analyze Project'), conversation(OTHER, 'outside-of-project', 'loose')] });
  const bridge = new AntigravityBridge({ root, home, fetch: server.fetch, alive: pid => pid === 8416 });
  assert.equal((await bridge.caller(CONV)).cwd, project);
  await assert.rejects(bridge.caller(undefined), /没有会话编号/);
  await assert.rejects(bridge.caller(OTHER), /不属于任何 Antigravity 项目/);
  await assert.rejects(bridge.caller('ffffffff-0000-0000-0000-000000000000'), /找不到/);
  await rm(root, { recursive: true, force: true });
});

test('delivery text keeps the envelope and adds the safety prefix', () => {
  const text = antigravityDeliveryText({ id: 'm1', from: { client: 'codex', id: 'thread-123456', name: 'Codex 会话' }, text: '请看报告', messageAffixes: { prefix: '', suffix: '' } });
  assert.ok(text.startsWith(ANTIGRAVITY_PREFIX)); assert.match(text, /请看报告/); assert.match(text, /codex:thread-123456/);
});

test('connecting Antigravity adds only the plexus server, keeps the others, and takes exactly it back', async () => {
  const root = await temporary(), home = join(root, 'home'), file = antigravityConfigFile(home);
  await mkdir(join(home, '.gemini', 'antigravity'), { recursive: true }); await mkdir(join(home, '.gemini', 'config'), { recursive: true });
  const original = { mcpServers: { playwright: { command: 'npx', args: ['-y', '@playwright/mcp@0.0.69'] }, redteam: { command: 'py', disabled: true } } };
  await writeFile(file, JSON.stringify(original, null, 2) + '\n');
  let refreshes = 0; const refresh = async () => { refreshes++; return true; };
  assert.equal((await antigravitySetupStatus({ root, home })).installed, false);
  const installed = await installAntigravity({ root, home, refresh });
  assert.equal(installed.installed, true); assert.equal(installed.upToDate, true); assert.equal(installed.refreshed, true);
  const written = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(written.mcpServers.playwright, original.mcpServers.playwright); assert.deepEqual(written.mcpServers.redteam, original.mcpServers.redteam);
  assert.deepEqual(written.mcpServers.plexus, antigravityMcpEntry(root));
  assert.deepEqual(written.mcpServers.plexus.args.slice(-3), ['mcp', '--client', 'antigravity']);
  assert.ok(existsSync(join(root, '.plexus', 'antigravity', 'backup', 'mcp_config.json')));
  await installAntigravity({ root, home, refresh });
  assert.equal(refreshes, 1, 'an unchanged entry does not restart Antigravity\'s MCP servers');
  const removed = await uninstallAntigravity({ root, home, refresh });
  assert.equal(removed.installed, false); assert.equal(refreshes, 2);
  assert.equal(await readFile(file, 'utf8'), JSON.stringify(original, null, 2) + '\n', 'the file is back as it was');
  await rm(root, { recursive: true, force: true });
});

test('a foreign plexus server or a file with comments is left alone', async () => {
  const root = await temporary(), home = join(root, 'home'), file = antigravityConfigFile(home);
  await mkdir(join(home, '.gemini', 'config'), { recursive: true });
  await writeFile(file, JSON.stringify({ mcpServers: { plexus: { command: 'other.exe' } } }));
  await assert.rejects(installAntigravity({ root, home }), /不是 Plexus 为 Antigravity 添加的/);
  assert.equal((await antigravitySetupStatus({ root, home })).foreign, true);
  await uninstallAntigravity({ root, home });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).mcpServers.plexus, { command: 'other.exe' });
  await writeFile(file, '{ // comment\n "mcpServers": {} }');
  await assert.rejects(installAntigravity({ root, home }), /不是标准 JSON/);
  assert.match((await antigravitySetupStatus({ root, home })).error, /不是标准 JSON/);
  await rm(root, { recursive: true, force: true });
});

test('the MCP server passes on the conversation Antigravity named, never one from the arguments', async () => {
  const root = await temporary(), received = [];
  const server = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    received.push({ path: request.url, auth: request.headers.authorization, body: JSON.parse(body) });
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ messageId: 'm1', status: 'submitted', to: 'codex:thread-123456' }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  await mkdir(join(root, '.plexus'), { recursive: true });
  await writeFile(join(root, '.plexus', 'connection.json'), JSON.stringify({ url: `http://127.0.0.1:${server.address().port}/`, token: 'secret' }));
  const mcp = spawn(process.execPath, ['--input-type=module', '-e', `import { startMcp } from ${JSON.stringify(pathToFileURL(join(here, 'src', 'mcp.mjs')).href)}; startMcp({ root: process.argv[1], client: 'antigravity' });`, root], { stdio: ['pipe', 'pipe', 'inherit'] });
  const replies = [];
  let buffer = '';
  mcp.stdout.on('data', chunk => { buffer += chunk; let i; while ((i = buffer.indexOf('\n')) >= 0) { replies.push(JSON.parse(buffer.slice(0, i))); buffer = buffer.slice(i + 1); } });
  const ask = async message => { const count = replies.length; mcp.stdin.write(JSON.stringify(message) + '\n'); while (replies.length === count) await new Promise(r => setTimeout(r, 20)); return replies.at(-1); };
  const tools = await ask({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  assert.deepEqual(tools.result.tools.map(t => t.name), ['send_message', 'session_interface']);
  const sent = await ask({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'send_message', arguments: { to: 'codex:thread-123456', message: '完成了' }, _meta: { [META_CONVERSATION]: CONV, progressToken: 'p' } } });
  assert.equal(sent.result.isError, false);
  const extra = await ask({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'send_message', arguments: { to: 'codex:thread-123456', message: 'x', conversationId: OTHER } } });
  assert.equal(extra.result.isError, true, 'the caller cannot be chosen through the arguments');
  mcp.stdin.end(); server.close();
  assert.equal(received.length, 1);
  assert.deepEqual(received[0], { path: '/api/antigravity/send', auth: 'Bearer secret', body: { conversationId: CONV, to: 'codex:thread-123456', message: '完成了' } });
  await rm(root, { recursive: true, force: true });
});
