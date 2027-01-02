import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';

// The phone app that came with this Plexus, so that a paired phone can bring
// itself up to date without reaching any other address. `phone/` is made by
// scripts/pack-phone-app.mjs; without it there is nothing to offer. Android
// installs it only if it carries the same signature as the app already there.
export const PART = 48000; // As base64 it fits one encrypted frame.

export class PhoneRelease {
  constructor(folder) { this.folder = folder; this.known = null; }
  async offer() {
    let r = null;
    try { r = JSON.parse(await readFile(join(this.folder, 'version.json'), 'utf8')); } catch { /* none, or not readable */ }
    const right = typeof r?.version === 'string' && Number.isSafeInteger(r.code) && Number.isSafeInteger(r.size) && r.size > 0 && /^[0-9a-f]{64}$/.test(r.sha256 ?? '');
    return this.known = right ? { version: r.version, code: r.code, size: r.size, sha256: r.sha256, part: PART } : null;
  }
  // The Mac app that belongs to this Plexus. It is only named: the user fetches
  // it from its page, so that macOS checks it like every other app.
  async mac() {
    try { const { version, code } = JSON.parse(await readFile(join(this.folder, 'mac.json'), 'utf8')); if (typeof version === 'string' && Number.isSafeInteger(code)) return { platform: 'mac', version, code }; } catch { /* none, or not readable */ }
    return { platform: 'mac' };
  }
  // One part of the compressed package. The phone names the one it is
  // downloading, so that it never puts parts of two versions together.
  async part(sha256, offset) {
    if (this.known?.sha256 !== sha256) await this.offer();
    if (!this.known || this.known.sha256 !== sha256) throw new Error('电脑上的手机应用已经换了版本，请重新检查。');
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= this.known.size) throw new Error('下载位置无效。');
    const file = await open(join(this.folder, 'plexus.apk.gz'), 'r');
    try {
      const data = Buffer.alloc(Math.min(PART, this.known.size - offset)), { bytesRead } = await file.read(data, 0, data.length, offset);
      if (bytesRead !== data.length) throw new Error('电脑上的手机应用不完整。');
      return data.toString('base64');
    } finally { await file.close(); }
  }
}
