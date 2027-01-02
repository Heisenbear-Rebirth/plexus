import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';

// The apps that came with this Plexus, so that a paired phone or Mac can bring
// itself up to date without reaching any other address. `phone/` is made by
// scripts/pack-phone-app.mjs; without it there is nothing to offer. Android
// installs its app only if it carries the same signature as the one already
// there, the Mac app only if our own key has signed it.
export const PART = 48000; // As base64 it fits one encrypted frame.
const APPS = { android: ['version.json', 'plexus.apk.gz'], mac: ['mac.json', 'plexus-mac.zip'] };
const named = r => typeof r?.version === 'string' && Number.isSafeInteger(r.code);
const whole = r => named(r) && Number.isSafeInteger(r.size) && r.size > 0 && /^[0-9a-f]{64}$/.test(r.sha256 ?? '');

export class PhoneRelease {
  constructor(folder) { this.folder = folder; this.known = {}; }
  async #read(app) { try { return JSON.parse(await readFile(join(this.folder, APPS[app][0]), 'utf8')); } catch { return null; /* none, or not readable */ } }
  async offer() {
    const r = await this.#read('android');
    return this.known.android = whole(r) ? { version: r.version, code: r.code, size: r.size, sha256: r.sha256, part: PART } : null;
  }
  // Without the package the Mac app is only named, and the user fetches it from its page.
  async mac() {
    const r = await this.#read('mac'), signed = whole(r) && /^[\w+/]{86}==$/.test(r.signature ?? '');
    this.known.mac = signed ? r : null;
    return { platform: 'mac', ...(named(r) ? { version: r.version, code: r.code } : {}), ...(signed ? { size: r.size, sha256: r.sha256, signature: r.signature, part: PART } : {}) };
  }
  // One part of a package. The app names the one it is downloading, so that it
  // never puts parts of two versions together.
  async part(sha256, offset) {
    const find = () => Object.keys(APPS).find(app => this.known[app]?.sha256 === sha256);
    if (typeof sha256 === 'string' && !find()) { await this.offer(); await this.mac(); }
    const app = typeof sha256 === 'string' ? find() : undefined;
    if (!app) throw new Error('电脑上的应用已经换了版本，请重新检查。');
    const { size } = this.known[app];
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= size) throw new Error('下载位置无效。');
    const file = await open(join(this.folder, APPS[app][1]), 'r');
    try {
      const data = Buffer.alloc(Math.min(PART, size - offset)), { bytesRead } = await file.read(data, 0, data.length, offset);
      if (bytesRead !== data.length) throw new Error('电脑上的应用不完整。');
      return data.toString('base64');
    } finally { await file.close(); }
  }
}
