import test from 'node:test';
import assert from 'node:assert/strict';
import { islandState, visibleSessions, islandAlerts, percentOf, keepOrder, messageAlert } from '../public/island-state.mjs';
import { usageView } from '../public/ui-state.mjs';
import { ringLevel } from '../public/context-ring.mjs';

const now = Date.parse('2026-12-02T14:00:00Z');
const at = minutes => new Date(now - minutes * 60000).toISOString();
const sample = (client, id, extra = {}) => ({ observedAt: at(0), session: { client, id, address: `${client}:${id}`, name: id, updatedAt: at(1), ...extra.session },
  runtime: extra.runtime || { connected: false }, usage: extra.usage || null, cycle: extra.cycle || null, restartConsent: extra.restartConsent || null, policy: null });

test('island states follow the runtime, native status, Codex CLI records and maintenance', () => {
  assert.equal(islandState(sample('claude', 'a', { runtime: { connected: true, activity: 'running' } }), now), 'running');
  assert.equal(islandState(sample('claude', 'a', { runtime: { connected: true, activity: 'waiting_permission' } }), now), 'attention');
  const waiting = sample('claude', 'a', { runtime: { connected: true, activity: 'idle', backgroundTasks: 1 } });
  assert.equal(islandState(waiting, now), 'running', 'a background task counts as working, as on the management page');
  assert.equal(islandState(waiting, now, false), 'idle', 'unless the user switched that off');
  assert.equal(visibleSessions([waiting], now, 8, false)[0].state, 'idle');
  assert.equal(islandState(sample('claude', 'a', { session: { live: true, nativeActivity: 'idle' } }), now), 'idle');
  assert.equal(islandState(sample('codex', 'c', { usage: { recordedTurnState: 'task_started', recordedAt: at(3) } }), now), 'running');
  assert.equal(islandState(sample('codex', 'c', { usage: { recordedTurnState: 'task_started', recordedAt: at(30) } }), now), null, 'a stale unfinished turn is not shown as working');
  assert.equal(islandState(sample('claude', 'a', { runtime: { connected: true, activity: 'quota_limited' } }), now), 'quota');
  assert.equal(islandState(sample('codex', 'm', { cycle: { state: 'compacting' }, runtime: { connected: true, activity: 'running' } }), now), 'maintaining');
  const open = { session: { live: true } };
  assert.equal(islandState(sample('codex', 'm', { ...open, cycle: { state: 'waiting_client' }, restartConsent: 'pending' }), now), 'attention', 'a restart waits for the user');
  assert.equal(islandState(sample('codex', 'm', { ...open, cycle: { state: 'needs_attention' } }), now), 'attention', 'a stopped maintenance needs the user');
  assert.equal(islandState(sample('codex', 'm', { ...open, cycle: { state: 'user_intervened' } }), now), 'paused');
  assert.equal(islandState(sample('codex', 'm', { ...open, cycle: { state: 'writing_handoff' } }), now), 'maintaining');
  // An OpenCode session from an old cycle, OpenCode not running: the monitor
  // reports it offline and the island leaves it out, even with a restart pending.
  assert.equal(islandState(sample('opencode', 'o', { cycle: { state: 'needs_attention' }, restartConsent: 'pending' }), now), null, 'a closed session is not shown');
  assert.equal(islandState(sample('codex', 'm', { cycle: { state: 'waiting_client' } }), now), null);
  assert.equal(islandState({ ...sample('claude', 'a', { runtime: { connected: true, activity: 'running' } }), observedAt: at(5) }, now), null, 'old snapshots are ignored');
  assert.equal(islandState(sample('claude', 'a'), now), null, 'an offline session is not shown');
});

test('the island lists what needs you first, then work, and leaves out old idle sessions', () => {
  const list = visibleSessions([
    sample('claude', 'idle-old', { session: { live: true, nativeActivity: 'idle', updatedAt: at(400) } }),
    sample('claude', 'idle-new', { session: { live: true, nativeActivity: 'idle', updatedAt: at(5) } }),
    sample('claude', 'working', { runtime: { connected: true, activity: 'running' }, usage: { usedTokens: 50, contextWindowTokens: 200 } }),
    sample('claude', 'asking', { runtime: { connected: true, activity: 'waiting_input' } }),
  ], now);
  assert.deepEqual(list.map(e => e.name), ['asking', 'working', 'idle-new']);
  assert.equal(list[1].percent, 25);
  assert.equal(percentOf({ usedPercent: 61.5 }), 61.5); assert.equal(percentOf({}), null);
});

test('alerts fire on a finished turn, a new request and a maintenance start, never on the first reading', () => {
  const entry = (address, state) => ({ address, state });
  assert.deepEqual(islandAlerts(null, [entry('a', 'attention')]), []);
  const previous = new Map([['a', 'running'], ['b', 'idle'], ['c', 'running']]);
  const alerts = islandAlerts(previous, [entry('a', 'idle'), entry('b', 'attention'), entry('c', 'maintaining')]);
  assert.deepEqual(alerts.map(a => [a.kind, a.entry.address, a.sticky]), [['attention', 'b', true], ['done', 'a', false], ['maintaining', 'c', false]]);
  assert.deepEqual(islandAlerts(new Map([['a', 'idle']]), [entry('a', 'idle')]), [], 'no change, no alert');
});

