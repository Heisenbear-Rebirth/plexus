import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ContextMonitor } from '../src/context-monitor.mjs';
import { ManagementStore, sessionKey } from '../src/management-store.mjs';

for (const pausedState of ['needs_attention', 'user_intervened']) test(`monitor refreshes ${pausedState} sessions without resuming maintenance, even when discovery omits them`, async t => {
  const root = await mkdtemp(join(resolve('.plexus'), 'monitor-paused-'));
  const store = await new ManagementStore(join(root, '.plexus')).init();
  const session = { client: 'opencode', id: randomUUID(), cwd: root, live: true, status: 'connected' };
  const cycle = store.createCycle({ session, state: pausedState, previousState: 'restoring', reason: '等待人工检查' });
  store.saveSnapshot(session, { session, runtime: { connected: false, activity: 'offline' } });
  let connected = true, reads = 0;
  const monitor = new ContextMonitor({ store, service: { sessions: async () => ({ sessions: [] }) },
    runtimeFactory: () => ({ status: async () => { reads++; return { connected, activity: connected ? 'idle' : 'offline', usage: {} }; },
      sendControl() { assert.fail('Paused maintenance must not submit control messages'); }, close() {} }) });
  t.after(async () => { monitor.close(); store.close(); assert.ok(root.startsWith(resolve('.plexus') + sep)); await rm(root, { recursive: true, force: true }); });
  await monitor.observeAll();
  assert.equal(store.getSnapshot(session).runtime.connected, true);
  assert.equal(store.getSnapshot(session).session.live, false, 'a session discovery did not find is not reported live from the saved cycle record');
  await monitor.observeAll(); assert.equal(reads, 1, 'paused sessions share observation throttling');
  connected = false; monitor.nextSampleAt.set(sessionKey(session), 0); await monitor.observeAll();
  assert.equal(store.getSnapshot(session).runtime.connected, false); assert.equal(reads, 2);
  assert.deepEqual(store.cycle(cycle.id), cycle);
  assert.equal(store.mailbox(sessionKey(session)).locked_cycle, cycle.id);
});

test('a session that loses its reading keeps the last one apart, saved, and decisions never use it', async t => {
  const root = await mkdtemp(join(resolve('.plexus'), 'monitor-last-usage-'));
  const dataDirectory = join(root, '.plexus'), session = { client: 'antigravity', id: randomUUID(), cwd: root, live: true };
  let store = await new ManagementStore(dataDirectory).init(), connected = true;
  const reading = { usedTokens: 60000, contextWindowTokens: 200000, measuredAt: '2026-12-05T01:00:00.000Z' };
  const factory = () => ({ status: async () => connected ? { connected: true, activity: 'idle', usage: reading } : { connected: false, activity: 'offline' }, close() {} });
  let monitor = new ContextMonitor({ store, service: { sessions: async () => ({ sessions: [] }) }, runtimeFactory: factory });
  t.after(async () => { monitor.close(); store.close(); assert.ok(root.startsWith(resolve('.plexus') + sep)); await rm(root, { recursive: true, force: true }); });
  await monitor.sample(session);
  assert.deepEqual(store.getSnapshot(session).usage, reading); assert.equal(store.getSnapshot(session).lastUsage, undefined);
  connected = false; await monitor.sample(session);
  let saved = store.getSnapshot(session);
  assert.equal(saved.usage, null, 'no current reading is invented');
  assert.deepEqual(saved.lastUsage, reading, 'the last reading is kept with its own time');
  assert.notEqual(saved.decision.action, 'trigger');
  // Still there after the service restarts, and after more readings that find nothing.
  monitor.close(); store.close();
  store = await new ManagementStore(dataDirectory).init(); monitor = new ContextMonitor({ store, service: { sessions: async () => ({ sessions: [] }) }, runtimeFactory: factory });
  await monitor.sample(session); await monitor.sample(session);
  assert.deepEqual(store.getSnapshot(session).lastUsage, reading);
  // A new reading replaces it.
  connected = true; await monitor.sample(session);
  saved = store.getSnapshot(session); assert.deepEqual(saved.usage, reading); assert.equal(saved.lastUsage, undefined);
});

test('a closed session idle for long is read once a minute, but at once when discovery sees it change', async t => {
  const root = await mkdtemp(join(resolve('.plexus'), 'monitor-dormant-'));
  const store = await new ManagementStore(join(root, '.plexus')).init();
  const session = { client: 'opencode', id: randomUUID(), cwd: root, live: false, status: 'offline', updatedAt: '2026-01-01T00:00:00.000Z' };
  let reads = 0;
  const monitor = new ContextMonitor({ store, service: { sessions: async () => ({ sessions: [{ ...session }] }) },
    runtimeFactory: () => ({ status: async () => { reads++; return { connected: false, activity: 'offline' }; }, close() {} }) });
  t.after(async () => { monitor.close(); store.close(); assert.ok(root.startsWith(resolve('.plexus') + sep)); await rm(root, { recursive: true, force: true }); });
  await monitor.observeAll(); assert.equal(reads, 1);
  const next = monitor.nextSampleAt.get(sessionKey(session)) - Date.now();
  assert.ok(next > 50000 && next <= 60000, 'next reading in about a minute');
  monitor.discoveryAt = 0; await monitor.observeAll(); assert.equal(reads, 1, 'nothing changed: not read again');
  session.updatedAt = new Date().toISOString(); monitor.discoveryAt = 0; await monitor.observeAll();
  assert.equal(reads, 2, 'discovery saw it write: read at once');
  const soon = monitor.nextSampleAt.get(sessionKey(session)) - Date.now();
  assert.ok(soon > 5000 && soon <= 10000, 'recently active: every 10 s again');
});
