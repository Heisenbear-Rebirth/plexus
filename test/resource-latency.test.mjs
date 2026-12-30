import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from './fixtures/temporary-directory.mjs';
import { join } from 'node:path';
import { ManagementStore, partyKey } from '../src/management-store.mjs';
import { startServer, briefMessage } from '../src/http-server.mjs';
import { sampleInterval, RECENT_MS } from '../src/context-monitor.mjs';
import { AntigravityBridge } from '../src/antigravity.mjs';

const party = (client, id, name, cwd) => ({ client, id, name, cwd, address: `${client}:${id}`, displayAddress: `${client}://${name}:${id}` });
const message = (n, from, to, extra = {}) => ({ id: 'm' + String(n).padStart(4, '0'), createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString(), status: 'submitted', from, to, text: `body ${n} ` + 'x'.repeat(500), ...extra });

test('the message list reads newest first, stops at the limit, says whether older ones exist, and filters by status and text', async t => {
  const root = await mkdtemp(join(tmpdir(), 'plexus-page-')), store = await new ManagementStore(join(root, '.plexus')).init();
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const a = party('claude', 'aaaaaaaa', 'A', root), b = party('codex', 'bbbbbbbb', 'B', root), c = party('codex', 'cccccccc', 'C', root);
  for (let n = 0; n < 30; n++) store.create(message(n, a, n % 3 ? b : c, n === 7 ? { status: 'failed', text: 'needle deep inside ' + 'y'.repeat(400) + ' haystack' } : {}));
  const first = store.page({ limit: 5 });
  assert.deepEqual(first.messages.map(m => m.id), ['m0029', 'm0028', 'm0027', 'm0026', 'm0025']); assert.equal(first.more, true);
  assert.equal(store.page({ limit: 30 }).more, false, 'exactly all of them: nothing older');
  assert.deepEqual(store.page({ status: 'failed' }).messages.map(m => m.id), ['m0007']);
  assert.deepEqual(store.page({ q: 'haystack' }).messages.map(m => m.id), ['m0007'], 'the search covers the full text, not just the preview');
  const toC = store.page({ limit: 3, parties: new Set(['codex:cccccccc']) });
  assert.deepEqual(toC.messages.map(m => m.id), ['m0027', 'm0024', 'm0021']); assert.equal(toC.more, true);
  assert.equal(store.list({}).length, 30, 'the unlimited list is unchanged');
  // The scan can be stopped early and run again at once.
  assert.equal(store.page({ limit: 1 }).messages.length, 1); assert.equal(store.page({ limit: 2 }).messages.length, 2);
});

test('the list sends previews and the opened message is fetched whole', async t => {
  const root = await mkdtemp(join(tmpdir(), 'plexus-brief-'));
  const server = await startServer({ root, port: 0, startMonitoring: false });
  t.after(async () => { await server.close(); await rm(root, { recursive: true, force: true }); });
  const a = party('claude', 'aaaaaaaa', 'A', root), b = party('codex', 'bbbbbbbb', 'B', root);
  for (let n = 0; n < 5; n++) server.store.create(message(n, a, b));
  const brief = briefMessage(message(1, a, b, { error: 'e' }));
  assert.equal(brief.preview.length, 240); assert.equal(brief.textLength, 507); assert.equal(brief.text, undefined); assert.equal(brief.error, 'e');
  assert.deepEqual(Object.keys(brief.from).sort(), ['address', 'client', 'displayAddress', 'id', 'name']);
  const list = await (await fetch(server.url + '/api/messages?limit=2&brief=1&addresses=' + encodeURIComponent(JSON.stringify(['codex:bbbbbbbb'])))).json();
  assert.deepEqual(list.messages.map(m => m.id), ['m0004', 'm0003']); assert.equal(list.more, true); assert.equal(list.messages[0].text, undefined);
  const one = await (await fetch(server.url + '/api/messages/one?id=m0003')).json();
  assert.equal(one.message.text, message(3, a, b).text);
  assert.equal((await fetch(server.url + '/api/messages/one?id=nope')).status, 404);
  const full = await (await fetch(server.url + '/api/messages')).json();
  assert.equal(full.messages.length, 5); assert.equal(full.messages[0].text, message(4, a, b).text, 'without limit or brief the answer is as before');
});

test('closed sessions nobody has touched for half an hour are read once a minute; open, live or recent ones as before', () => {
  const now = Date.parse('2026-12-05T12:00:00Z'), ago = ms => new Date(now - ms).toISOString();
  assert.equal(sampleInterval({ runtime: { connected: true } }, { updatedAt: ago(RECENT_MS * 10) }, now), 1800);
  assert.equal(sampleInterval({ runtime: { connected: false } }, { live: true, updatedAt: ago(RECENT_MS * 10) }, now), 10000);
  assert.equal(sampleInterval({ runtime: { connected: false } }, { updatedAt: ago(60000) }, now), 10000);
  assert.equal(sampleInterval({ runtime: { connected: false } }, { updatedAt: ago(RECENT_MS + 1) }, now), 60000);
  assert.equal(sampleInterval({ runtime: {} }, {}, now), 10000, 'an unknown time counts as recent');
});

