import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Files, PART, localPath, safeName } from '../src/remote/files.mjs';
import { ManagementStore } from '../src/management-store.mjs';
import { createRemote } from '../src/remote/index.mjs';
import { SecureChannel } from '../src/remote/secure-channel.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), phone = { id: 'd', name: 'Pixel' }, other = { id: 'e', name: 'Mac' };
const sum = data => createHash('sha256').update(data).digest('hex');
async function folder(t, before = () => {}) { await mkdir(join(root, '.plexus', 'test-tmp'), { recursive: true }); const d = await realpath(await mkdtemp(join(root, '.plexus', 'test-tmp', 'files-'))); t.after(async () => { await before(); await rm(d, { recursive: true, force: true }); }); return d; }
async function setup(t, options = {}) {
  const home = await folder(t), seen = []; for (const d of ['plexus', 'docs', 'docs/Zoo', 'start']) await mkdir(join(home, d)); await writeFile(join(home, 'plexus', 'keys.json'), 'secret');
  const files = new Files({ closed: [join(home, 'plexus')], folders: async () => [{ name: '文档', path: join(home, 'docs') }, { name: '音乐', path: join(home, 'none') }], drives: async () => [{ name: 'C:', path: 'C:\\', free: 1, size: 2 }], starts: [join(home, 'start')], onFile: (...f) => seen.push(f), ...options }); t.after(() => files.close());
  const bring = async (path, name, data, { by = phone, size = data.length, sha256 = sum(data), at } = {}) => { const { upload } = await files.begin({ path, name, size, at }, by); for (let o = 0; o < data.length; o += PART) await files.write({ upload, offset: o, data: data.subarray(o, o + PART) }, by); return files.finish({ upload, sha256 }, by); };
  const fetch = async path => { const { size, at } = await files.info({ path }), parts = []; for (let o = 0; o < size; o += PART) parts.push(files.read({ path, offset: o, size, at }, phone)); const data = Buffer.concat(await Promise.all(parts)); assert.equal((await files.sum({ path, size, at }, phone)).sha256, sum(data)); return data; };
  return { home, docs: join(home, 'docs'), files, seen, bring, fetch };
}

test('names become ones that Windows can keep, and only full paths on a drive count', () => {
  for (const [given, kept] of [['报告.docx', '报告.docx'], ['a/b\\c:d?.txt', 'a_b_c_d_.txt'], ['..', '未命名'], ['../../x', '.._.._x'], ['con', '_con'], ['LPT1.txt', '_LPT1.txt'], ['x. . ', 'x'], ['a\u0000b', 'a_b'], ['', '未命名'], ['e\u0301.txt', 'é.txt']]) assert.equal(safeName(given), kept);
  assert.equal(safeName('长'.repeat(400) + '.txt').length, 200); assert.ok(safeName('长'.repeat(400) + '.txt').endsWith('.txt')); assert.throws(() => safeName(undefined), /无效/);
  assert.equal(localPath('c:/Users/../x'), 'c:\\x');
  for (const bad of ['\\\\server\\share\\x', '//server/share', '\\\\.\\pipe\\x', '\\\\?\\C:\\x', 'C:x', 'x\\y', '', undefined, 'C:\\a.txt:stream', 'C:\\a\u0000', 'C:\\a*']) assert.throws(() => localPath(bad), /路径无效/, String(bad));
});

