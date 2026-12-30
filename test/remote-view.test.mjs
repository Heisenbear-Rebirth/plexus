import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { LiveFeed } from '../src/claude-live-feed.mjs';
import { SessionView } from '../src/remote/session-view.mjs';
import { PhoneApi } from '../src/remote/phone-api.mjs';
import { presentMessages, presentWriting, presentPermission, presentLimit, fullText } from '../src/remote/present.mjs';

const recording = async name => (await readFile(new URL(`./fixtures/claude-live-${name}.jsonl`, import.meta.url), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
const said = (role, content, extra = {}) => ({ type: role, uuid: randomUUID(), parent: null, at: new Date().toISOString(), message: { role, id: randomUUID(), content }, ...extra });
const call = (name, input, id = randomUUID()) => ({ type: 'tool_use', id, name, input });
const answered = (block, content, { error = false, result = null } = {}) => said('user', [{ type: 'tool_result', tool_use_id: block.id, content, is_error: error }], { result });
const tool = (name, input, content, options) => { const b = call(name, input), messages = [said('assistant', [b])]; if (content !== undefined) messages.push(answered(b, content, options)); return presentMessages(messages, { busy: true })[0]; };
const until = async (read, what) => { for (let i = 0; i < 400; i++) { const v = await read(); if (v) return v; await new Promise(done => setTimeout(done, 5)); } throw new Error('Timed out: ' + what); };

test('tool rows use the panel’s words, and shortened text says how much is hidden', () => {
  const bash = tool('Bash', { command: 'a\nb\nc\nd\ne', description: 'Run it' }, 'x', { result: { stdout: Array.from({ length: 30 }, (_, i) => 'line ' + i).join('\n') + '\n', stderr: '' } });
  assert.deepEqual([bash.name, bash.subject, bash.sign, bash.in, bash.out[0], bash.out[1].split('\n').length, bash.status, bash.fold, bash.state], ['Bash', 'Run it', '$', ['a\nb\nc', 2], 25, 5, '30 lines', true, 'done']);
  const failed = tool('Bash', { command: 'make' }, 'Exit code 2\n' + 'e\n'.repeat(40), { error: true }); assert.deepEqual([failed.state, failed.status, failed.subject, failed.out[1]], ['error', 'Exit code 2', 'make', 27]); assert.equal(failed.fold, undefined);
  assert.deepEqual([tool('Bash', { command: 'sleep 9' }).state, tool('Bash', { command: 'x' }, '(Bash completed with no output)', { result: { stdout: '' } }).out], ['running', ['No output']]);
  const edit = tool('Edit', { file_path: 'E:\\p\\src\\a.mjs', old_string: 'x', new_string: 'y\nz' }, 'ok', { result: { structuredPatch: [{ oldStart: 7, oldLines: 2, newStart: 7, newLines: 3, lines: [' k', '-x', '+y', '+z'] }] } });
  assert.deepEqual([edit.subject, edit.extra, edit.added, edit.removed, edit.diff], ['a.mjs', 'p/src', 2, 1, [[' ', 7, 'k'], ['-', 8, 'x'], ['+', 8, 'y'], ['+', 9, 'z']]]);
  assert.deepEqual([tool('Write', { file_path: 'n.txt', content: 'one\ntwo\n' }, 'ok', { result: { type: 'create', structuredPatch: [] } }).status, tool('Grep', { pattern: 'q', path: 'src' }, 'a', { result: { mode: 'files_with_matches', numFiles: 1, filenames: ['a'] } }).subject], ['2 lines', '"q" (in src)']);
  const mcp = tool('mcp__github__search_issues', { query: 'crash' }, 'found'); assert.deepEqual([mcp.name, mcp.subject, mcp.extra], ['github MCP ·', 'search issues', 'crash']);
  assert.equal(tool('SomeNewTool', { a: 1 }, 'ok').name, 'Some new tool', 'a tool this version does not know still shows');
  const declined = tool('Edit', { file_path: 'a', old_string: 'x', new_string: 'y' }, "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). The user provided the following reason for the rejection:  no tabs", { error: true });
  assert.deepEqual([declined.status, declined.out], ['Declined', ['Reason: no tabs']]);
});

test('reads in a row share one line, short silent thoughts are left out, and system texts never show', () => {
  const [a, b, c] = ['a', 'b', 'c'].map(n => call('Read', { file_path: `/x/${n}.ts` }));
  const items = presentMessages([said('user', '<ide_opened_file>The user opened the file C:\\w\\app.js in the IDE. This may or may not be related.</ide_opened_file>\nhello<system-reminder>secret</system-reminder>'),
    said('assistant', [{ type: 'thinking' }], { thinkingMs: 2000 }), said('assistant', [a]), answered(a, 'x'), said('assistant', [b]), answered(b, 'x'), said('assistant', [{ type: 'thinking' }], { thinkingMs: 17200 }), said('assistant', [c]), answered(c, 'no', { error: true }),
    said('user', 'Caveat', { meta: true }), said('user', '<task-notification><status>failed</status><summary>Background command "npm test" failed with exit code 1</summary></task-notification>'), said('user', '[Request interrupted by user]'), said('assistant', [{ type: 'text', text: 'done' }])]);
  assert.deepEqual(items.map(i => [i.t, i.text ?? i.subject]), [['user', 'hello'], ['tool', 'a.ts, b.ts'], ['thinking', 'Thought for 17s'], ['tool', 'c.ts'], ['note', 'Command “npm test” Exit code 1'], ['note', 'Interrupted'], ['text', 'done']]);
  const under = presentMessages([said('assistant', [a]), answered(a, 'x'), said('assistant', [b])], { busy: true, waitingFor: null }); assert.deepEqual(under.map(i => [i.subject, i.state]), [['a.ts, b.ts', 'running']], 'one under way is in the line already');
  const reply = (id, content) => said('assistant', [content], { message: { role: 'assistant', id, content: [content] } }), say = text => ({ type: 'text', text });
  assert.deepEqual(presentMessages([reply('m0', say('cut off before')), said('user', 'q'), reply('m1', { type: 'thinking' }), reply('m1', say('one')), reply('m1', b), reply('m1', say('two'))]).filter(i => i.t === 'text').map(i => i.k.replace(/^[0-9a-f-]{36}$/, 'uuid')), ['uuid', 'm1:1', 'm1:3'], 'the keys texts have while they are written');
  assert.deepEqual(items[0].chips, ['app.js']); assert.ok(!JSON.stringify(items).includes('secret'));
});

test('a permission card shows all of what is approved and exactly which rule would be added', () => {
  const long = 'echo ' + 'x'.repeat(9000), card = presentPermission({ id: 'p', tool: 'Bash', input: { command: long, description: 'Say x' }, suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run test:unit -- --watch' }], behavior: 'allow', destination: 'localSettings' }] });
  assert.equal(card.command, long, 'never shortened'); assert.equal(card.title, 'Allow this bash command?');
  assert.deepEqual([card.always.text, card.always.destination, card.always.rules], ['Yes, allow npm run test:unit…', 'localSettings', ['Bash(npm run test:unit -- --watch)']]);
  const edits = Array.from({ length: 300 }, (_, i) => 'l' + i).join('\n'); assert.equal(presentPermission({ id: 'e', tool: 'Write', input: { file_path: '/a/b.txt', content: edits }, suggestions: [{ type: 'setMode', mode: 'acceptEdits' }] }).diff.length, 300);
  assert.equal(presentPermission({ id: 'e', tool: 'Edit', input: {}, suggestions: [{ type: 'setMode', mode: 'acceptEdits' }] }).always.text, 'Yes, allow all edits and deletes this session');
  assert.equal(presentPermission({ id: 'e', tool: 'Edit', input: {}, suggestions: [{ type: 'setMode', mode: 'bypassPermissions' }] }).always, null);
  assert.deepEqual(presentPermission({ id: 'e', tool: 'ExitPlanMode', input: { plan: '# P' }, suggestions: [] }).choices.map(c => c[0]), ['acceptEdits', 'default']);
  assert.deepEqual(presentLimit({ status: 'allowed_warning', rateLimitType: 'five_hour', utilization: .82, resetsAt: 1800000000 }), { level: 'warning', text: 'You’ve used 82% of your 5-hour limit', resetsAt: 1800000000000 });
});

// A phone's copy of a view, kept up to date from the differences alone.
class Mirror {
  constructor() { this.items = new Map(); this.order = []; this.log = []; }
  load({ items, status }) { this.items = new Map(items.map(i => [i.k, i])); this.order = items.map(i => i.k); this.status = status; }
  push(p) { this.log.push(p); for (const i of p.set ?? []) this.items.set(i.k, i); for (const [k, text] of p.append ?? []) this.items.set(k, { ...this.items.get(k), text: this.items.get(k).text + text }); if (p.order) this.order = p.order; if (p.status) this.status = p.status; }
  list() { return this.order.map(k => this.items.get(k)); }
}
function live(transcript = []) {
  const feed = new LiveFeed(), queue = []; let wake; const push = e => { queue.push(e); wake?.(); };
  const connect = async () => { push({ kind: 'snapshot', runtime: { activity: 'idle', model: 'claude-opus-5-6', connected: true }, ...structuredClone(feed.snapshot()) }); feed.subscribe(e => push(structuredClone(e)));
    return { state: 'live', act: async input => ({ status: 'sent', input }), close() {}, stream: (async function* () { while (true) { while (queue.length) yield queue.shift(); await new Promise(done => { wake = done; }); } })() }; };
  const view = new SessionView({ id: 's', transcript: async () => 'file', connect, readPageImpl: async () => ({ messages: transcript, cursor: null }), statImpl: async () => 1 });
  return { feed, view, push };
}

test('the phone’s copy, built from differences, always equals the view, and nothing shows twice', async () => {
  for (const name of ['basic', 'control', 'settings']) {
    const { feed, view } = live(), phone = new Mirror(); phone.load(await view.attach(phone));
    for (const [direction, m] of await recording(name)) { feed[direction === 'in' ? 'host' : 'child'](m); await new Promise(done => setImmediate(done)); view.flushNow(); }
    await until(() => phone.status.busy === false && phone.status.queue.length === 0, 'the end of the turn'); view.flushNow();
    const fresh = new Mirror(); fresh.load(await view.attach(fresh)); assert.deepEqual(phone.list(), fresh.list(), name);
    const texts = phone.list().filter(i => i.t === 'text').map(i => i.text); assert.equal(new Set(texts).size, texts.length, name); assert.ok(phone.list().every(i => !i.live));
    assert.equal(new Set(phone.order).size, phone.order.length, name);
    if (name === 'basic') { assert.deepEqual(phone.list().map(i => i.t), ['user', 'text', 'tool', 'user', 'text']); assert.ok(phone.log.some(p => p.append), 'streamed text arrives in pieces'); assert.ok(phone.log.some(p => p.status?.permissions.length === 1)); }
    if (name === 'control') assert.deepEqual(phone.list().filter(i => i.t === 'user').map(i => i.text.replace(/\n+/g, '|')), ['Use the Bash tool to run exactly: sleep 20', 'Reply with the word BBB.|Write a 300 word story about a lighthouse, no tools.'], 'merged prompts show once, the one taken back not at all');
    view.detach(phone); view.detach(fresh);
  }
});

test('a prompt shows as soon as Claude takes it, and history already in the transcript is not repeated', async () => {
  const lines = await recording('basic'), first = lines.find(([d, m]) => d === 'in' && m.type === 'user')[1];
  const { feed, view } = live(), phone = new Mirror(); phone.load(await view.attach(phone));
  feed.host(first); feed.child({ type: 'command_lifecycle', command_uuid: first.uuid, state: 'started' }); await until(() => phone.list().length, 'prompt');
  assert.deepEqual([phone.list()[0].t, phone.status.busy], ['user', true]); view.detach(phone);

  const old = said('user', 'old'), reply = said('assistant', [{ type: 'text', text: 'hi' }]), again = live([old, reply]);
  again.feed.child({ type: 'user', uuid: old.uuid, timestamp: old.at, message: { role: 'user', content: 'old' } });
  const seen = await again.view.attach(phone); assert.deepEqual(seen.items.map(i => i.text), ['old', 'hi']); again.view.detach(phone);
});

test('a call that takes long to write shows after two seconds, keeps count, and becomes the call itself', async () => {
  let now = 1000; const view = new SessionView({ id: 's', now: () => now }), phone = new Mirror(), rows = () => { clearTimeout(view.writingTimer); view.writingTimer = null; view.watchWriting(); return new Promise(done => setTimeout(done, 5)); };
  view.mode = 'live'; view.phones.add(phone); view.readTail = async () => {}; const write = (name, text, key = 'main:1') => { view.event({ kind: 'block', partial: { key, parent: null, id: 'm', index: 1, type: 'tool_use', toolId: 'call', name, text: '', at: now } }); view.event({ kind: 'delta', key, text }); };
  write('Write', '{"file_path": "C:\\\\p\\\\src\\\\a.mjs", "content": "one\\ntwo \\\\n not a line\\nthree'); view.flushNow(); assert.deepEqual(phone.list(), [], 'a short one never shows');
  now += 2000; await rows(); view.flushNow(); assert.deepEqual(phone.list(), [{ k: 'call', t: 'tool', name: 'Write', state: 'writing', subject: 'a.mjs', extra: 'p/src', note: '2 lines so far' }]);
  const before = phone.log.length; view.event({ kind: 'delta', key: 'main:1', text: '\\n\\n' }); view.flushNow(); assert.equal(phone.log.length, before, 'not with every piece');
  view.partials.get('main:1').row = null; await rows(); view.flushNow(); assert.equal(phone.list()[0].note, '4 lines so far');
  view.event({ kind: 'message', message: said('assistant', [call('Write', { file_path: 'C:\\p\\src\\a.mjs', content: 'x' }, 'call')], { message: { role: 'assistant', id: 'm', content: [call('Write', { file_path: 'a.mjs', content: 'x' }, 'call')] } }) }); view.flushNow();
  assert.deepEqual(phone.list().map(i => [i.k, i.state === 'writing']), [['call', false]]); assert.equal(view.partials.size, 0);
  for (const [name, text, plan, expected] of [['Bash', '{"command": "ls', false, ['Writing the command…', undefined]], ['Bash', '{"command": "a\\nb', false, ['Writing the command…', '1 line so far']], ['Edit', '{"file_path": "/x/b.ts", "old_string": "a\\nb', false, ['b.ts', 'Writing the change…']],
    ['Write', '{"file_path": "/x/b.ts", "content": "', true, ['Writing the file…', undefined]], ['Write', '{"file_path": "/x/b.ts", "content": "a\\n', true, ['', '1 line so far']], ['Write', '{"file_pa', false, ['Writing the file…', undefined]]]) {
    const row = presentWriting({ type: 'tool_use', toolId: 't', name, text }, { plan }); assert.deepEqual([row.subject, row.note], expected, name + text);
  }
  write('Grep', '{"pattern": "x'); now += 9000; await rows(); view.flushNow(); assert.equal(phone.list().length, 1, 'other calls show when complete, as in the panel'); view.stop();
});

test('the command list leaves out what a phone cannot use, and clearing is refused', async () => {
  const view = new SessionView({ id: 's' }), command = (name, description = '', extra = {}) => ({ name, description, hint: '', ...extra });
  view.options.commands = [command('usage', '', { builtin: true }), command('__remote-workflow', '', { builtin: true }), command('agents', '(removed) Ask Claude', { builtin: true }), command('clear', '', { builtin: true }), command('apple-design')];
  assert.deepEqual(view.commands(), [{ name: 'apple-design', description: '', hint: '', builtin: true }, { name: 'usage', description: '', hint: '', builtin: true }].map((c, i) => ({ ...c, builtin: i === 1 })));
  view.options.commands = [command('usage')]; assert.deepEqual(view.commands(), [{ name: 'usage', description: '', hint: '' }], 'a panel from before does not say which are built in');
  const a = api(); await a.ask('open', { session: a.id });
  assert.match((await a.ask('act', { session: a.id, action: 'send', text: ' /clear now' })).error, /在电脑上清空/); assert.equal((await a.ask('act', { session: a.id, action: 'send', text: '/clearly not' })).result.status, 'sent');
});

test('the cache countdown starts at the request, takes its length from the last write, and stops at a compaction', () => {
  const view = new SessionView({ id: 's' }), at = s => new Date(Date.parse('2026-12-30T10:00:00Z') + s * 1000).toISOString(), use = u => ({ input: 5, cacheRead: 0, cacheWrite: 0, write1h: 0, write5m: 0, ...u });
  const asked = { ...said('user', 'q'), at: at(0) }, first = { ...said('assistant', []), at: at(30) }; first.message.usage = use({ cacheWrite: 1000, write1h: 1000 });
  view.messages = [asked, first]; assert.deepEqual(view.cache(), { ttl: 3600e3, from: Date.parse(at(0)), tokens: 1005 });
  const more = { ...said('user', 'q2'), at: at(100) }, second = { ...said('assistant', []), at: at(110) }; second.message.usage = use({ cacheRead: 1005 });
  view.messages.push(more, second); assert.deepEqual(view.cache(), { ttl: 3600e3, from: Date.parse(at(100)), tokens: 1010 }, 'a read keeps the length of the earlier write');
  view.messages.push({ type: 'system', subtype: 'compact_boundary', uuid: 'c' }); assert.equal(view.cache().compacted, true);
  view.messages = [asked]; assert.equal(view.cache(), null);
});

test('waiting for an answer does not count as working time', () => {
  let now = 1000; const view = new SessionView({ id: 's', now: () => now }); view.changed = () => {}; view.mode = 'live';
  view.event({ kind: 'turn', startedAt: 1000 }); now = 6000; view.event({ kind: 'permission', entry: { id: 'p', tool: 'Bash', input: {}, suggestions: [] } });
  now = 66000; view.event({ kind: 'permission-closed', id: 'p' }); now = 70000;
  assert.equal(now - view.status().turnStartedAt, 9000);
});

function api({ stream } = {}) {
  const id = randomUUID(), done = [], source = live([said('user', 'hello')]);
  const phones = new PhoneApi({ sessions: async () => [{ id, name: 'S' }], about: () => ({ computer: 'DESK' }), open: () => ({ transcript: async () => 'f', readPageImpl: async () => ({ messages: [said('user', 'hello')], cursor: null }), statImpl: async () => 1, connect: stream === false ? async () => ({ state: 'outdated' }) : source.view.connect }),
    maintenance: { compact: async (session, device) => { done.push(['compact', session, device.name]); return { status: 'started' }; }, stop: async () => ({}), auto: async (s, enabled) => ({ enabled }) } });
  const sent = []; let closed = false; const phone = phones.connect({ device: { id: 'd', name: 'Pixel' }, send: m => sent.push(m), close: () => { closed = true; } }); let next = 0;
  const ask = async (op, input = {}) => { const n = ++next; phone.receive({ id: n, op, ...input }); return until(() => sent.find(m => m.id === n), op); };
  return { id, phones, phone, ask, sent, done, closed: () => closed };
}

test('a phone can open listed sessions only, and act only on one it has open', async () => {
  const a = api();
  assert.equal((await a.ask('about')).result.computer, 'DESK');
  assert.match((await a.ask('act', { session: a.id, action: 'send', text: 'x' })).error, /先打开/); assert.match((await a.ask('compact', { session: a.id })).error, /先打开/);
  assert.match((await a.ask('open', { session: randomUUID() })).error, /找不到/); assert.match((await a.ask('open', { session: '../../etc' })).error, /无效/);
  assert.equal((await a.ask('open', { session: a.id })).result.items[0].text, 'hello');
  const acted = (await a.ask('act', { session: a.id, action: 'send', text: 'hi' })).result.input; assert.deepEqual([acted.text, acted.device], ['hi', 'Pixel']);
  for (const bad of [{ action: 'exec' }, { action: 'constructor' }, {}]) assert.ok((await a.ask('act', { session: a.id, ...bad })).error);
  assert.deepEqual((await a.ask('compact', { session: a.id })).result, { status: 'started' }); assert.deepEqual(a.done, [['compact', a.id, 'Pixel']]);
  for (const op of ['eval', '__proto__', 'constructor', 'toString', 'receive']) assert.ok((await a.ask(op)).error, op);
  await a.ask('close', { session: a.id }); assert.equal(a.phones.views.size, 0, 'nothing is read while nobody watches'); assert.match((await a.ask('older', { session: a.id, cursor: { offset: 0, want: null } })).error, /先打开/);
  a.phone.receive({ op: 'about' }); assert.equal(a.closed(), true, 'a malformed request ends the connection'); a.phones.close();
});

test('a panel from an older version can be read but not operated', async () => {
  const a = api({ stream: false }), opened = (await a.ask('open', { session: a.id })).result;
  assert.deepEqual([opened.status.mode, opened.status.canAct, opened.items.length], ['outdated', false, 1]); assert.match((await a.ask('act', { session: a.id, action: 'send', text: 'x' })).error, /重开/); a.phones.close();
});

test('the full text of a shortened call can be read', () => {
  const b = call('Bash', { command: 'x\n'.repeat(50) }), messages = [said('assistant', [b]), answered(b, 'y\n'.repeat(90))];
  assert.equal(fullText(messages, b.id).out.length, 180); assert.throws(() => fullText(messages, 'nope'));
});
