import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from './fixtures/temporary-directory.mjs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ManagementStore, sessionKey } from '../src/management-store.mjs';
import { SessionMailbox } from '../src/session-mailbox.mjs';
import { startServer } from '../src/http-server.mjs';

const party = (client, id, cwd) => ({ client, id, name: id, cwd, address: `${client}:${id}`, displayAddress: `${client}://${id}:${id}` });
const record = (from, to, text) => ({ id: randomUUID(), createdAt: new Date().toISOString(), status: 'pending', from, to, text });

// 2026-12-17: a session's queue stood still for hours behind held messages
// while every sender was told only "queued".
test('a message that cannot go out at once tells the sender why, and keeps the reason', async t => {
  const root = await mkdtemp(join(tmpdir(), 'plexus-why-')), store = await new ManagementStore(join(root, '.plexus')).init();
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const a = party('antigravity', 'aaaaaaaa', root), b = party('claude', 'bbbbbbbb', root), key = sessionKey(b);
  const delivered = [];
  const mailbox = new SessionMailbox({ store, admissionWaitMs: 200, deliverMessage: async m => { delivered.push(m.text); return { status: 'submitted' }; } });
  store.mailbox(key); store.sql('UPDATE mailboxes SET blocked=1 WHERE session_key=?').run(key);
  const blocked = await mailbox.send(record(a, b, 'behind an unknown delivery'));
  assert.equal(blocked.status, 'queued'); assert.match(blocked.detail, /投递结果不明/);
  assert.equal(store.getMessage(blocked.id).detail, blocked.detail, 'the page shows the same reason');
  store.sql('UPDATE mailboxes SET blocked=0 WHERE session_key=?').run(key);
  store.saveSnapshot(b, { session: b, runtime: { quota: { kind: 'five_hour' } }, observedAt: new Date().toISOString() });
  assert.match((await mailbox.send(record(a, b, 'out of quota'))).detail, /额度不足/);
  store.saveSnapshot(b, { session: b, runtime: { connected: true }, observedAt: new Date().toISOString() });
  const sent = await mailbox.send(record(a, b, 'clear'));
  assert.equal(sent.status, 'submitted'); assert.deepEqual(delivered, ['behind an unknown delivery', 'out of quota', 'clear']);
  assert.equal(store.queueBlocker(key), null);
});

test('the page sends or drops one held message at a time', async t => {
  const root = await mkdtemp(join(tmpdir(), 'plexus-held-'));
  const server = await startServer({ root, port: 0, startMonitoring: false });
  t.after(async () => { await server.close(); await rm(root, { recursive: true, force: true }); });
  const store = server.store, a = party('antigravity', 'aaaaaaaa', root), b = party('claude', 'bbbbbbbb', root);
  const cycle = store.createCycle({ session: b, state: 'writing_handoff' });
  const one = store.admit(record(a, b, 'one')), two = store.admit(record(a, b, 'two'));
  store.releaseCycle(cycle.id, { cancel: true, releaseMessages: false });
  server.service.mailbox.deliverMessage = async () => ({ status: 'submitted' });
  const { csrfToken } = await (await fetch(server.url + '/api/config')).json();
  const post = (path, body, token = csrfToken) => fetch(server.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-plexus-ui': token }, body: JSON.stringify(body) });
  assert.equal((await post('/api/queue/discard', { ids: [one.id] }, 'wrong')).status, 403, 'only the page may decide');
  assert.equal((await post('/api/queue/discard', { ids: [one.id] })).status, 200);
  assert.equal(store.getMessage(one.id).status, 'discarded');
  assert.notEqual((await post('/api/queue/discard', { ids: [one.id] })).status, 200, 'a message already decided cannot be dropped again');
  assert.notEqual((await post('/api/queue/release', { address: b.address, ids: 'two' })).status, 200);
  assert.equal((await post('/api/queue/release', { address: b.address, ids: [two.id] })).status, 200);
  assert.equal(store.getMessage(two.id).status, 'submitted', 'released, then sent');
  const list = await (await fetch(server.url + '/api/messages?brief=1&status=discarded')).json();
  assert.deepEqual(list.messages.map(m => m.id), [one.id]);
});

test('all held messages are ignored at once, for a session or for what the page shows, and never one the user was not told of', async t => {
  const root = await mkdtemp(join(tmpdir(), 'plexus-ignore-'));
  const server = await startServer({ root, port: 0, startMonitoring: false });
  t.after(async () => { await server.close(); await rm(root, { recursive: true, force: true }); });
  const store = server.store, a = party('antigravity', 'aaaaaaaa', root), b = party('claude', 'bbbbbbbb', root), c = party('codex', 'cccccccc', root);
  const hold = (to, texts) => { const cycle = store.createCycle({ session: to, state: 'writing_handoff' });
    const saved = texts.map(text => store.admit(record(a, to, text)).id); store.releaseCycle(cycle.id, { cancel: true, releaseMessages: false }); return saved; };
  const forB = hold(b, ['one', 'two']), forC = hold(c, ['three']), delivered = [];
  server.service.mailbox.deliverMessage = async m => { delivered.push(m.text); return { status: 'submitted' }; };
  const { csrfToken } = await (await fetch(server.url + '/api/config')).json();
  const discard = body => fetch(server.url + '/api/queue/discard', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-plexus-ui': csrfToken }, body: JSON.stringify(body) });
  const held = async (addresses, more = '') => (await (await fetch(server.url + '/api/messages?brief=1&limit=1&addresses=' + encodeURIComponent(JSON.stringify(addresses)) + more)).json()).held;
  assert.deepEqual((await held([a.address])).sort(), [...forB, ...forC].sort(), 'the sender sees them too, beyond the page limit');
  assert.deepEqual((await held([b.address], '&status=failed&q=nothing')).sort(), [...forB].sort(), 'whatever the filter');
  assert.deepEqual(await held([]), []);
  // The session itself need not be found any more to ignore its messages.
  assert.throws(() => store.discardAllHeld(b, 1), /数量变了/); assert.equal(store.queueState(b).held, 2);
  assert.equal((await discard({ address: b.address, count: 1 })).status === 200, false);
  assert.equal((await (await discard({ address: b.address, count: 2 })).json()).count, 2);
  assert.equal(store.queueState(b).held, undefined); assert.equal(store.queueState(c).held, 1);
  for (const body of [{}, { ids: [] }, { address: b.address }, { address: b.address, count: 0 }, { ids: [forC[0], forB[0]] }]) assert.notEqual((await discard(body)).status, 200);
  assert.equal(store.getMessage(forC[0]).status, 'held', 'a request that is partly out of date changes nothing');
  assert.equal((await discard({ ids: forC })).status, 200);
  assert.deepEqual([...forB, ...forC].map(id => store.getMessage(id).status), ['discarded', 'discarded', 'discarded']);
  assert.deepEqual(await held([a.address]), []); assert.deepEqual(delivered, []);
});
