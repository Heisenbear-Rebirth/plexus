import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, mkdtemp, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { tmpdir } from './fixtures/temporary-directory.mjs';
import { Phone, readCode } from './fixtures/remote-phone.mjs';
import { keyPair } from '../src/remote/noise.mjs';
import { SecureChannel, MAX_INCOMING } from '../src/remote/secure-channel.mjs';
import { CipherState } from '../src/remote/noise.mjs';
import { RemoteHost, relayAddress } from '../src/remote/remote-host.mjs';
import { RemoteStore, hostId } from '../src/remote/remote-store.mjs';

test('a phone is paired also while something holds on to the settings file', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-held-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const store = await new RemoteStore(directory).load();
  await mkdir(store.file); // Windows refuses to put a file there, with the same words as for one that is in use.
  const adding = store.addDevice(keyPair().public, '手机'); setTimeout(() => rmdir(store.file), 60);
  await adding;
  assert.deepEqual((await new RemoteStore(directory).load()).devices.map(d => d.name), ['手机']);
});

const tick = () => new Promise(done => setTimeout(done, 5));
const until = async (read, what) => { for (let i = 0; i < 400; i++) { const v = await read(); if (v) return v; await tick(); } throw new Error('Timed out: ' + what); };

// Stands in for the relay: one computer connection, any number of phones.
class FakeRelay {
  constructor() { this.login = 200; this.sockets = []; this.phones = new Map(); this.next = 0; const relay = this;
    this.WebSocketImpl = class extends EventTarget {
      constructor(url, options) { super(); Object.assign(this, { url, options, bufferedAmount: 0 }); relay.sockets.push(this);
        setTimeout(() => { if (relay.login === 200) { relay.host = this; this.dispatchEvent(new Event('open')); } else this.dispatchEvent(new Event('error')); }, 1); }
      send(data) { if (typeof data === 'string') return relay.order(JSON.parse(data)); const frame = Buffer.from(data); relay.phones.get(frame.readUInt32BE(0))?.frame(Buffer.from(frame.subarray(4))); }
      close(code = 1000) { if (this.gone) return; this.gone = true; setTimeout(() => this.dispatchEvent(Object.assign(new Event('close'), { code })), 0); }
    };
    this.fetchImpl = async (url, options) => { this.requests ??= []; this.requests.push([new URL(url).pathname, options]);
      if (url.endsWith('/api/login')) { const { username, password } = JSON.parse(options.body); return password === 'right password' ? new Response(JSON.stringify({ token: 'tok', username })) : new Response(JSON.stringify({ error: '用户名或密码错误。' }), { status: 401 }); }
      return new Response('{}', { status: this.login }); };
  }
  order(message) { if (message.type === 'close') { const phone = this.phones.get(message.channel); this.phones.delete(message.channel); if (phone) phone.cut = true; } }
  tell(data) { this.host.dispatchEvent(Object.assign(new Event('message'), { data })); }
  phone(options) {
    const channel = ++this.next, phone = new Phone({ ...options, send: frame => { const head = Buffer.alloc(4); head.writeUInt32BE(channel); const b = Buffer.concat([head, frame]); this.tell(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); } });
    phone.channel = channel; this.phones.set(channel, phone); this.tell(JSON.stringify({ type: 'open', channel, address: '203.0.113.7' })); phone.start(); return phone;
  }
}
async function setup(t, { signIn = true } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'plexus-remote-')), relay = new FakeRelay(), served = [];
  const store = await new RemoteStore(directory).load();
  const traffic = []; // [device or null for this computer, received, sent]
  const host = new RemoteHost({ store, version: '9.9.9', name: 'DESK', onTraffic: (...counted) => traffic.push(counted), WebSocketImpl: relay.WebSocketImpl, fetchImpl: relay.fetchImpl,
    connect: phone => { const entry = { phone, received: [], closed: false }; served.push(entry); return { receive: m => { entry.received.push(m); phone.send({ id: m.id, result: { echo: m.op } }); }, close: () => { entry.closed = true; } }; } });
  t.after(async () => { host.close(); await store.writing; await tick(); await rm(directory, { recursive: true, force: true }); });
  if (signIn) { await host.setEnabled(true); await host.login({ url: 'relay.example.com', username: 'alice', password: 'right password' }); await until(() => host.state === 'online', 'online'); }
  const pair = async (name = 'Pixel') => {
    const code = readCode((await host.startPairing()).code), phone = relay.phone({ key: code.key, secret: code.secret, pair: code.pair });
    await phone.until(p => p.secure, 'handshake'); phone.say({ op: 'pair', name });
    const paired = await phone.until(p => p.inbox.find(m => m.ev === 'paired'), 'paired');
    return { local: phone.local, key: code.key, secret: Buffer.from(paired.secret, 'base64'), device: paired.device, code };
  };
  return { directory, relay, store, host, served, pair, traffic };
}

