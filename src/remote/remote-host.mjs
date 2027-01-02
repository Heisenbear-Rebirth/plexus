import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { Responder } from './noise.mjs';
import { SecureChannel } from './secure-channel.mjs';
import { hostId } from './remote-store.mjs';

export const PAIRING_MS = 10 * 60 * 1000;
const HANDSHAKE_MS = 20000, PING_MS = 30000, SILENCE_MS = 80000, MAX_CHANNELS = 8, MAX_BUFFERED = 8 * 1024 * 1024;
const PROTOCOL = 1;
const same = (a, b) => typeof a === 'string' && a === b;

export function relayAddress(input) {
  let url;
  try { url = new URL(/^[a-z]+:\/\//i.test(String(input).trim()) ? String(input).trim() : 'https://' + String(input).trim()); } catch { throw new Error('服务器地址格式不正确。'); }
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('服务器地址必须使用 https。');
  if (url.username || url.password || url.search || url.hash) throw new Error('服务器地址只需要填域名。');
  return url.origin;
}

// Keeps one outgoing connection to the relay and answers paired phones on it.
// Nothing listens on this computer. `connect(phone)` receives a phone that has
// proved its key and shared secret, and returns its message handler.
export class RemoteHost {
  constructor({ store, connect, version = '', onChange = () => {}, onTraffic = () => {}, WebSocketImpl = globalThis.WebSocket, fetchImpl = globalThis.fetch, name = hostname(), now = Date.now }) {
    Object.assign(this, { store, connect, version, onChange, onTraffic, WebSocketImpl, fetchImpl, name, now });
    this.state = 'off'; this.error = null; this.channels = new Map(); this.pairing = null; this.attempt = 0; this.closed = false; this.generation = 0;
  }
  change(state, error = null) { if (this.state !== state || this.error !== error) { this.state = state; this.error = error; this.onChange(); } }
  status() {
    return { enabled: this.store.enabled, files: this.store.files, state: this.state, error: this.error, relay: this.store.relay ? { url: this.store.relay.url, username: this.store.relay.username } : null,
      devices: this.store.publicDevices().map(d => ({ ...d, online: [...this.channels.values()].some(c => c.device?.id === d.id) })),
      pairing: this.pairing ? { expiresAt: new Date(this.pairing.expiresAt).toISOString() } : null, computer: this.name };
  }

  async login({ url, username, password }) {
    const address = relayAddress(url);
    if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password) throw new Error('请输入用户名和密码。');
    let response, body;
    try {
      response = await this.fetchImpl(address + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: username.trim(), password }), redirect: 'error', signal: AbortSignal.timeout(20000) });
      body = await response.json();
    } catch { throw new Error('连不上服务器，或对方不是 Plexus 中继。'); }
    if (!response.ok || typeof body?.token !== 'string') throw new Error(typeof body?.error === 'string' ? body.error : '登录失败。');
    await this.logout();
    this.store.relay = { url: address, username: body.username, token: body.token };
    await this.store.save(); this.restart();
  }
  // The current password goes to the relay once and is not kept here.
  async changePassword({ current, next, signOutOthers }) {
    const relay = this.store.relay; if (!relay) throw new Error('还没有登录服务器。');
    if (typeof current !== 'string' || !current || typeof next !== 'string' || !next) throw new Error('请输入当前密码和新密码。');
    let response, body;
    try {
      response = await this.fetchImpl(relay.url + '/api/password', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${relay.token}` }, body: JSON.stringify({ current, next, signOutOthers: signOutOthers === true }), redirect: 'error', signal: AbortSignal.timeout(20000) });
      body = await response.json();
    } catch { throw new Error('连不上服务器，请稍后再试。'); }
    if (!response.ok) throw new Error(response.status === 404 ? '服务器版本较旧，还不能修改密码。' : typeof body?.error === 'string' ? body.error : '修改失败。');
  }
  async logout() {
    const relay = this.store.relay;
    this.cancelPairing();
    if (!relay) return;
    this.store.relay = null; await this.store.save(); this.restart();
    // The login also ends on the server; if that fails it expires by itself.
    await this.fetchImpl(relay.url + '/api/logout', { method: 'POST', headers: { Authorization: `Bearer ${relay.token}` }, signal: AbortSignal.timeout(5000) }).catch(() => {});
  }
  async setEnabled(enabled) { this.store.enabled = enabled; await this.store.save(); if (!enabled) this.cancelPairing(); this.restart(); }
  async removeDevice(id) {
    for (const [channel, entry] of this.channels) if (entry.device?.id === id) this.end(channel);
    const removed = await this.store.removeDevice(id); if (removed) await this.store.audit({ type: 'device_removed', device: id }); this.onChange(); return removed;
  }

  // The code carries a one-time secret. Whoever scans it first becomes a paired device.
  async startPairing() {
    if (this.state !== 'online') throw new Error('还没有连上服务器，暂时不能配对。');
    const identity = await this.store.key();
    this.cancelPairing(false);
    const secret = randomBytes(32), id = randomBytes(9).toString('base64url');
    this.pairing = { id, secret, expiresAt: this.now() + PAIRING_MS, timer: setTimeout(() => this.cancelPairing(), PAIRING_MS) };
    this.pairing.timer.unref?.(); this.onChange();
    const code = 'plexus1:' + Buffer.from(JSON.stringify({ r: this.store.relay.url, u: this.store.relay.username, k: identity.public.toString('base64url'), p: id, s: secret.toString('base64url') })).toString('base64url');
    return { code, expiresAt: new Date(this.pairing.expiresAt).toISOString() };
  }
  cancelPairing(notify = true) { if (!this.pairing) return; clearTimeout(this.pairing.timer); this.pairing = null; if (notify) this.onChange(); }

  start() { this.restart(); }
  close() { this.closed = true; this.cancelPairing(false); this.restart(); }
  restart() {
    this.generation++; clearTimeout(this.retry); clearInterval(this.beat);
    const socket = this.socket; this.socket = null;
    for (const channel of [...this.channels.keys()]) this.end(channel, false);
    if (socket) try { socket.close(1000); } catch { /* already closed */ }
    this.attempt = 0;
    if (this.closed || !this.store.enabled) return this.change('off');
    if (!this.store.relay) return this.change('signed-out');
    void this.dial(this.generation);
  }
  async dial(generation) {
    this.change('connecting', this.error);
    const relay = this.store.relay, identity = await this.store.key();
    if (generation !== this.generation) return;
    const socket = new this.WebSocketImpl(`${relay.url.replace(/^http/, 'ws')}/api/host?id=${hostId(identity.public)}`, { headers: { Authorization: `Bearer ${relay.token}` } });
    socket.binaryType = 'arraybuffer'; this.socket = socket;
    let heard = this.now(), over = false;
    const lost = async code => {
      if (over) return; over = true;
      if (generation !== this.generation) return;
      clearInterval(this.beat); this.socket = null;
      for (const channel of [...this.channels.keys()]) this.end(channel, false);
      // The handshake error hides its reason, so ask whether the login still works.
      const checked = code === 4003 ? 401 : await this.fetchImpl(relay.url + '/api/hosts', { headers: { Authorization: `Bearer ${relay.token}` }, signal: AbortSignal.timeout(10000) }).then(r => r.status, () => 0);
      if (generation !== this.generation) return;
      if (checked === 401) return this.change('signed-out', '服务器上的登录已失效，请重新登录。');
      if (code === 4000) return this.change('replaced', '同一台电脑的另一个 Plexus 正在使用这个连接。');
      this.change('connecting', checked ? '与服务器的连接断开，正在重连。' : '连不上服务器，正在重试。');
      const wait = Math.min(60000, 1000 * 2 ** this.attempt++) * (0.7 + Math.random() * 0.6);
      this.retry = setTimeout(() => void this.dial(generation), wait); this.retry.unref?.();
    };
    socket.addEventListener('open', () => {
      if (generation !== this.generation) return socket.close();
      heard = this.now(); this.change('online');
      this.beat = setInterval(() => {
        if (this.now() - heard > SILENCE_MS) { try { socket.close(); } catch { /* gone */ } return void lost(1006); }
        if (this.now() - heard < 2 * PING_MS) this.attempt = 0;
        try { this.say(socket, { type: 'ping' }); } catch { /* the close event follows */ }
      }, PING_MS); this.beat.unref?.();
    });
    socket.addEventListener('message', event => {
      if (generation !== this.generation) return;
      heard = this.now(); this.onTraffic(null, typeof event.data === 'string' ? event.data.length : event.data.byteLength, 0);
      try { if (typeof event.data === 'string') this.order(JSON.parse(event.data)); else this.frame(Buffer.from(event.data)); }
      catch { /* A malformed relay message is ignored; channel errors are handled per channel. */ }
    });
    socket.addEventListener('close', event => void lost(event.code)); socket.addEventListener('error', () => void lost(1006));
  }

  order(message) {
    if (message.type === 'open' && Number.isInteger(message.channel)) {
      if (this.channels.size >= MAX_CHANNELS) return this.tell(message.channel);
      const entry = { channel: message.channel, address: typeof message.address === 'string' ? message.address.slice(0, 60) : null, stage: 'handshake' };
      entry.timer = setTimeout(() => this.end(message.channel), HANDSHAKE_MS); entry.timer.unref?.();
      this.channels.set(message.channel, entry);
    } else if (message.type === 'close') this.end(message.channel, false);
  }
  frame(data) {
    const entry = this.channels.get(data.readUInt32BE(0)); if (!entry) return;
    try { this.accept(entry, data.subarray(4)); } catch { this.end(entry.channel); }
    if (entry.device) this.onTraffic(entry.device.id, 0, data.length - 4);
  }
  transmit(entry, frame) {
    if (this.channels.get(entry.channel) !== entry || !this.socket) return;
    const head = Buffer.alloc(4); head.writeUInt32BE(entry.channel);
    if (this.socket.bufferedAmount > MAX_BUFFERED) return this.end(entry.channel);
    this.socket.send(Buffer.concat([head, frame])); this.onTraffic(null, 0, head.length + frame.length); if (entry.device) this.onTraffic(entry.device.id, frame.length, 0);
  }
  accept(entry, frame) {
    if (entry.stage === 'handshake') {
      const handshake = new Responder({ local: this.store.identity }), { remote, payload } = handshake.read(frame);
      const hello = JSON.parse(payload.toString('utf8'));
      if (hello.v !== PROTOCOL) throw new Error('Unsupported protocol.');
      if (hello.pair !== undefined) {
        if (!this.pairing || !same(hello.pair, this.pairing.id) || this.now() >= this.pairing.expiresAt) throw new Error('No such pairing.');
        entry.pairing = this.pairing;
      } else entry.device = this.store.device(remote);
      if (!entry.pairing && !entry.device) throw new Error('Unknown device.');
      const answer = handshake.answer(entry.pairing?.secret ?? Buffer.from(entry.device.secret, 'base64'), Buffer.from(JSON.stringify({ v: PROTOCOL, name: this.name, plexus: this.version })));
      entry.remote = remote; entry.secure = new SecureChannel(answer, out => this.transmit(entry, out)); entry.stage = 'proof';
      return this.transmit(entry, answer.message);
    }
    const message = entry.secure.receive(frame); // Throws unless the phone knows the shared secret.
    if (message === undefined) return;
    if (entry.stage === 'proof') {
      clearTimeout(entry.timer);
      if (entry.pairing) {
        // Only one phone can use a code, also when two scan it at the same moment.
        if (this.pairing !== entry.pairing || message.op !== 'pair') throw new Error('The pairing is over.');
        this.cancelPairing(); entry.stage = 'paired';
        const name = typeof message.name === 'string' && message.name.trim() ? message.name.trim().slice(0, 60) : '手机';
        return void this.store.addDevice(entry.remote, name).then(async device => {
          await this.store.audit({ type: 'device_paired', device: device.id, name, address: entry.address });
          entry.secure.send({ ev: 'paired', secret: device.secret, device: device.id }); this.onChange();
        }).catch(() => this.end(entry.channel));
      }
      // A phone holds one connection; an earlier one that has not timed out yet is over.
      for (const other of [...this.channels.values()]) if (other !== entry && other.stage === 'open' && other.device?.id === entry.device.id) this.end(other.channel);
      entry.stage = 'open'; entry.device.lastSeenAt = new Date(this.now()).toISOString(); void this.store.save().catch(() => {});
      entry.phone = this.connect({ device: { id: entry.device.id, name: entry.device.name }, address: entry.address, close: () => this.end(entry.channel),
        send: (value, part) => { if (this.channels.get(entry.channel) === entry) entry.secure.send(value, part); } });
      void this.store.audit({ type: 'device_connected', device: entry.device.id, address: entry.address }).catch(() => {}); this.onChange();
    }
    if (entry.stage === 'open') entry.phone.receive(message);
  }
  tell(channel) { try { if (this.socket) this.say(this.socket, { type: 'close', channel }); } catch { /* the connection is ending */ } }
  say(socket, order) { const text = JSON.stringify(order); socket.send(text); this.onTraffic(null, 0, text.length); }
  end(channel, tell = true) {
    const entry = this.channels.get(channel); if (!entry) return;
    clearTimeout(entry.timer); this.channels.delete(channel); if (tell) this.tell(channel);
    if (entry.phone) { entry.phone.close(); this.onChange(); }
  }
}
