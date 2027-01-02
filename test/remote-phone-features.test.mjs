import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ManagementStore } from '../src/management-store.mjs';
import { createRemote } from '../src/remote/index.mjs';
import { PART } from '../src/remote/phone-release.mjs';
import { SecureChannel } from '../src/remote/secure-channel.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const id = n => `${String(n).repeat(8)}-1111-4111-8111-111111111111`, now = () => new Date().toISOString();
const session = (client, n) => ({ client, id: id(n), name: `${client} ${n}`, cwd: 'E:\\work\\app', updatedAt: now(), address: `${client}:${id(n)}`, displayAddress: `${client} ${n}@app` });

async function setup(t, extra = {}) {
  await mkdir(join(root, '.plexus', 'test-tmp'), { recursive: true });
  const directory = await mkdtemp(join(root, '.plexus', 'test-tmp', 'phone-')), store = await new ManagementStore(directory).init(); await store.acquireManager();
  const known = [session('claude', 1), session('claude', 2), session('codex', 3)], published = [], drained = [];
  known.forEach(s => store.saveSnapshot(s, { session: s, runtime: {}, observedAt: now() }));
  const service = { publicCycle: c => c ?? null, sessions: async () => ({ sessions: known }), adapters: { claude: { find: async () => null } }, mailbox: { drain: async key => { drained.push(key); } } };
  const remote = await createRemote({ root: directory, version: '1', store, service, monitor: {}, controller: {}, ...extra, publish: (event, data) => published.push([event, data]), options: { openLive: async () => ({ state: 'offline' }), phoneFolder: join(directory, 'phone'), waker: extra.waker } });
  t.after(async () => { remote.close(); store.close(); await rm(directory, { recursive: true, force: true }); });
  const inbox = []; let n = 0, closed = false; const connection = remote.api.connect({ device: { id: 'd', name: 'Pixel' }, send: m => inbox.push(m), close() { closed = true; } });
  const ask = async (op, input = {}) => { const mine = ++n; connection.receive({ id: mine, op, ...input }); for (let i = 0; i < 400; i++) { const m = inbox.find(x => x.id === mine); if (m) return m; await new Promise(done => setTimeout(done, 5)); } throw new Error('no answer to ' + op); };
  return { directory, store, known, remote, service, inbox, ask, published, drained, closed: () => closed };
}
let sequence = 0;
function send(store, from, to, text, status = 'submitted', more = {}) {
  const message = { id: `m${++sequence}`, kind: 'message', from, to, text, status, createdAt: new Date(Date.now() + sequence * 1000).toISOString(), sequence, ...more }; store.create(message);
  if (['held', 'unknown'].includes(status)) store.sql('INSERT INTO outbox(id,target_key,status,data,sequence) VALUES(?,?,?,?,?)').run(message.id, `local:${to.client}:${to.id}`, status, JSON.stringify({ kind: 'message', messageId: message.id, to }), sequence);
  return message.id;
}

test('a phone adjusts the thresholds of a session it has open, by the same rules as the page', async t => {
  const { store, known, ask, published } = await setup(t), s = known[0];
  assert.match((await ask('thresholds', { session: s.id, soft: 40, hard: 70, revision: 0 })).error, /先打开/);
  const { status } = (await ask('open', { session: s.id })).result; assert.deepEqual(status.thresholds, { soft: 50, hard: 80, revision: 0 }); assert.equal(status.threshold, 80);
  store.savePolicy(s, { enabled: true, mode: 'automatic' });
  assert.match((await ask('thresholds', { session: s.id, soft: 40, hard: 70, revision: 0 })).error, /电脑上刚改过/, 'the phone showed older values');
  for (const [soft, hard] of [[70, 70], [0, 50], [50, 100], ['40', 70], [undefined, 70]]) assert.match((await ask('thresholds', { session: s.id, soft, hard, revision: 1 })).error, /阈值必须满足/);
  assert.deepEqual((await ask('thresholds', { session: s.id, soft: 40, hard: 70, revision: 1 })).result, { thresholds: { soft: 40, hard: 70, revision: 2 } });
  const policy = store.getPolicy(s); assert.deepEqual([policy.enabled, policy.mode, policy.softPercent, policy.hardPercent], [true, 'automatic', 40, 70], 'the switch stays as it was');
  assert.ok(published.some(([event, data]) => event === 'management' && data.id === s.id), 'the page and the monitor hear of it');
});

