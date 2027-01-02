import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/http-server.mjs';
import { ClaudeRuntime } from '../src/runtime/claude-runtime.mjs';
import { openLive } from '../src/remote/index.mjs';
import { describeRemote } from '../public/remote-pane.mjs';
import { Phone, readCode } from './fixtures/remote-phone.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const until = async (read, what) => { for (let i = 0; i < 400; i++) { const v = await read(); if (v) return v; await new Promise(done => setTimeout(done, 20)); } throw new Error('Timed out: ' + what); };

// The relay as the service sees it: a socket that carries frames to phones.
function relay() {
  const phones = new Map(); let host, next = 0;
  class WebSocketImpl extends EventTarget {
    constructor() { super(); host = this; this.bufferedAmount = 0; setTimeout(() => this.dispatchEvent(new Event('open')), 1); }
    send(data) { if (typeof data === 'string') { const m = JSON.parse(data); if (m.type === 'close') { const p = phones.get(m.channel); if (p) p.cut = true; phones.delete(m.channel); } return; } const f = Buffer.from(data); phones.get(f.readUInt32BE(0))?.frame(Buffer.from(f.subarray(4))); }
    close() { setTimeout(() => this.dispatchEvent(Object.assign(new Event('close'), { code: 1000 })), 0); }
  }
  const tell = data => host.dispatchEvent(Object.assign(new Event('message'), { data }));
  return { WebSocketImpl, fetchImpl: async (url, options) => url.endsWith('/api/login') ? new Response(JSON.stringify({ token: 'relay-token', username: JSON.parse(options.body).username })) : new Response('{}'),
    phone(options) { const channel = ++next, phone = new Phone({ ...options, send: f => { const b = Buffer.concat([Buffer.alloc(4), f]); b.writeUInt32BE(channel); tell(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); } }); phones.set(channel, phone); tell(JSON.stringify({ type: 'open', channel, address: '203.0.113.7' })); phone.start(); return phone; } };
}

