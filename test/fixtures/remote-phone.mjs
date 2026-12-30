import { Initiator, keyPair } from '../../src/remote/noise.mjs';
import { SecureChannel } from '../../src/remote/secure-channel.mjs';

export const readCode = code => { const v = JSON.parse(Buffer.from(code.slice(8), 'base64url').toString('utf8')); return { relay: v.r, username: v.u, key: Buffer.from(v.k, 'base64url'), pair: v.p, secret: Buffer.from(v.s, 'base64url') }; };

// The phone's half of the protocol, as the app implements it. `send` transmits
// a frame; feed received frames to `frame`.
export class Phone {
  constructor({ send, key, secret, local = keyPair(), pair }) {
    this.sendFrame = send; this.secret = secret; this.local = local; this.inbox = []; this.waiting = []; this.next = 0;
    this.handshake = new Initiator({ local, remote: key });
    this.hello = { v: 1, ...(pair ? { pair } : {}) };
  }
  start() { this.sendFrame(this.handshake.start(Buffer.from(JSON.stringify(this.hello)))); }
  frame(data) {
    if (!this.secure) {
      const done = this.handshake.finish(data, this.secret);
      this.computer = JSON.parse(done.payload.toString('utf8')); this.secure = new SecureChannel(done, this.sendFrame); return this.settle();
    }
    const message = this.secure.receive(data); if (message !== undefined) { this.inbox.push(message); this.settle(); }
  }
  settle() { for (const check of [...this.waiting]) check(); }
  until(read, what = 'message', ms = 5000) {
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error('Timed out: ' + what)), ms);
      const check = () => { const value = read(this); if (value) { clearTimeout(timer); this.waiting = this.waiting.filter(w => w !== check); done(value); } };
      this.waiting.push(check); check();
    });
  }
  say(value) { this.secure.send(value); }
  async ask(op, input = {}) {
    const id = ++this.next; this.say({ id, op, ...input });
    const reply = await this.until(p => p.inbox.find(m => m.id === id), op);
    if (reply.error) throw Object.assign(new Error(reply.error), { reply }); return reply.result;
  }
}