test('folders are shown by name, and Plexus\'s own data not at all', async t => {
  const { home, docs, files } = await setup(t); for (const n of ['b10.txt', 'b9.txt', '.hidden', 'desktop.ini', 'x.plexus-part']) await writeFile(join(docs, n), n);
  const all = await files.list({ path: docs }); assert.deepEqual(all.entries.map(e => [e.name, e.dir, e.size]), [['Zoo', true, undefined], ['b9.txt', false, 6], ['b10.txt', false, 7]]); assert.equal(all.parent.toLowerCase(), home.toLowerCase());
  assert.deepEqual((await files.list({ path: docs, hidden: true })).entries.map(e => e.name).sort(), ['.hidden', 'Zoo', 'b10.txt', 'b9.txt', 'desktop.ini']); assert.equal((await files.list({ path: 'C:\\' })).parent, null);
  assert.deepEqual((await files.places()).places, [{ name: '文档', path: docs }], 'only folders that exist');
  await symlink(join(home, 'plexus'), join(docs, 'way-in'), 'junction');
  for (const path of [join(home, 'plexus'), join(home, 'PLEXUS', 'keys.json'), join(docs, '..', 'plexus', 'keys.json'), join(docs, 'way-in'), join(docs, 'way-in', 'keys.json')]) { await assert.rejects(files.list({ path }), /不开放/, path); await assert.rejects(files.info({ path }), /不开放/, path); await assert.rejects(files.read({ path, offset: 0, size: 6, at: 0 }, phone), /不开放/, path); await assert.rejects(files.tree({ path }), /不开放/, path); }
  await assert.rejects(files.begin({ path: join(home, 'plexus'), name: 'x', size: 1 }, phone), /不开放/); await assert.rejects(files.folder({ path: join(docs, 'way-in'), name: 'x' }), /不开放/);
  const tree = await files.tree({ path: home }); assert.ok(!JSON.stringify(tree).includes('keys.json')); assert.deepEqual(tree.files.map(f => f.name).sort(), ['docs/.hidden', 'docs/b10.txt', 'docs/b9.txt', 'docs/desktop.ini']);
  await assert.rejects(files.list({ path: join(home, 'gone') }), /找不到/); await assert.rejects(files.list({ path: join(docs, 'b9.txt') }), /不是文件夹/); await assert.rejects(files.info({ path: docs }), /不是普通文件/);
  await writeFile(join(home, 'many.txt'), ''); await mkdir(join(home, 'many')); await Promise.all(Array.from({ length: 510 }, (_, i) => writeFile(join(home, 'many', `n${i}`), '')));
  const first = await files.list({ path: join(home, 'many') }), rest = await files.list({ path: join(home, 'many'), from: 500 }); assert.deepEqual([first.entries.length, first.total, rest.entries.at(-1).name], [500, 510, 'n509']);
});

test('a file is fetched whole, or not at all if it changes on the way', async t => {
  const { docs, files, seen, fetch } = await setup(t), data = randomBytes(PART * 3 + 7), path = join(docs, 'photo.raw'); await writeFile(path, data); await writeFile(join(docs, 'empty'), '');
  assert.deepEqual(await fetch(path), data); assert.equal((await fetch(join(docs, 'empty'))).length, 0); assert.deepEqual(seen, [['file-fetched', 'd', path, data.length]], 'once, not for each part');
  const { size, at } = await files.info({ path }); await files.read({ path, offset: 0, size, at }, phone); await appendFile(path, 'more');
  await assert.rejects(files.sum({ path, size, at }, phone), /有了变化/); await assert.rejects(files.read({ path, offset: PART, size, at }, phone), /有了变化/);
  for (const offset of [-1, 1.5, '0', undefined]) await assert.rejects(files.read({ path, offset, size, at }, phone), /无效/);
});

