import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Initiator, Responder, NOISE_NAME, keyPair } from '../src/remote/noise.mjs';

const hex = text => Buffer.from(text, 'hex');
function connect({ psk = randomBytes(32), answerPsk = psk, phone = keyPair(), computer = keyPair() } = {}) {
  const from = new Initiator({ local: phone, remote: computer.public }), to = new Responder({ local: computer });
  const seen = to.read(from.start(Buffer.from('hello')));
  const answer = to.answer(answerPsk);
  return { seen, phone, computer, to: answer, from: () => from.finish(answer.message, psk) };
}

test('the handshake and traffic match the published Noise test vector byte for byte', async () => {
  const v = JSON.parse(await readFile(new URL('./fixtures/noise-ikpsk2-aesgcm.json', import.meta.url), 'utf8'));
  assert.equal(v.protocol_name, NOISE_NAME);
  const from = new Initiator({ prologue: hex(v.init_prologue), local: keyPair(hex(v.init_static)), ephemeral: keyPair(hex(v.init_ephemeral)), remote: hex(v.init_remote_static) });
  const to = new Responder({ prologue: hex(v.resp_prologue), local: keyPair(hex(v.resp_static)), ephemeral: keyPair(hex(v.resp_ephemeral)) });
  const first = from.start(hex(v.messages[0].payload));
  assert.equal(first.toString('hex'), v.messages[0].ciphertext);
  assert.equal(to.read(first).payload.toString('hex'), v.messages[0].payload);
  const answer = to.answer(hex(v.resp_psks[0]), hex(v.messages[1].payload));
  assert.equal(answer.message.toString('hex'), v.messages[1].ciphertext);
  const done = from.finish(answer.message, hex(v.init_psks[0]));
  assert.equal(done.payload.toString('hex'), v.messages[1].payload);
  for (const side of [answer, done]) assert.equal(side.hash.toString('hex'), v.handshake_hash);
  v.messages.slice(2).forEach((m, index) => {
    const [sender, receiver] = index % 2 ? [answer, done] : [done, answer];
    const sealed = sender.send.encrypt(hex(m.payload));
    assert.equal(sealed.toString('hex'), m.ciphertext);
    assert.equal(receiver.receive.decrypt(sealed).toString('hex'), m.payload);
  });
});

test('the computer learns which phone is calling, and a phone without the shared secret gets nowhere', () => {
  const good = connect();
  assert.deepEqual(good.seen.remote, good.phone.public);
  assert.equal(good.seen.payload.toString(), 'hello');
  assert.equal(good.to.receive.decrypt(good.from().send.encrypt(Buffer.from('x'))).toString(), 'x');

  const wrong = connect({ answerPsk: randomBytes(32) });
  assert.throws(wrong.from, 'the phone notices that the computer does not know the secret');
  const blind = connect({ answerPsk: randomBytes(32) });
  assert.throws(() => blind.to.receive.decrypt(randomBytes(40)), 'nothing decrypts without it');
});

test('changed, repeated, dropped and reordered messages are refused', () => {
  const pair = connect(), phone = pair.from();
  const one = phone.send.encrypt(Buffer.from('1')), two = phone.send.encrypt(Buffer.from('2'));
  const changed = Buffer.from(one); changed[0] ^= 1;
  assert.throws(() => pair.to.receive.decrypt(changed));
  assert.throws(() => pair.to.receive.decrypt(two), 'the second message cannot arrive first');
  assert.equal(pair.to.receive.decrypt(one).toString(), '1');
  assert.throws(() => pair.to.receive.decrypt(one), 'a message works once');
  assert.equal(pair.to.receive.decrypt(two).toString(), '2');
});

test('a recorded handshake replayed later opens no usable connection', () => {
  const computer = keyPair(), phone = keyPair(), psk = randomBytes(32);
  const from = new Initiator({ local: phone, remote: computer.public }), first = from.start();
  const original = new Responder({ local: computer }); original.read(first);
  const recorded = from.finish(original.answer(psk).message, psk).send.encrypt(Buffer.from('interrupt'));
  const replayed = new Responder({ local: computer }); replayed.read(first);
  assert.throws(() => replayed.answer(psk).receive.decrypt(recorded));
});

test('malformed handshakes and degenerate keys are refused', () => {
  const computer = keyPair();
  assert.throws(() => new Responder({ local: computer }).read(Buffer.alloc(10)));
  assert.throws(() => new Responder({ local: computer }).read(randomBytes(96)));
  assert.throws(() => new Initiator({ local: keyPair(), remote: Buffer.alloc(32) }).start());
  assert.throws(() => connect().from().send.encrypt(Buffer.alloc(65530)), /too long/);
});