test('a phone pairs once with the code, then connects with its own key and secret', async t => {
  const s = await setup(t);
  assert.match(s.relay.sockets[0].url, /^wss:\/\/relay\.example\.com\/api\/host\?id=[\w-]{43}$/);
  assert.equal(s.relay.sockets[0].options.headers.Authorization, 'Bearer tok');
  const known = await s.pair();
  assert.equal(s.served.length, 0, 'pairing alone opens nothing');
  assert.deepEqual(s.host.status().devices.map(d => [d.name, d.online]), [['Pixel', false]]);
  assert.equal(s.host.status().pairing, null, 'the code is used up');

  const phone = s.relay.phone(known); await phone.until(p => p.secure, 'handshake');
  assert.deepEqual(phone.computer, { v: 1, name: 'DESK', plexus: '9.9.9' });
  assert.deepEqual(await phone.ask('sessions'), { echo: 'sessions' });
  assert.equal(s.host.status().devices[0].online, true);

  const again = s.relay.phone({ key: known.code.key, secret: known.code.secret, pair: known.code.pair });
  await until(() => again.cut, 'the used code is refused'); assert.equal(again.secure, undefined);
  const saved = await readFile(join(s.directory, 'audit.jsonl'), 'utf8');
  assert.match(saved, /device_paired/); assert.ok(!saved.includes(known.secret.toString('base64')));
  assert.ok(!JSON.stringify(s.host.status()).includes('secret') && !JSON.stringify(s.host.status()).includes('tok"'), 'the page never sees secrets');
});

test('strangers get nothing: an unknown key, a known key without the secret, a wrong code, and garbage', async t => {
  const s = await setup(t), known = await s.pair();
  for (const [what, options] of Object.entries({ 'unknown key': { key: known.key, secret: known.secret }, 'made-up pairing': { key: known.key, secret: randomBytes(32), pair: 'AAAAAAAAAAAA' } })) {
    const phone = s.relay.phone(options); await until(() => phone.cut, what); assert.equal(phone.secure, undefined, what);
  }
  // Someone who copied only the phone's key: the computer answers, but nothing they send decrypts.
  const thief = s.relay.phone({ ...known, secret: randomBytes(32), local: known.local, send: null });
  assert.equal(thief.secure, undefined);
  s.relay.tell(new Uint8Array([0, 0, 0, thief.channel, ...randomBytes(60)]).buffer); await until(() => thief.cut, 'cut after a bad frame');
  s.relay.tell('not json'); s.relay.tell(new Uint8Array([0, 0, 0, 99, 1, 2, 3]).buffer);
  // Someone who pairs is not connected by that: whatever they ask for before, files included, ends the attempt.
  const code = readCode((await s.host.startPairing()).code), eager = s.relay.phone({ key: code.key, secret: code.secret, pair: code.pair }); await eager.until(p => p.secure, 'handshake');
  eager.say({ id: 1, op: 'files' }); await until(() => eager.cut, 'cut for asking before it is paired'); assert.ok(!eager.inbox.length);
  assert.equal(s.served.length, 0); assert.equal(s.host.state, 'online');
});

test('a code works for ten minutes, one phone, and only while it is shown', async t => {
  const s = await setup(t), late = readCode((await s.host.startPairing()).code);
  const real = s.host.now; s.host.now = () => real() + 11 * 60e3;
  const phone = s.relay.phone({ key: late.key, secret: late.secret, pair: late.pair }); await until(() => phone.cut, 'expired'); s.host.now = real;
  const code = readCode((await s.host.startPairing()).code);
  const [a, b] = [0, 1].map(() => s.relay.phone({ key: code.key, secret: code.secret, pair: code.pair }));
  a.say({ op: 'pair', name: 'A' }); b.say({ op: 'pair', name: 'B' });
  await a.until(p => p.inbox.some(m => m.ev === 'paired'), 'first'); await until(() => b.cut, 'second is refused');
  assert.deepEqual(s.host.status().devices.map(d => d.name), ['A']);
  const open = readCode((await s.host.startPairing()).code); s.host.cancelPairing();
  const cancelled = s.relay.phone({ key: open.key, secret: open.secret, pair: open.pair }); await until(() => cancelled.cut, 'cancelled');
});

test('removing a phone or switching remote control off ends its connection at once', async t => {
  const s = await setup(t), one = await s.pair('one'), two = await s.pair('two');
  const first = s.relay.phone(one), second = s.relay.phone(two);
  await first.ask('x'); await second.ask('x');
  await s.host.removeDevice(one.device);
  assert.ok(first.cut); assert.equal(s.served[0].closed, true); assert.deepEqual(await second.ask('y'), { echo: 'y' });
  const back = s.relay.phone(one); await until(() => back.cut, 'a removed phone cannot return');
  await s.host.setEnabled(false);
  assert.equal(s.served[1].closed, true); assert.equal(s.host.state, 'off'); await until(() => s.relay.host.gone, 'disconnected');
  await assert.rejects(s.host.startPairing(), /还没有连上/);
  const reopened = await new RemoteStore(s.directory).load();
  assert.deepEqual([reopened.enabled, reopened.devices.map(d => d.name), reopened.relay.username], [false, ['two'], 'alice']);
  assert.deepEqual(reopened.identity.public, s.store.identity.public);
});