test('what a device brings never replaces anything, and is there whole or not at all', async t => {
  const { home, docs, files, seen, bring } = await setup(t), data = randomBytes(PART * 2 + 5), at = Date.parse('2026-05-04T03:02:01Z'); await writeFile(join(docs, 'a.tar.gz'), 'mine');
  const done = await bring(docs, 'a.tar.gz', data, { at }); assert.equal(done.name, 'a.tar (2).gz'); assert.deepEqual(await readFile(done.path), data); assert.equal(await readFile(join(docs, 'a.tar.gz'), 'utf8'), 'mine'); assert.equal((await stat(done.path)).mtimeMs, at);
  assert.equal((await bring(docs, 'Zoo', data)).name, 'Zoo (2)', 'a folder of that name stays too'); assert.equal((await bring(docs, '..\\..\\out.txt', data)).path, join(docs, '.._.._out.txt')); assert.equal((await bring(docs, 'nothing.txt', Buffer.alloc(0))).size, 0);
  assert.deepEqual(seen.map(s => s[0]), Array(4).fill('file-brought'));
  await assert.rejects(bring(docs, 'bad.bin', data, { sha256: sum('x') }), /不完整/); await assert.rejects(bring(docs, 'short.bin', data, { size: data.length + 1 }), /不完整/);
  const { upload } = await files.begin({ path: docs, name: 'b', size: 10 }, phone); await files.write({ upload, offset: 0, data: Buffer.from('12345') }, phone);
  await assert.rejects(files.write({ upload, offset: 5, data: Buffer.from('67890') }, other), /已经结束/, 'another device cannot add to it'); await assert.rejects(files.finish({ upload, sha256: '' }, other), /已经结束/);
  await assert.rejects(files.write({ upload, offset: 3, data: Buffer.from('x') }, phone), /顺序/); await assert.rejects(files.write({ upload, offset: 5, data: Buffer.from('123456') }, phone), /顺序/, 'more than announced'); await assert.rejects(files.write({ upload, offset: 5, data: 'text' }, phone), /无效/);
  assert.deepEqual(await files.state({ upload }, phone), { done: 5 }, 'a device that comes back goes on from here'); await files.cancel({ upload }, phone); await assert.rejects(files.state({ upload }, phone), /已经结束/);
  await assert.rejects(files.begin({ path: join(home, 'start'), name: 'run.exe', size: 1 }, phone), /自动启动/); await assert.rejects(files.folder({ path: join(home, 'start'), name: 'x' }), /自动启动/); await assert.rejects(files.begin({ path: docs, name: 'huge', size: 2 ** 52 }, phone), /空间不够/);
  assert.equal((await files.folder({ path: docs, name: 'Zoo' })).name, 'Zoo (3)'); assert.equal((await files.folder({ path: docs, name: 'Zoo', shared: true })).name, 'Zoo');
  assert.ok(!(await readdir(docs)).some(n => /plexus-part/.test(n) || /bad|short|^b$/.test(n)), 'nothing unfinished is left');
});

test('unfinished files go: after a while, with the pairing, and after a crash', async t => {
  let now = 1e12, kept = []; const parts = { get: () => kept, set: list => { kept = list; } }, { docs, files } = await setup(t, { now: () => now, parts }), left = async () => (await readdir(docs)).filter(n => /plexus-part/.test(n)).length;
  const a = await files.begin({ path: docs, name: 'a', size: 5 }, phone), b = await files.begin({ path: docs, name: 'b', size: 5 }, other); assert.equal(await left(), 2); assert.equal(kept.length, 2);
  files.left(phone); await files.write({ ...a, offset: 0, data: Buffer.from('1') }, phone); // back after a lost connection
  await files.removed('e'); assert.equal(await left(), 1); await assert.rejects(files.state(b, other), /已经结束/);
  now += 16 * 60_000; const c = await files.begin({ path: docs, name: 'c', size: 5 }, phone); await new Promise(done => setTimeout(done, 100)); assert.equal(await left(), 1); await assert.rejects(files.state(a, phone), /已经结束/); await files.cancel(c, phone); assert.deepEqual(kept, []);
  const lost = join(docs, 'x.plexus-part'), mine = join(docs, 'mine.txt'); await writeFile(lost, ''); await writeFile(mine, ''); kept = [lost, mine]; new Files({ parts, folders: async () => [], drives: async () => [] }); await new Promise(done => setTimeout(done, 100)); assert.equal(await left(), 0); await stat(mine);
});

