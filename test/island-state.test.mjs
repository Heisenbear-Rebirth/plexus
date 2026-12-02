import test from 'node:test';
import assert from 'node:assert/strict';
import { islandState, visibleSessions, islandAlerts, percentOf } from '../public/island-state.mjs';
import { ringLevel } from '../public/context-ring.mjs';

const now = Date.parse('2026-12-02T14:00:00Z');
const at = minutes => new Date(now - minutes * 60000).toISOString();
const sample = (client, id, extra = {}) => ({ observedAt: at(0), session: { client, id, address: `${client}:${id}`, name: id, updatedAt: at(1), ...extra.session },
  runtime: extra.runtime || { connected: false }, usage: extra.usage || null, cycle: extra.cycle || null, restartConsent: extra.restartConsent || null, policy: null });

test('island states follow the runtime, native status, Codex CLI records and maintenance', () => {
  assert.equal(islandState(sample('claude', 'a', { runtime: { connected: true, activity: 'running' } }), now), 'running');
  assert.equal(islandState(sample('claude', 'a', { runtime: { connected: true, activity: 'waiting_permission' } }), now), 'attention');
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
