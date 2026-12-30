import { MAX_NOISE_MESSAGE } from './noise.mjs';

// JSON messages over an established Noise session. A message longer than one
// frame is split; the first byte of each frame says whether more follows.
const CHUNK = MAX_NOISE_MESSAGE - 16 - 1;
export const MAX_INCOMING = 1024 * 1024;
export const MAX_OUTGOING = 8 * 1024 * 1024;

export class SecureChannel {
  constructor({ send, receive }, transmit) { this.sending = send; this.receiving = receive; this.transmit = transmit; this.parts = []; this.size = 0; }
  send(value) {
    const data = Buffer.from(JSON.stringify(value));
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