test('over the phone interface: parts as they are, a switch, a record, and nothing for a removed device', async t => {
  let remote, store; const directory = await folder(t, () => { remote?.close(); store?.close(); }); store = await new ManagementStore(directory).init(); await store.acquireManager(); const work = join(directory, 'work'); await mkdir(work);
  store.saveSnapshot({ client: 'claude', id: '1', name: 's', cwd: work }, { session: { client: 'claude', id: '11111111-1111-4111-8111-111111111111', name: 's', cwd: work }, runtime: {}, observedAt: new Date().toISOString() });
  remote = await createRemote({ root: directory, version: '1', store, service: { publicCycle: c => c ?? null, sessions: async () => ({ sessions: [] }), adapters: { claude: { find: async () => null } }, mailbox: { drain: async () => {} } }, monitor: {}, controller: {}, publish() {}, options: { openLive: async () => ({ state: 'offline' }) } });
  const inbox = [], connection = remote.api.connect({ device: phone, send: (m, data) => inbox.push({ ...m, data }), close() {} }); let n = 0;
  const ask = async (op, input = {}) => { const mine = ++n; connection.receive({ id: mine, op, ...input }); for (let i = 0; i < 1000; i++) { const m = inbox.find(x => x.id === mine); if (m) return m; await new Promise(done => setTimeout(done, 5)); } throw new Error('no answer to ' + op); };
  assert.ok((await ask('files')).result.projects.some(p => p.path === work)); assert.equal((await ask('about')).result.files, true);
  const data = randomBytes(PART + 9), { upload } = (await ask('file-new', { path: work, name: 'r.bin', size: data.length })).result; await ask('file-write', { upload, offset: 0, data: data.subarray(0, PART) }); await ask('file-write', { upload, offset: PART, data: data.subarray(PART) });
  const { path } = (await ask('file-done', { upload, sha256: sum(data) })).result, { size, at } = (await ask('file-info', { path })).result; const part = await ask('file-read', { path, size, at, offset: PART }); assert.deepEqual([part.result, part.data], [undefined, data.subarray(PART)]);
  for (const own of [join(directory, '.plexus'), join(directory, '.plexus', 'remote', 'remote.json')]) assert.match((await ask('files', { path: own })).error, /不开放/);
  await new Promise(done => setTimeout(done, 100)); const record = await readFile(join(directory, '.plexus', 'remote', 'audit.jsonl'), 'utf8'); assert.match(record, /"file-brought","device":"d"/); assert.match(record, /"file-fetched","device":"d"/);
  const waiting = (await ask('file-new', { path: work, name: 'w', size: 3 })).result;
  assert.equal((await remote.perform({ action: 'files', on: false })).remote.files, false); for (const op of ['files', 'file-info', 'file-read', 'file-sum', 'file-tree', 'file-folder', 'file-new', 'file-write', 'file-state', 'file-done', 'file-cancel']) assert.match((await ask(op, { path: work, ...waiting })).error, /关闭了文件访问/, op);
  assert.deepEqual(await readdir(work), ['r.bin']); await assert.rejects(remote.perform({ action: 'files' }), /无效/);
});

test('a part travels next to its message, and a broken one ends the connection', () => {
  const plain = { encrypt: d => d, decrypt: d => d }, frames = [], a = new SecureChannel({ send: plain, receive: plain }, f => frames.push(Buffer.from(f))), b = new SecureChannel({ send: plain, receive: plain }, () => {}), data = randomBytes(PART);
  a.send({ id: 7 }, data); assert.equal(frames.length, 1); assert.deepEqual(b.receive(frames[0]), { id: 7, data }); a.send({ id: 8, text: 'x'.repeat(70000) }); assert.equal(b.receive(frames[1]), undefined); assert.throws(() => b.receive(frames[0]), /Invalid/, 'not in the middle of another message');
  const fresh = () => new SecureChannel({ send: plain, receive: plain }, () => {}); for (const bad of [[2], [2, 0], [2, 0, 9, 1], [2, 0, 1, 49], [3, 0, 0]]) assert.throws(() => fresh().receive(Buffer.from(bad))); assert.throws(() => a.send({ id: 1 }, randomBytes(65535)), /too large/);
});
