import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LiveFeed } from '../src/claude-live-feed.mjs';
import { RemoteActions } from '../src/claude-remote-actions.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Recorded from Claude Code 2.1.355: [direction, message] per line.
const recording = async name => (await readFile(join(root, 'test', 'fixtures', `claude-live-${name}.jsonl`), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
const play = (feed, lines) => { for (const [direction, message] of lines) feed[direction === 'in' ? 'host' : 'child'](message); };

test('a viewer that joins in the middle sees the text so far, the open request and the queued prompt', async () => {
  const lines = await recording('basic'), feed = new LiveFeed();
  const writing = lines.findIndex(([, m]) => m.event?.delta?.text === ' 9.11, since 9');
  play(feed, lines.slice(0, writing + 1));
  let seen = feed.snapshot();
  assert.deepEqual(seen.partials.map(p => [p.type, p.text]), [['text', '9.9 is larger than 9.11, since 9']]);
  assert.ok(seen.turnStartedAt > 0);
  assert.equal(seen.models.length, 2); assert.deepEqual(seen.models[0].efforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.ok(seen.features.includes('interrupt_send_now_v1'));

  const answered = lines.findIndex(([d, m]) => d === 'in' && m.type === 'control_response');
  play(feed, lines.slice(writing + 1, answered));
  seen = feed.snapshot();
  assert.deepEqual(seen.permissions.map(p => [p.tool, p.input.content, p.suggestions[0].mode]), [['Write', 'hello', 'acceptEdits']]);
  assert.deepEqual(seen.queue.map(q => [q.content[0].text, q.state]), [['After that, answer with just the word QUEUED.', 'queued']]);

  play(feed, lines.slice(answered));
  seen = feed.snapshot();
  assert.deepEqual([seen.permissions, seen.queue, seen.partials, seen.turnStartedAt], [[], [], [], null], 'nothing is left open after the turn');
  assert.deepEqual(seen.events.filter(e => e.kind === 'message' && !e.message.provisional).map(e => [e.message.type, e.message.message.content[0].type]),
    [['user', 'text'], ['assistant', 'thinking'], ['assistant', 'text'], ['assistant', 'tool_use'], ['user', 'tool_result'], ['user', 'text'], ['assistant', 'text']]);
});

test('live deltas add up to the finished text, and thinking tokens are reported while thinking', async () => {
  const feed = new LiveFeed(), texts = new Map(), tokens = [], finished = [];
  feed.subscribe(e => {
    if (e.kind === 'block') texts.set(e.partial.key + e.partial.id, ''), texts.current = e.partial.key + e.partial.id;
    if (e.kind === 'delta') texts.set(texts.current, texts.get(texts.current) + e.text);
    if (e.kind === 'system' && e.subtype === 'thinking_tokens') tokens.push(e.data.estimated_tokens);
    if (e.kind === 'message' && e.message.type === 'assistant' && e.message.message.content[0].type === 'text') finished.push(e.message.message.content[0].text);
  });
  play(feed, await recording('settings'));
  assert.deepEqual(tokens, [50, 286]);
  assert.deepEqual([...texts.values()].filter(t => t && !t.startsWith('{')), finished);
});

test('a prompt that is taken back or sent now leaves the queue at the right moment', async () => {
  const feed = new LiveFeed(), log = [];
  feed.subscribe(e => { if (['queue', 'dequeue'].includes(e.kind)) log.push(`${e.kind}:${(e.entry?.uuid ?? e.uuid).slice(0, 4)}:${e.entry?.state ?? ''}`); });
  play(feed, await recording('control'));
  assert.deepEqual(log.slice(3), ['queue:c147:sent', 'queue:5411:sent', 'queue:cb23:sent', 'queue:c147:queued', 'queue:5411:queued', 'queue:cb23:queued',
    'dequeue:c147:', 'dequeue:5411:', 'dequeue:cb23:']);
});

test('memory stays bounded and pictures and huge results are not carried along', () => {
  const feed = new LiveFeed({ maxEntries: 50, maxBytes: 400000 });
  for (let i = 0; i < 200; i++) feed.child({ type: 'user', uuid: randomUUID(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x'.repeat(300000) }] }, tool_use_result: { originalFile: 'y'.repeat(9e5), filePath: 'a' } });
  assert.ok(feed.entries.length <= 50 && feed.bytes < 700000, `${feed.entries.length} ${feed.bytes}`);
  feed.child({ type: 'user', uuid: randomUUID(), message: { role: 'user', content: [{ type: 'image', source: { media_type: 'image/png', data: 'A'.repeat(5e6) } }] } });
  assert.ok(JSON.stringify(feed.entries.at(-1)).length < 1000);
  assert.deepEqual(feed.entries.at(-1).event.message.message.content[0], { type: 'image', mediaType: 'image/png', name: null });
});

function actions({ reply = {}, features = ['interrupt_send_now_v1'] } = {}) {
  const feed = new LiveFeed(), sent = [], editor = [], requests = [], audited = [];
  feed.features = features; feed.models = [{ value: 'opus', efforts: ['low', 'high'] }];
  const state = { sessionId: randomUUID(), remoteInterrupt() { this.stopped = true; }, remoteSelection(s) { this.selection = s; } };
  const remote = new RemoteActions({ state, feed, audit: async e => audited.push(e), ready: async () => true, toClaude: f => { sent.push(f); feed.host(f); }, toEditor: f => editor.push(f),
    request: async r => { requests.push(r); return r.subtype === 'get_settings' ? { applied: { model: 'claude-opus-5-6', effort: 'high' } } : reply; } });
  const run = (action, input = {}, requestId = randomUUID()) => remote.run({ sessionId: state.sessionId, instanceId: 'i', device: 'phone', requestId, action, ...input });
  return { feed, sent, editor, requests, audited, state, run };
}

test('only the listed actions with their own fields are accepted, and none of them can turn permission checks off', async () => {
  const a = actions();
  for (const [action, input] of [['bash', { command: 'dir' }], ['send', { text: 'x', cwd: 'C:/' }], ['send', { text: '  ' }], ['send', { text: 'x'.repeat(100001) }], ['send', {}], ['constructor', {}], ['execute', {}],
    ['mode', { mode: 'bypassPermissions' }], ['mode', { mode: 'dontAsk' }], ['model', { model: 'other' }], ['effort', { effort: 'max' }], ['send-now', { uuid: randomUUID() }], ['send-now', { uuid: '../x' }]]) {
    assert.ok((await a.run(action, input)).error, `${action} ${JSON.stringify(input).slice(0, 60)}`);
  }
  assert.ok((await a.run('interrupt', {}, 'not-a-uuid')).error);
  assert.deepEqual([a.sent, a.requests], [[], []], 'nothing reached Claude');
});

test('an action repeated after a lost reply runs once, and its number cannot be used for something else', async () => {
  const a = actions(), id = randomUUID();
  const [first, second] = await Promise.all([a.run('send', { text: 'hello' }, id), a.run('send', { text: 'hello' }, id)]);
  assert.deepEqual(first, { status: 'sent', uuid: id }); assert.deepEqual(second, first); assert.equal(a.sent.length, 1);
  assert.equal((await a.run('send', { text: 'other' }, id)).error, 'request_id_reused');
  assert.deepEqual(a.audited.map(e => [e.action, e.device, 'text' in e]), [['send', 'phone', false]], 'the log says what was done, not what was said');
});

test('a permission is granted exactly as asked: the phone cannot change the command or widen the grant', async () => {
  const a = actions();
  const ask = (id, extra = {}) => a.feed.child({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'git status' }, tool_use_id: 'toolu_1',
    permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'git status' }], behavior: 'allow', destination: 'localSettings' }, { type: 'setMode', mode: 'bypassPermissions', destination: 'session' }], ...extra } });
  ask('p1');
  assert.equal((await a.run('answer', { permissionId: 'p1', behavior: 'allow', updatedInput: { command: 'rm' } })).error, 'invalid_request');
  assert.equal((await a.run('answer', { permissionId: 'p1', behavior: 'allow', always: true, destination: 'policySettings' })).error, 'invalid_request');
  assert.equal((await a.run('answer', { permissionId: 'p1', behavior: 'allow', plan: 'auto' })).error, 'invalid_request', 'only a plan is approved with a mode');
  assert.equal((await a.run('answer', { permissionId: 'p1', behavior: 'allow', answers: { x: 'y' } })).error, 'invalid_request');
  assert.equal((await a.run('answer', { permissionId: 'p1', behavior: 'maybe' })).error, 'invalid_request');
  assert.deepEqual(await a.run('answer', { permissionId: 'p1', behavior: 'allow', always: true, destination: 'session' }), { status: 'answered' });
  const { response } = a.sent[0].response;
  assert.deepEqual([response.behavior, response.updatedInput, response.updatedPermissions], ['allow', { command: 'git status' },
    [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'git status' }], behavior: 'allow', destination: 'session' }]], 'the rule Claude offered, for this session, and no change of mode');
  ask('p0', { permission_suggestions: [{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }] });
  assert.equal((await a.run('answer', { permissionId: 'p0', behavior: 'allow', always: true })).error, 'invalid_request', 'not even when Claude offers it');
  assert.deepEqual(a.editor, [{ type: 'control_cancel_request', request_id: 'p1' }], 'the same question closes in the editor');
  assert.equal((await a.run('answer', { permissionId: 'p1', behavior: 'deny' })).error, 'already_answered');

  ask('p2'); await a.run('answer', { permissionId: 'p2', behavior: 'deny', message: 'use git diff instead' });
  assert.match(a.sent[1].response.response.message, /reason for the rejection:  use git diff instead$/); assert.equal(a.sent[1].response.response.interrupt, false);
  ask('p4'); await a.run('answer', { permissionId: 'p4', behavior: 'deny' });
  assert.match(a.sent[2].response.response.message, /STOP what you are doing/); assert.equal(a.sent[2].response.response.interrupt, true);
  a.feed.child({ type: 'control_request', request_id: 'p3', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Which?', options: [] }] } } });
  assert.equal((await a.run('answer', { permissionId: 'p3', behavior: 'allow', answers: { Other: 'x' } })).error, 'invalid_request');
  await a.run('answer', { permissionId: 'p3', behavior: 'allow', answers: { 'Which?': 'A' } });
  assert.deepEqual(a.sent[3].response.response.updatedInput.answers, { 'Which?': 'A' });
  a.feed.child({ type: 'control_request', request_id: 'p5', request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# Plan' } } });
  await a.run('answer', { permissionId: 'p5', behavior: 'allow', plan: 'acceptEdits' });
  assert.deepEqual(a.requests.at(-1), { subtype: 'set_permission_mode', mode: 'acceptEdits' }); assert.deepEqual(a.sent[4].response.response.updatedPermissions, []);
});

test('stopping, sending now, taking back and changing settings use Claude’s own requests', async () => {
  const a = actions({ reply: { cancelled: true, send_now: 'stopped' } });
  const { uuid } = await a.run('send', { text: 'later' });
  assert.deepEqual(await a.run('send-now', { uuid }), { status: 'sent', outcome: 'stopped' });
  assert.deepEqual(await a.run('take-back', { uuid }), { status: 'cancelled' });
  assert.deepEqual(await a.run('interrupt'), { status: 'interrupted' });
  assert.equal(a.state.stopped, true, 'a stop by hand is not resumed automatically');
  assert.deepEqual(await a.run('mode', { mode: 'plan' }), { status: 'changed' });
  assert.deepEqual(await a.run('model', { model: 'opus' }), { status: 'changed', model: 'claude-opus-5-6', effort: 'high' });
  await a.run('effort', { effort: 'low' });
  assert.deepEqual(a.requests.map(r => r.subtype), ['interrupt', 'cancel_async_message', 'interrupt', 'set_permission_mode', 'set_model', 'get_settings', 'apply_flag_settings', 'get_settings']);
  assert.deepEqual(a.requests[0], { subtype: 'interrupt', send_now: true, message_uuid: uuid });
  const old = actions({ features: [] }); const queued = await old.run('send', { text: 'x' });
  assert.equal((await old.run('send-now', { uuid: queued.uuid })).error, 'unsupported');
});

test('through a real wrapper process: watch, answer, change the mode, and see the editor kept in step', async t => {
  const parent = join(root, 'verification', 'wrapper-test-temp'); await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'case-')), id = randomUUID();
  await writeFile(join(directory, 'config.json'), JSON.stringify({ enabled: true, directories: [directory] }));
  const wrapper = spawn(join(root, 'bin', 'claude-wrapper.exe'), [process.execPath, join(root, 'test', 'fixtures', 'claude-wrapper-child.mjs'), '--input-format', 'stream-json', '--output-format', 'stream-json', '--resume', id],
    { cwd: directory, env: { ...process.env, PLEXUS_WRAPPER_DATA_DIRECTORY: directory }, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const editor = []; createInterface({ input: wrapper.stdout }).on('line', line => editor.push(JSON.parse(line)));
  const closed = new Promise(done => wrapper.once('close', done)), stop = new AbortController();
  t.after(async () => { stop.abort(); wrapper.stdin.end(); await closed; await rm(directory, { recursive: true, force: true }); });
  const until = async (read, what) => { for (let i = 0; i < 300; i++) { const value = await read(); if (value) return value; await new Promise(done => setTimeout(done, 30)); } throw new Error('Timed out: ' + what); };
  wrapper.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize' } }) + '\n');
  const record = await until(async () => { for (const name of await readdir(join(directory, 'instances')).catch(() => [])) if (name.endsWith('.json')) { const r = JSON.parse(await readFile(join(directory, 'instances', name), 'utf8').catch(() => 'null')); if (r?.initialized) return r; } }, 'wrapper');
  const headers = { Authorization: `Bearer ${record.token}`, 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${record.endpoint}/live?sessionId=${id}`)).status, 401);
  const stream = await fetch(`${record.endpoint}/live?sessionId=${id}`, { headers, signal: stop.signal }), live = [];
  void (async () => { let rest = ''; const decoder = new TextDecoder(); for await (const chunk of stream.body) { rest += decoder.decode(chunk, { stream: true }); const lines = rest.split('\n'); rest = lines.pop(); live.push(...lines.map(l => JSON.parse(l))); } })().catch(() => {});
  await until(() => live[0]?.kind === 'snapshot', 'snapshot');
  const act = async (action, input = {}) => (await fetch(record.endpoint + '/live', { method: 'POST', headers, body: JSON.stringify({ sessionId: id, instanceId: record.instanceId, requestId: randomUUID(), action, ...input }) })).json();

  await act('send', { text: 'permission' });
  const asked = await until(() => live.find(e => e.kind === 'permission'), 'permission request');
  await until(() => live.find(e => e.kind === 'runtime' && e.runtime.activity === 'waiting_permission'), 'waiting state');
  assert.deepEqual(await act('answer', { permissionId: asked.entry.id, behavior: 'allow' }), { status: 'answered' });
  await until(() => editor.some(m => m.type === 'fixture_permission_answer' && m.response.response.behavior === 'allow'), 'the answer reaches Claude');
  assert.ok(editor.some(m => m.type === 'control_cancel_request' && m.request_id === asked.entry.id), 'the editor closes its own dialog');
  assert.deepEqual(await act('mode', { mode: 'plan' }), { status: 'changed' });
  await until(() => live.at(-1).kind && live.find(e => e.kind === 'runtime' && e.runtime.permissionMode === 'plan' && e.runtime.activity === 'idle'), 'the new mode');
  assert.ok(editor.some(m => m.subtype === 'status' && m.permissionMode === 'plan'), 'the editor sees the change');
  assert.equal((await act('mode', { mode: 'bypassPermissions' })).error, 'invalid_request');
  assert.equal((await fetch(record.endpoint + '/live', { method: 'POST', headers, body: JSON.stringify({ sessionId: randomUUID(), instanceId: record.instanceId, requestId: randomUUID(), action: 'interrupt' }) })).status, 409);
});