test('the same phone connecting again takes the place of its earlier connection', async t => {
  const s = await setup(t), known = await s.pair(), other = await s.pair('Tablet');
  const join = async k => { const p = s.relay.phone({ key: k.key, local: k.local, secret: k.secret }); await p.until(x => x.secure, 'handshake'); p.say({ id: 1, op: 'hi' }); await p.until(x => x.inbox.length, 'answer'); return p; };
  const first = await join(known), tablet = await join(other), second = await join(known);
  assert.ok(first.cut, 'a connection the network dropped does not use up a place'); assert.ok(!tablet.cut && !second.cut); assert.equal(s.served.filter(x => !x.closed).length, 2);
});

test('what a phone and the computer send and receive is counted, each from its own side', async t => {
  const s = await setup(t), known = await s.pair(), sum = who => s.traffic.filter(([device]) => device === who).reduce((a, [, r, w]) => [a[0] + r, a[1] + w], [0, 0]);
  s.traffic.length = 0; const phone = s.relay.phone(known); await phone.until(p => p.secure, 'handshake');
  const opened = JSON.stringify({ type: 'open', channel: phone.channel, address: '203.0.113.7' }).length, hello = sum(known.device); assert.ok(hello[0] > 50 && hello[1] > 50);
  assert.deepEqual(sum(null), [opened + hello[1] + 4, hello[0] + 4], 'the computer carries the same, and the number of the connection with it');
  s.traffic.length = 0; let received = 0, sent = 0, frames = 0; const frame = phone.frame.bind(phone), send = phone.sendFrame;
  phone.frame = data => { received += data.length; frames++; frame(data); }; phone.secure.transmit = data => { sent += data.length; frames++; send(data); };
  for (const text of ['a', 'b'.repeat(200000)]) await phone.ask('about', { text });
  assert.ok(sent > 200000 && frames > 5); assert.deepEqual(sum(known.device), [received, sent]);
  const all = sum(null); assert.equal(all[0] + all[1], received + sent + 4 * frames);
});

test('signing in: https only, clear errors, and an ended login is not retried forever', async t => {
  const s = await setup(t, { signIn: false });
  for (const bad of ['http://relay.example.com', 'ftp://x', 'https://user:pw@x.com', 'https://x.com/?a=1', '::']) assert.throws(() => relayAddress(bad), undefined, bad);
  assert.equal(relayAddress(' relay.example.com '), 'https://relay.example.com'); assert.equal(relayAddress('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  await s.host.setEnabled(true); assert.equal(s.host.state, 'signed-out');
  await assert.rejects(s.host.login({ url: 'relay.example.com', username: 'alice', password: 'wrong' }), /用户名或密码错误/);
  assert.equal(s.store.relay, null);
  s.relay.login = 401; await s.host.login({ url: 'relay.example.com', username: 'alice', password: 'right password' });
  await until(() => s.host.state === 'signed-out', 'signed out'); assert.match(s.host.error, /重新登录/);
  const dials = s.relay.sockets.length; await new Promise(done => setTimeout(done, 60)); assert.equal(s.relay.sockets.length, dials);
});

test('a lost connection is retried, and phones connected through it are dropped', async t => {
  const s = await setup(t), known = await s.pair(), phone = s.relay.phone(known); await phone.ask('x');
  s.relay.host.close(1006); await until(() => s.host.state === 'connecting', 'noticed'); assert.equal(s.served[0].closed, true);
  await until(() => s.host.state === 'online' && s.relay.sockets.length === 2, 'reconnected');
  assert.deepEqual(await s.relay.phone(known).until(p => p.secure && p.computer, 'handshake').then(c => c.name), 'DESK');
  s.relay.host.close(4000); await until(() => s.host.state === 'replaced', 'another Plexus took over');
});

test('long messages are split and rejoined; oversized ones end the connection', () => {
  const [a, b] = [randomBytes(32), randomBytes(32)], got = [];
  const right = new SecureChannel({ send: new CipherState(b), receive: new CipherState(a) }, () => {}), frames = [];
  const left = new SecureChannel({ send: new CipherState(a), receive: new CipherState(b) }, f => frames.push(f));
  const value = { text: '数据🙂'.repeat(20000) }; left.send(value);
  assert.ok(frames.length > 2 && frames.every(f => f.length <= 65535));
  for (const f of frames.splice(0)) { const m = right.receive(f); if (m) got.push(m); }
  assert.deepEqual(got, [value]);
  left.send({ text: 'x'.repeat(MAX_INCOMING) }); assert.throws(() => frames.forEach(f => right.receive(f)), /too large/);
});
