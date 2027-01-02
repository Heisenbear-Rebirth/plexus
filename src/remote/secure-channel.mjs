import { MAX_NOISE_MESSAGE } from './noise.mjs';

// JSON messages over an established Noise session. A message longer than one
// frame is split; the first byte of each frame says whether more follows. A
// part of a file travels as it is, next to a short message: byte 2, the length
// of the message in two bytes, the message, and the rest is the part.
const CHUNK = MAX_NOISE_MESSAGE - 16 - 1;
export const MAX_INCOMING = 1024 * 1024;
export const MAX_OUTGOING = 8 * 1024 * 1024;

export class SecureChannel {
  constructor({ send, receive }, transmit) { this.sending = send; this.receiving = receive; this.transmit = transmit; this.parts = []; this.size = 0; }
  send(value, part) {
    const data = Buffer.from(JSON.stringify(value));
    if (part) {
      if (data.length + part.length + 2 > CHUNK) throw new Error('Message too large.');
      const head = Buffer.from([2, 0, 0]); head.writeUInt16BE(data.length, 1); return this.transmit(this.sending.encrypt(Buffer.concat([head, data, part])));
    }
    if (data.length > MAX_OUTGOING) throw new Error('Message too large.');
    for (let offset = 0; offset === 0 || offset < data.length; offset += CHUNK) {
      const more = offset + CHUNK < data.length;
      this.transmit(this.sending.encrypt(Buffer.concat([Buffer.from([more ? 1 : 0]), data.subarray(offset, offset + CHUNK)])));
    }
  }
  // Returns a complete message, or undefined while more frames are to come.
  // Throws on anything invalid; the connection must then be closed.
  receive(frame) {
    const plain = this.receiving.decrypt(frame);
    if (plain[0] === 2 && !this.parts.length && plain.length >= 3) {
      const end = 3 + plain.readUInt16BE(1); if (end > plain.length) throw new Error('Invalid frame.');
      const value = JSON.parse(plain.subarray(3, end).toString('utf8')); if (!value || typeof value !== 'object') throw new Error('Invalid frame.');
      return { ...value, data: plain.subarray(end) };
    }
    if (!plain.length || plain[0] > 1) throw new Error('Invalid frame.');
    this.size += plain.length - 1;
    if (this.size > MAX_INCOMING) throw new Error('Message too large.');
    this.parts.push(plain.subarray(1));
    if (plain[0] === 1) return undefined;
    const data = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts, this.size);
    this.parts = []; this.size = 0;
    return JSON.parse(data.toString('utf8'));
  }
}