test('a phone follows and operates a real session through the running service', async t => {
  const parent = join(root, 'verification', 'wrapper-test-temp'); await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'case-')), id = randomUUID(), history = join(directory, 'history.jsonl'), wire = relay();
  await writeFile(join(directory, 'config.json'), JSON.stringify({ enabled: true, directories: [directory] })); await writeFile(history, '');
  const wrapper = spawn(join(root, 'bin', 'claude-wrapper.exe'), [process.execPath, join(root, 'test', 'fixtures', 'claude-wrapper-child.mjs'), '--input-format', 'stream-json', '--output-format', 'stream-json', '--resume', id],
    { cwd: directory, env: { ...process.env, PLEXUS_WRAPPER_DATA_DIRECTORY: directory }, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const editor = []; createInterface({ input: wrapper.stdout }).on('line', line => editor.push(JSON.parse(line))); const closed = new Promise(done => wrapper.once('close', done));
  wrapper.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize' } }) + '\n');
  const runtime = session => new ClaudeRuntime(session, { folder: join(directory, 'instances') });
  const session = { client: 'claude', id, name: 'Fixture', cwd: directory, status: 'idle', live: true, updatedAt: new Date().toISOString(), transcriptPath: history };
  const adapter = { list: async () => ({ sessions: [session], warnings: [] }), find: async wanted => wanted === id ? session : null };
  const server = await startServer({ root: directory, port: 0, defaultDirectory: directory, adapters: { claude: adapter }, runtimeFactory: s => runtime(s.id), remoteOptions: { openLive: session => openLive(session, runtime), host: { WebSocketImpl: wire.WebSocketImpl, fetchImpl: wire.fetchImpl, name: 'DESK' } } });
  t.after(async () => { await server.close(); wrapper.stdin.end(); await closed; await rm(directory, { recursive: true, force: true }); });

  const page = async (path, options) => { const response = await fetch(server.url + path, options); return { status: response.status, body: await response.json() }; };
  const { csrfToken } = (await page('/api/config')).body, change = (input, key = csrfToken) => page('/api/remote', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plexus-UI': key }, body: JSON.stringify(input) });
  assert.deepEqual((await page('/api/remote')).body.remote.state, 'off', 'off until the user turns it on');
  assert.equal((await change({ action: 'enable' }, 'wrong')).status, 403, 'only the management page can change it');
  assert.equal((await change({ action: 'constructor' })).status, 400);
  await change({ action: 'enable' }); await change({ action: 'login', url: 'relay.example.com', username: 'alice', password: 'pw' });
  await until(async () => (await page('/api/remote')).body.remote.state === 'online', 'online');
  const pairing = (await change({ action: 'pair' })).body.pairing, code = readCode(pairing.code), first = wire.phone({ key: code.key, secret: code.secret, pair: code.pair });
  await first.until(p => p.secure, 'handshake'); first.say({ op: 'pair', name: 'Pixel' });
  const paired = await first.until(p => p.inbox.find(m => m.ev === 'paired'), 'paired');
  const phone = wire.phone({ key: code.key, local: first.local, secret: Buffer.from(paired.secret, 'base64') }); await phone.until(p => p.secure, 'handshake');

  await until(async () => { await server.monitor.sample(session); return (await phone.ask('sessions')).sessions.some(s => s.id === id && s.state === 'idle'); }, 'the session is listed');
  const opened = await phone.ask('open', { session: id }); assert.equal(opened.status.mode, 'live'); assert.equal(opened.status.canAct, true);
  await phone.ask('act', { session: id, action: 'send', text: 'permission', request: randomUUID() });
  const asked = await phone.until(p => p.inbox.flatMap(m => m.status?.permissions ?? [])[0], 'the card'); assert.deepEqual([asked.title, asked.command], ['Allow this bash command?', 'echo fixture']);
  await phone.ask('act', { session: id, action: 'answer', permissionId: asked.id, behavior: 'allow', request: randomUUID() });
  await until(() => editor.some(m => m.type === 'fixture_permission_answer'), 'Claude gets the answer');
  await phone.until(p => p.inbox.findLast(m => m.status)?.status.permissions.length === 0, 'the card closes');
  assert.equal((await phone.ask('auto-compact', { session: id, enabled: true })).enabled, true); assert.equal(server.store.getPolicy(session).enabled, true);
  await until(() => phone.inbox.findLast(m => m.status)?.status.autoCompact === true, 'the switch reaches the phone');
  await assert.rejects(phone.ask('stop-compact', { session: id }), /没有在整理/);

  const log = await readFile(join(directory, '.plexus', 'remote', 'audit.jsonl'), 'utf8'); for (const type of ['device_paired', 'device_connected', 'auto-compact-on']) assert.ok(log.includes(type), type);
  assert.match(await readFile(join(directory, 'compactions.jsonl'), 'utf8'), /"action":"answer".*"device":"Pixel"/);
  const { body } = await page('/api/remote'); assert.ok(!JSON.stringify(body).includes('relay-token')); assert.match(describeRemote(body.remote).text, /1 台设备正在使用/);
  await change({ action: 'disable' }); await until(() => phone.cut || !phone.secure || server.remote.host.channels.size === 0, 'cut off'); assert.equal(server.remote.api.views.size, 0);
});

test('a damaged settings file switches remote control off, not Plexus', async t => {
  const directory = await mkdtemp(join(root, '.plexus', 'test-tmp', 'plexus-broken-')); await mkdir(join(directory, '.plexus', 'remote'), { recursive: true }); await writeFile(join(directory, '.plexus', 'remote', 'remote.json'), '{');
  const server = await startServer({ root: directory, port: 0, defaultDirectory: directory, adapters: {}, startMonitoring: false }); t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  assert.equal((await fetch(server.url + '/api/remote')).status, 503); assert.match((await (await fetch(server.url + '/api/config')).json()).warnings.join(), /远程控制不可用/);
  for (const path of ['/remote-pane.mjs', '/traffic-pane.mjs', '/qr.mjs']) assert.equal((await fetch(server.url + path)).status, 200, path);
});
