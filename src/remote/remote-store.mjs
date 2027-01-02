import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { keyPair } from './noise.mjs';

// This computer's remote-control settings: its own key, the relay login and the
// paired phones. The file stays in the data directory, like connection.json.
const AUDIT_LIMIT = 2 * 1024 * 1024;
// A virus scanner may hold on to the file that was just written for a moment.
async function replace(from, to) {
  for (let wait = 10; ; wait *= 2) {
    try { return await rename(from, to); }
    catch (error) { if (wait > 160 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error; }
    await new Promise(done => setTimeout(done, wait));
  }
}
export const hostId = publicKey => createHash('sha256').update(publicKey).digest('base64url');

export class RemoteStore {
  constructor(directory) { this.directory = directory; this.file = join(directory, 'remote.json'); this.writing = Promise.resolve(); }
  async load() {
    let saved = {};
    try { saved = JSON.parse(await readFile(this.file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw new Error('远程控制的设置文件无法读取：' + this.file); }
    this.enabled = saved.enabled === true;
    this.relay = saved.relay?.url && saved.relay?.token ? saved.relay : null;
    this.identity = saved.identity ? keyPair(Buffer.from(saved.identity, 'base64')) : null;
    this.devices = Array.isArray(saved.devices) ? saved.devices : [];
    return this;
  }
  async save() {
    const content = JSON.stringify({ enabled: this.enabled, relay: this.relay, identity: this.identity?.private.toString('base64') ?? null, devices: this.devices }, null, 2) + '\n';
    this.writing = this.writing.catch(() => {}).then(async () => {
      await mkdir(this.directory, { recursive: true });
      await writeFile(this.file + '.tmp', content, { encoding: 'utf8', mode: 0o600 }); await replace(this.file + '.tmp', this.file);
    });
    return this.writing;
  }
  // Created on first use, so a computer that never uses remote control has no key.
  async key() { if (!this.identity) { this.identity = keyPair(); await this.save(); } return this.identity; }
  device(publicKey) { const key = publicKey.toString('base64'); return this.devices.find(d => d.publicKey === key) ?? null; }
  async addDevice(publicKey, name) {
    const secret = randomBytes(32), key = publicKey.toString('base64');
    this.devices = this.devices.filter(d => d.publicKey !== key);
    const device = { id: randomUUID(), name, publicKey: key, secret: secret.toString('base64'), addedAt: new Date().toISOString(), lastSeenAt: null };
    this.devices.push(device); await this.save(); return device;
  }
  // Whether a phone asks for notifications, also while it is out of reach.
  async setAlerts(id, on) { const device = this.devices.find(d => d.id === id); if (device && Boolean(device.alerts) !== on) { device.alerts = on; await this.save(); } }
  // Whether it is a phone or a Mac; the apps say so when they ask for their newest version.
  async setKind(id, kind) { const device = this.devices.find(d => d.id === id); if (device && device.kind !== kind) { device.kind = kind; await this.save(); } }
  // Only the first Mac app, 0.7.0, never asks.
  kindOf(id) { return this.devices.find(d => d.id === id)?.kind ?? 'mac'; }
  async removeDevice(id) {
    const count = this.devices.length; this.devices = this.devices.filter(d => d.id !== id);
    if (this.devices.length !== count) await this.save();
    return this.devices.length !== count;
  }
  publicDevices() { return this.devices.map(({ id, name, addedAt, lastSeenAt }) => ({ id, name, addedAt, lastSeenAt })); }
  // What was done from which phone and when, never what was said.
  async audit(event) {
    const file = join(this.directory, 'audit.jsonl');
    await mkdir(this.directory, { recursive: true });
    if ((await stat(file).catch(() => null))?.size > AUDIT_LIMIT) await rename(file, file + '.old').catch(() => {});
    await appendFile(file, JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n', 'utf8');
  }
}
