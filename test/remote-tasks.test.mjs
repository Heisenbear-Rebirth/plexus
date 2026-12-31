import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveFeed } from '../src/claude-live-feed.mjs';
import { SessionView } from '../src/remote/session-view.mjs';
import { presentMessages } from '../src/remote/present.mjs';

// The order and shape of these events were recorded from Claude Code 2.1.355:
// three commands in one message, the last one in the background.
const tick = () => new Promise(done => setImmediate(done));
const use = (id, name, input = {}, of = 'm1') => ({ type: 'assistant', uuid: 'u-' + id, message: { role: 'assistant', id: of, content: [{ type: 'tool_use', id, name, input: { command: 'x', description: id, ...input } }] } });
const answer = (id, content, result) => ({ type: 'user', uuid: 'a-' + id, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }, tool_use_result: result });
const system = (subtype, data) => ({ type: 'system', subtype, ...data });
const notice = (task, status) => ({ type: 'user', uuid: 'n-' + task, message: { role: 'user', content: `<task-notification>\n<task-id>${task}</task-id>\n<status>${status}</status>\n<summary>Background command "x" done</summary>\n</task-notification>` } });

async function follow(transcript = []) {
  const feed = new LiveFeed();
  const connect = async () => { const queue = []; let wake; const push = e => { queue.push(e); wake?.(); }; push({ kind: 'snapshot', runtime: { activity: 'running', connected: true }, ...structuredClone(feed.snapshot()) }); feed.subscribe(e => push(structuredClone(e)));
    return { state: 'live', close() {}, stream: (async function* () { while (true) { while (queue.length) yield queue.shift(); await new Promise(done => { wake = done; }); } })() }; };
  const open = async () => { const view = new SessionView({ id: 's', transcript: async () => 'file', connect, readPageImpl: async () => ({ messages: transcript, cursor: null }), statImpl: async () => 1 }); await view.attach({ push() {} }); return view; };
  const view = await open();
  const states = v => { v.flushNow(); return Object.fromEntries(v.order.map(k => v.sent.get(k).item).filter(i => i.t === 'tool').map(i => [i.subject, i.state])); };
  return { feed, view, open, states, tell: async (...messages) => { for (const m of messages) feed.child(m); await tick(); await tick(); return states(view); } };
}

test('commands of one message wait for each other, and one in the background shows until it ends', async t => {
  const { view, open, states, tell } = await follow(); t.after(() => view.stop());
  assert.deepEqual(await tell(use('First', 'Bash'), use('Second', 'Bash'), use('Third', 'Bash')), { First: 'running', Second: 'queued', Third: 'queued' });
  assert.deepEqual(await tell(system('task_started', { task_id: 't1', tool_use_id: 'First', is_backgrounded: false, task_type: 'local_bash' })), { First: 'running', Second: 'queued', Third: 'queued' });
  assert.deepEqual(await tell(system('task_notification', { task_id: 't1', tool_use_id: 'First', status: 'completed' }), answer('First', 'one', { stdout: 'one' })), { First: 'done', Second: 'running', Third: 'queued' });
  assert.deepEqual(await tell(answer('Second', 'two', { stdout: 'two' })), { First: 'done', Second: 'done', Third: 'running' });
  const left = await tell(system('background_tasks_changed', { tasks: [{ task_id: 't3' }] }), system('task_started', { task_id: 't3', tool_use_id: 'Third', is_backgrounded: true }), answer('Third', 'Command running in background with ID: t3. Output', { stdout: '', backgroundTaskId: 't3' }));
  assert.deepEqual(left, { First: 'done', Second: 'done', Third: 'background' });
  // A phone that opens the session now is told the same.
  const later = await open(); assert.equal(states(later).Third, 'background'); later.stop();
  assert.equal((await tell(system('task_updated', { task_id: 't3', patch: { status: 'completed' } }), system('background_tasks_changed', { tasks: [] }))).Third, 'done');
});

test('commands that run side by side are not called waiting, other calls do not hold them up, changes to files do', async t => {
  const { view, tell } = await follow(); t.after(() => view.stop());
  assert.deepEqual(await tell(use('a', 'Bash'), use('b', 'Bash'), use('g', 'Grep', { pattern: 'g' }), system('task_started', { task_id: 't', tool_use_id: 'b', is_backgrounded: false })), { a: 'running', b: 'running', '"g"': 'running' });
  assert.deepEqual(await tell(answer('a', ''), answer('b', ''), answer('g', ''), use('e', 'Edit', { file_path: 'e.js' }, 'm2'), use('f', 'Edit', { file_path: 'f.js' }, 'm2'), use('h', 'Grep', { pattern: 'h' }, 'm2')), { a: 'done', b: 'done', '"g"': 'done', 'e.js': 'running', 'f.js': 'queued', '"h"': 'queued' });
  assert.equal((await tell(use('other', 'Bash', {}, 'm3'))).other, 'running', 'only calls of the same message wait');
});

test('a call that is being checked, or whose request is not the first, waits too', async t => {
  const { feed, view, tell } = await follow(); t.after(() => view.stop());
  assert.equal((await tell(use('c', 'Bash'), system('permission_check_status', { status: 'checking', tool_use_id: 'c' }))).c, 'queued');
  assert.equal((await tell(system('task_started', { task_id: 't', tool_use_id: 'c', is_backgrounded: false }))).c, 'running');
  await tell(answer('c', ''), use('p', 'WebFetch', { url: 'p' }, 'm2'), use('q', 'WebFetch', { url: 'q' }, 'm2'));
  const ask = id => ({ type: 'control_request', request_id: 'r-' + id, request: { subtype: 'can_use_tool', tool_name: 'WebFetch', input: {}, tool_use_id: id } });
  const asked = await tell(ask('p'), ask('q')); assert.deepEqual([asked.p, asked.q], ['waiting', 'queued']); assert.ok(feed);
});

test('from the transcript alone, the notice about its end says what became of a command', () => {
  const state = (...rest) => presentMessages([use('x', 'Bash'), ...rest].map(m => ({ parent: null, at: null, ...m, result: m.tool_use_result, message: m.message })))[0];
  const moved = answer('x', 'Command was moved to the background (ID: t9) so that a message that arrived while it was running can reach you', { stdout: '', backgroundTaskId: 't9' });
  assert.deepEqual([state(moved).state, state(moved).out], ['neutral', ['Moved to the background']], 'nobody knows');
  assert.deepEqual(['completed', 'failed', 'killed'].map(s => state(moved, notice('t9', s)).state), ['done', 'error', 'stopped']);
  assert.equal(state(moved, notice('other', 'failed')).state, 'neutral');
});