test('callers that arrive together share one reading of Antigravity\'s files, and a closed Antigravity is looked for less often', async t => {
  const root = await mkdtemp(join(tmpdir(), 'plexus-agy-share-')), home = join(root, 'home');
  t.after(() => rm(root, { recursive: true, force: true }));
  const projects = join(home, '.gemini', 'config', 'projects'), daemon = join(home, '.gemini', 'antigravity', 'daemon');
  await mkdir(projects, { recursive: true }); await mkdir(daemon, { recursive: true });
  for (let i = 0; i < 5; i++) await writeFile(join(projects, `p${i}.json`), JSON.stringify({ id: 'p' + i, name: 'P' }));
  await writeFile(join(daemon, 'hub_1.json'), JSON.stringify({ pid: 1, httpPort: 1, csrfToken: 'x' }));
  let clock = 1_000_000, checks = 0;
  const bridge = new AntigravityBridge({ root, home, now: () => clock, alive: () => { checks++; return false; }, fetch: async () => { throw new Error('offline'); } });
  const original = bridge.readProjects.bind(bridge); let reads = 0;
  bridge.readProjects = () => { reads++; return original(); };
  const results = await Promise.all(Array.from({ length: 8 }, () => bridge.projects()));
  assert.equal(reads, 1, 'eight callers, one reading'); assert.ok(results.every(r => r === results[0]));
  await Promise.all([bridge.hub(), bridge.hub(), bridge.hub()]); assert.equal(checks, 1, 'the hub files are read once');
  clock += 6000; await bridge.hub(); assert.equal(checks, 1, 'not running: the old files are not read again after 5 s');
  clock += 10000; await bridge.hub(); assert.equal(checks, 2, '…but after 15 s');
});

test('the island asks only for sessions that are open somewhere', async t => {
  const root = await mkdtemp(join(tmpdir(), 'plexus-scope-'));
  const server = await startServer({ root, port: 0, startMonitoring: false });
  t.after(async () => { await server.close(); await rm(root, { recursive: true, force: true }); });
  const save = (id, extra) => server.store.saveSnapshot({ client: 'codex', id }, { session: { client: 'codex', id, address: 'codex:' + id, cwd: root, ...extra.session }, runtime: extra.runtime || {}, usage: extra.usage || null, observedAt: new Date().toISOString() });
  save('a0000001', { runtime: { connected: true } });
  save('a0000002', { session: { live: true } });
  save('a0000003', { usage: { recordedTurnState: 'task_started' } });
  save('a0000004', {});
  const all = await (await fetch(server.url + '/api/monitoring')).json(), island = await (await fetch(server.url + '/api/monitoring?scope=island')).json();
  assert.equal(all.sessions.length, 4);
  assert.deepEqual(island.sessions.map(s => s.session.id).sort(), ['a0000001', 'a0000002', 'a0000003']);
});

test('a list of some sessions reads only their messages, found through an index kept current', async t => {
  const root = await mkdtemp(join(tmpdir(), 'plexus-parties-')), data = join(root, '.plexus');
  let store = await new ManagementStore(data).init();
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const a = party('claude', 'AAAAAAAA-0000', 'A', root), b = party('codex', 'bbbbbbbb-0000', 'B', root), c = party('opencode', 'ses_Mixed', 'C', root);
  for (let n = 0; n < 12; n++) store.create(message(n, n % 2 ? a : c, n % 3 ? b : c));
  const scan = keys => store.page({}).messages.filter(m => keys.has(partyKey(m.from)) || keys.has(partyKey(m.to))).map(m => m.id);
  for (const keys of [new Set(['claude:aaaaaaaa-0000']), new Set(['opencode:ses_Mixed']), new Set(['codex:bbbbbbbb-0000', 'claude:aaaaaaaa-0000'])])
    assert.deepEqual(store.page({ parties: keys }).messages.map(m => m.id), scan(keys), 'the same answer as reading everything');
  assert.deepEqual(store.page({ parties: new Set(['opencode:ses_mixed']) }).messages, [], 'OpenCode IDs keep their case');
  // Reading only those messages: the other rows' text is never fetched.
  const reads = [], one = store.sql('SELECT data FROM messages WHERE id=?'), get = one.get.bind(one);
  one.get = id => { reads.push(id); return get(id); };
  store.page({ parties: new Set(['claude:aaaaaaaa-0000']), limit: 2 });
  assert.deepEqual(reads, ['m0011', 'm0009', 'm0007'], 'two wanted, one more to know there are older ones'); one.get = get;
  // Kept current: a new message, an update, a rollback, a reopened store.
  store.create(message(40, b, a)); store.update('m0040', { status: 'failed' });
  assert.equal(store.page({ parties: new Set(['claude:aaaaaaaa-0000']), status: 'failed' }).messages[0].id, 'm0040');
  assert.throws(() => store.transaction(() => { store.create(message(41, a, b)); throw new Error('undo'); }));
  assert.ok(!store.page({ parties: new Set(['claude:aaaaaaaa-0000']) }).messages.some(m => m.id === 'm0041'), 'a rolled-back message is not listed');
  store.close(); store = await new ManagementStore(data).init();
  assert.equal(store.page({ parties: new Set(['claude:aaaaaaaa-0000']) }).messages.length, 7);
});