test('a phone reads the messages between sessions and decides about one that waits for the user', async t => {
  const { store, known: [a, b, c], remote, ask, inbox, drained } = await setup(t), long = '长'.repeat(500);
  send(store, a, b, long); send(store, b, a, '收到'); const held = send(store, c, b, '先留着', 'held'), unknown = send(store, c, a, '到了吗', 'unknown', { error: '没有回执' }); send(store, a, c, '在排队', 'queued'); send(store, a, c, '不要了', 'discarded');
  const all = (await ask('mail')).result; assert.deepEqual([all.messages.length, all.more, all.messages[0].preview, all.messages[0].label], [6, false, '不要了', '已忽略，未发送']);
  assert.deepEqual(all.messages[5].from, { client: 'claude', name: 'claude 1', address: a.address }); assert.equal(all.messages[5].preview.length, 160); assert.ok(!JSON.stringify(all).includes('E:'), 'no path leaves the computer');
  assert.deepEqual((await ask('mail', { limit: 2 })).result, { messages: all.messages.slice(0, 2), more: true });
  assert.deepEqual((await ask('mail', { session: b.id })).result.messages.map(m => m.preview.slice(0, 3)), ['先留着', '收到', '长长长']);
  assert.deepEqual((await ask('mail', { unsent: true })).result.messages.map(m => m.status), ['queued', 'unknown', 'held']); assert.deepEqual((await ask('mail', { unsent: true, session: a.id })).result.messages.map(m => m.status), ['queued', 'unknown']);
  assert.deepEqual((await ask('mail', { q: '收到' })).result.messages.length, 1); assert.match((await ask('mail', { session: 'x' })).error, /无效/);
  const one = (await ask('mail-read', { message: all.messages[5].id })).result; assert.deepEqual([one.text, one.note, one.choices], [long, '消息已交给接收会话，回复会显示在原会话中。', []]); assert.match((await ask('mail-read', { message: 'none' })).error, /找不到/);
  assert.deepEqual((await ask('mail-read', { message: held })).result.choices.map(x => x.action), ['send', 'discard']); assert.equal((await ask('mail-read', { message: unknown })).result.error, '没有回执');
  assert.match((await ask('mail-decide', { message: held, action: 'submitted' })).error, /已经变了/, 'only what this message allows');
  assert.equal((await ask('mail-decide', { message: held, action: 'send' })).result.status, 'queued'); assert.equal(drained.length, 1); assert.match((await ask('mail-decide', { message: held, action: 'discard' })).error, /已经变了/);
  assert.equal((await ask('mail-decide', { message: unknown, action: 'submitted' })).result.status, 'submitted');
  // News reaches a phone that is looking, and only that one.
  const news = () => inbox.filter(m => m.ev === 'mail').length, tick = () => { remote.changed(); return new Promise(done => setTimeout(done, 1100)); };
  await ask('sessions', { differences: true }); await ask('mail'); await tick(); assert.equal(news(), 0); send(store, a, b, '新的'); await tick(); await tick(); assert.equal(news(), 1);
  await ask('mail-close'); send(store, a, b, '没人看'); await tick(); assert.equal(news(), 1); await ask('mail'); await ask('rest'); send(store, a, b, '手机收起来了'); await tick(); assert.equal(news(), 1);
});

test('a phone sees the programs of the computer and closes what it was shown', async t => {
  const asked = [], programs = { list: async input => { asked.push(['list', input]); return { windows: [] }; }, close: async input => { asked.push(['close', input]); return { results: [] }; }, choose: input => { asked.push(['choose', input]); return { first: input.on }; } };
  const { ask, directory } = await setup(t, { programs });
  await ask('programs', { known: ['a'], command: 'x' }); await ask('programs-close', { ids: ['1'], despite: true, path: 'C:\\' }); assert.deepEqual((await ask('programs-first', { program: '2', on: true })).result, { first: true });
  assert.deepEqual(asked, [['list', { icons: true, known: ['a'] }], ['close', { ids: ['1'], despite: true }], ['choose', { id: '2', on: true }]], 'nothing else gets through');
  assert.match(await readFile(join(directory, '.plexus', 'remote', 'audit.jsonl'), 'utf8'), /"programs-close"/);
  const without = await setup(t); assert.match((await without.ask('programs')).error, /不能管理程序/);
});

test('a phone opens a session it looks at in VS Code, and only one that is closed', async t => {
  const woken = [], waker = { wake: async session => { woken.push(session); return { window: 2 }; } };
  const { known: [a, , c], ask, directory, service } = await setup(t, { waker });
  assert.match((await ask('wake', { session: a.id })).error, /先打开/, 'not one it does not look at'); await ask('open', { session: a.id });
  assert.deepEqual((await ask('wake', { session: a.id, cwd: 'C:\\', command: 'x' })).result, { window: 2 }); assert.deepEqual(woken.map(s => [s.id, s.cwd]), [[a.id, a.cwd]], 'the computer knows where it belongs');
  assert.match(await readFile(join(directory, '.plexus', 'remote', 'audit.jsonl'), 'utf8'), /"wake"/);
  const find = service.adapters.claude.find; service.adapters.claude.find = async id => ({ ...await find(id), live: true }); assert.match((await ask('wake', { session: a.id })).error, /已经在电脑上运行/); assert.equal(woken.length, 1);
  assert.match((await ask('wake', { session: 'x' })).error, /先打开/);
});