test('ring levels follow the two thresholds', () => {
  assert.equal(ringLevel(30, { soft: 50, hard: 80 }), 'normal');
  assert.equal(ringLevel(50, { soft: 50, hard: 80 }), 'warm');
  assert.equal(ringLevel(85, { soft: 50, hard: 80 }), 'high');
  assert.equal(ringLevel(null), 'unknown');
});

test('rows keep their places whatever their state does; newcomers join at the end; a short absence keeps the place', () => {
  const order = new Map(), e = (address, state) => ({ address, state });
  assert.deepEqual(keepOrder([e('a', 'attention'), e('b', 'running'), e('c', 'idle')], order, now).map(x => x.address), ['a', 'b', 'c'], 'the first reading keeps the given order');
  // States change and the priority sort would reshuffle them; the rows stay put.
  assert.deepEqual(keepOrder([e('c', 'attention'), e('a', 'idle'), e('b', 'running')], order, now + 1000).map(x => x.address), ['a', 'b', 'c']);
  assert.deepEqual(keepOrder([e('d', 'attention'), e('b', 'running'), e('a', 'idle')], order, now + 2000).map(x => x.address), ['a', 'b', 'd'], 'a newcomer joins at the end');
  assert.deepEqual(keepOrder([e('c', 'running'), e('d', 'idle'), e('a', 'idle')], order, now + 3000).map(x => x.address), ['a', 'c', 'd'], 'c gets its old place back');
  keepOrder([e('a', 'idle')], order, now + 3000 + 600001);
  assert.deepEqual([...order.keys()], ['a'], 'places of sessions gone longer than ten minutes are forgotten');
  assert.deepEqual(keepOrder([e('c', 'idle'), e('a', 'idle')], order, now + 3000 + 600002).map(x => x.address), ['a', 'c']);
});

test('a session without a current reading shows the last one kept, on the island and on the page', () => {
  const [entry] = visibleSessions([{ ...sample('antigravity', 'kept', { runtime: { connected: true, activity: 'idle' } }), lastUsage: { usedTokens: 30, contextWindowTokens: 120 } }], now);
  assert.equal(entry.percent, 25);
  assert.deepEqual(usageView({ usage: null, lastUsage: { usedTokens: 30, contextWindowTokens: 120 } }), { usage: { usedTokens: 30, contextWindowTokens: 120 }, percent: 25, stale: true });
  assert.equal(usageView({ usage: { usedPercent: 40 }, lastUsage: { usedTokens: 1, contextWindowTokens: 2 } }).stale, false, 'a current reading wins');
  assert.deepEqual(usageView(null), { usage: null, percent: null, stale: false });
});

test('a message shows once, only while fresh, only between two named ends, and not when it failed', () => {
  const seen = new Set(), message = (id, extra = {}) => ({ id, status: 'pending', createdAt: at(0), from: { client: 'claude', name: 'A', address: 'claude:a' }, to: { client: 'codex', name: 'B', address: 'codex:b' }, ...extra });
  assert.deepEqual(messageAlert(message('m1'), seen, now), { from: message('m1').from, to: message('m1').to, external: false });
  assert.equal(messageAlert(message('m1', { status: 'submitted' }), seen, now), null, 'the update of a message already shown');
  assert.equal(messageAlert(message('m2', { createdAt: at(5) }), seen, now), null, 'an old message whose status changed');
  assert.equal(messageAlert(message('m3', { status: 'failed' }), seen, now), null);
  assert.equal(messageAlert({ id: 'm4' }, seen, now), null, 'an older service sends the id only');
  assert.equal(messageAlert(message('m5', { external: true }), seen, now).external, true);
  for (let i = 0; i < 300; i++) messageAlert(message('x' + i), seen, now);
  assert.ok(seen.size <= 200, 'remembers a bounded number of ids');
});

test('a message event names who wrote to whom, never what', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises'), { join } = await import('node:path'), { tmpdir } = await import('./fixtures/temporary-directory.mjs');
  const { startServer } = await import('../src/http-server.mjs');
  const root = await mkdtemp(join(tmpdir(), 'plexus-message-event-'));
  const server = await startServer({ root, port: 0, startMonitoring: false });
  const controller = new AbortController();
  t.after(async () => { controller.abort(); await server.close(); await rm(root, { recursive: true, force: true }); });
  const response = await fetch(server.url + '/api/events', { signal: controller.signal }), reader = response.body.getReader();
  await reader.read(); // ": connected"
  const party = (client, id, name) => ({ client, id, name, cwd: root, address: `${client}:${id}` });
  const record = { id: 'msg-1', createdAt: new Date().toISOString(), status: 'pending', from: party('claude', 'aaaaaaaa', '评审'), to: party('codex', 'bbbbbbbb', '实现'), text: 'secret body' };
  server.store.create(record); server.service.onMessage(record.id);
  let text = '';
  while (!text.includes('\n\n')) text += new TextDecoder().decode((await reader.read()).value);
  assert.match(text, /^event: message\n/);
  const data = JSON.parse(text.split('\n').find(line => line.startsWith('data: ')).slice(6));
  assert.deepEqual(data, { id: 'msg-1', status: 'pending', createdAt: record.createdAt,
    from: { client: 'claude', name: '评审', address: 'claude:aaaaaaaa' }, to: { client: 'codex', name: '实现', address: 'codex:bbbbbbbb' } });
  assert.doesNotMatch(text, /secret body/);
});