test('a phone gets the app that came with Plexus, part by part, and nothing else', async t => {
  const { directory, ask } = await setup(t), folder = join(directory, 'phone');
  assert.deepEqual((await ask('update')).result, {}, 'nothing to offer'); assert.match((await ask('update-part', { sha256: 'a'.repeat(64), offset: 0 })).error, /换了版本/);
  const data = randomBytes(PART * 2 + 10), release = { version: '0.4.0', code: 2004, size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
  await mkdir(folder); await writeFile(join(folder, 'plexus.apk.gz'), data); await writeFile(join(folder, 'version.json'), JSON.stringify({ ...release, note: 'x' }));
  assert.deepEqual((await ask('update')).result, { ...release, part: PART });
  const parts = []; for (let offset = 0; offset < data.length;) { const part = Buffer.from((await ask('update-part', { sha256: release.sha256, offset })).result.data, 'base64'); parts.push(part); offset += part.length; }
  assert.equal(parts.length, 3); assert.ok(Buffer.concat(parts).equals(data));
  for (const offset of [-1, data.length, 1.5, '0', undefined]) assert.match((await ask('update-part', { sha256: release.sha256, offset })).error, /位置无效/);
  let frames = 0; const channel = new SecureChannel({ send: { encrypt: x => x }, receive: {} }, () => frames++); channel.send({ id: 123456, result: { data: parts[0].toString('base64') } }); assert.equal(frames, 1, 'one part is one frame');
  await writeFile(join(folder, 'version.json'), JSON.stringify({ ...release, sha256: 'b'.repeat(64) })); assert.equal((await ask('update')).result.sha256, 'b'.repeat(64)); assert.match((await ask('update-part', { sha256: release.sha256, offset: 0 })).error, /换了版本/, 'never parts of two versions');
  assert.deepEqual((await ask('update', { platform: 'mac' })).result, { platform: 'mac' }, 'no Mac app is known');
  await writeFile(join(folder, 'mac.json'), '{"version":"0.8.0","code":10}'); assert.deepEqual((await ask('update', { platform: 'mac' })).result, { platform: 'mac', version: '0.8.0', code: 10 }, 'only its name without the package');
  const zip = randomBytes(PART + 5), mac = { version: '0.9.0', code: 11, size: zip.length, sha256: createHash('sha256').update(zip).digest('hex'), signature: randomBytes(64).toString('base64') };
  await writeFile(join(folder, 'plexus-mac.zip'), zip); await writeFile(join(folder, 'mac.json'), JSON.stringify({ ...mac, note: 'x' }));
  assert.ok(Buffer.from((await ask('update-part', { sha256: mac.sha256, offset: PART })).result.data, 'base64').equals(zip.subarray(PART)), 'also after Plexus has started again');
  assert.deepEqual((await ask('update', { platform: 'mac' })).result, { platform: 'mac', ...mac, part: PART });
  await writeFile(join(folder, 'mac.json'), JSON.stringify({ ...mac, signature: 'x' })); assert.deepEqual((await ask('update', { platform: 'mac' })).result, { platform: 'mac', version: '0.9.0', code: 11 }, 'nothing unsigned is offered');
  await writeFile(join(folder, 'version.json'), '{"version":1}'); assert.deepEqual((await ask('update')).result, {}, 'a damaged description offers nothing');
});

test('a phone turns the computer off through the service, and always hears the latest state', async t => {
  const asked = []; let phase = 'off', go = () => {}; const shutdown = { status: () => ({ phase }), perform(input, from) { if (input.action === 'format') throw new Error('不支持的关机操作。'); asked.push([input.action, input.enabled, from]); phase = 'opening'; go(); return { phase }; } };
  const { ask, inbox, remote, directory } = await setup(t, { shutdown }); assert.deepEqual((await ask('shutdown')).result, { phase: 'off' }); assert.deepEqual(asked, []); await ask('sessions', { differences: true });
  go = () => setImmediate(() => { phase = 'asking'; remote.shutdownChanged(); }); // The countdown is up before the answer goes out.
  const answer = await ask('shutdown', { action: 'now' }); const last = inbox.filter(m => m.ev === 'shutdown' || m === answer).at(-1); assert.equal((last.shutdown ?? last.result).phase, 'asking', 'an answer never takes the phone back'); assert.deepEqual(asked, [['now', undefined, 'phone']]);
  assert.match((await ask('shutdown', { action: 'format' })).error, /不支持/); assert.match(await readFile(join(directory, '.plexus', 'remote', 'audit.jsonl'), 'utf8'), /"shutdown-now"/);
  const without = await setup(t); assert.match((await without.ask('shutdown', { action: 'now' })).error, /不能远程关机/);
});
