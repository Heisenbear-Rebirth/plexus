import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync } from 'node:crypto';

// Noise_IKpsk2_25519_AESGCM_SHA256 (noiseprotocol.org, revision 34).
// The phone starts: it already knows the computer's public key from the QR
// code. Both sides prove their long-term key and a secret shared by the pair;
// every connection has fresh keys, so a key stolen later opens no old traffic.
// AES-GCM because Electron's Node has no ChaCha20-Poly1305.
export const NOISE_NAME = 'Noise_IKpsk2_25519_AESGCM_SHA256';
export const MAX_NOISE_MESSAGE = 65535;
const TAG = 16, KEY = 32;
const PRIVATE_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex'), PUBLIC_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

const privateKey = raw => createPrivateKey({ key: Buffer.concat([PRIVATE_PREFIX, raw]), format: 'der', type: 'pkcs8' });
const publicKey = raw => createPublicKey({ key: Buffer.concat([PUBLIC_PREFIX, raw]), format: 'der', type: 'spki' });
const sha256 = (...parts) => { const hash = createHash('sha256'); for (const part of parts) hash.update(part); return hash.digest(); };
const hmac = (key, ...parts) => { const mac = createHmac('sha256', key); for (const part of parts) mac.update(part); return mac.digest(); };

export function keyPair(rawPrivate) {
  const secret = rawPrivate ? Buffer.from(rawPrivate) : generateKeyPairSync('x25519').privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-KEY);
  if (secret.length !== KEY) throw new Error('Invalid private key.');
  return { private: secret, public: createPublicKey(privateKey(secret)).export({ format: 'der', type: 'spki' }).subarray(-KEY) };
}
// Throws for a public key that would give an all-zero shared secret.
function exchange(pair, remote) {
  const secret = diffieHellman({ privateKey: privateKey(pair.private), publicKey: publicKey(remote) });
  if (secret.every(byte => byte === 0)) throw new Error('Invalid public key.');
  return secret;
}
function derive(chainingKey, input, count) {
  const temporary = hmac(chainingKey, input), outputs = [];
  let last = Buffer.alloc(0);
  for (let index = 1; index <= count; index++) { last = hmac(temporary, last, Buffer.from([index])); outputs.push(last); }
  return outputs;
}

// One direction of traffic. The counter is the nonce and is never sent, so a
// repeated, dropped or reordered message fails to decrypt.
export class CipherState {
  constructor(key = null) { this.key = key; this.counter = 0n; }
  nonce() {
    if (this.counter >= 2n ** 64n - 1n) throw new Error('Too many messages under one key.');
    const nonce = Buffer.alloc(12); nonce.writeBigUInt64BE(this.counter, 4); return nonce;
  }
  encrypt(plaintext, associated = Buffer.alloc(0)) {
    if (!this.key) return Buffer.from(plaintext);
    if (plaintext.length + TAG > MAX_NOISE_MESSAGE) throw new Error('Message too long.');
    const cipher = createCipheriv('aes-256-gcm', this.key, this.nonce(), { authTagLength: TAG });
    cipher.setAAD(associated);
    const body = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    this.counter++; return body;
  }
  decrypt(message, associated = Buffer.alloc(0)) {
    if (!this.key) return Buffer.from(message);
    if (message.length < TAG || message.length > MAX_NOISE_MESSAGE) throw new Error('Invalid encrypted message.');
    const decipher = createDecipheriv('aes-256-gcm', this.key, this.nonce(), { authTagLength: TAG });
    decipher.setAAD(associated); decipher.setAuthTag(message.subarray(message.length - TAG));
    const body = Buffer.concat([decipher.update(message.subarray(0, message.length - TAG)), decipher.final()]);
    this.counter++; return body;
  }
}

class Handshake {
  constructor({ prologue = Buffer.alloc(0), local, ephemeral = keyPair() }) {
    this.local = local; this.ephemeral = ephemeral; this.cipher = new CipherState();
    this.hash = Buffer.from(NOISE_NAME); // Exactly 32 bytes, so it is not hashed.
    this.chainingKey = this.hash;
    this.mixHash(prologue);
  }
  mixHash(data) { this.hash = sha256(this.hash, data); }
  mixKey(input) { const [chainingKey, key] = derive(this.chainingKey, input, 2); this.chainingKey = chainingKey; this.cipher = new CipherState(key); }
  mixKeyAndHash(input) {
    const [chainingKey, hash, key] = derive(this.chainingKey, input, 3);
    this.chainingKey = chainingKey; this.mixHash(hash); this.cipher = new CipherState(key);
  }
  seal(plaintext) { const body = this.cipher.encrypt(plaintext, this.hash); this.mixHash(body); return body; }
  open(body) { const plaintext = this.cipher.decrypt(body, this.hash); this.mixHash(body); return plaintext; }
  // With a pre-shared key, public ephemeral keys are also mixed into the key.
  mixEphemeral(key) { this.mixHash(key); this.mixKey(key); }
  split(initiator) {
    const [first, second] = derive(this.chainingKey, Buffer.alloc(0), 2).map(key => new CipherState(key));
    return { send: initiator ? first : second, receive: initiator ? second : first, hash: this.hash };
  }
}

// The phone's side. The computer never uses it; tests and tools do.
export class Initiator extends Handshake {
  constructor(options) { super(options); this.remote = Buffer.from(options.remote); this.mixHash(this.remote); }
  start(payload = Buffer.alloc(0)) {
    this.mixEphemeral(this.ephemeral.public);
    this.mixKey(exchange(this.ephemeral, this.remote));
    const identity = this.seal(this.local.public);
    this.mixKey(exchange(this.local, this.remote));
    return Buffer.concat([this.ephemeral.public, identity, this.seal(payload)]);
  }
  finish(message, psk) {
    const remoteEphemeral = message.subarray(0, KEY);
    this.mixEphemeral(remoteEphemeral);
    this.mixKey(exchange(this.ephemeral, remoteEphemeral));
    this.mixKey(exchange(this.local, remoteEphemeral));
    this.mixKeyAndHash(psk);
    const payload = this.open(message.subarray(KEY));
    return { payload, ...this.split(true) };
  }
}

// The computer's side. `read` yields who claims to be calling; the caller looks
// up that device's secret and passes it to `answer`. The peer has proved the
// secret only once its first message after the handshake decrypts.
export class Responder extends Handshake {
  constructor(options) { super(options); this.mixHash(this.local.public); }
  read(message) {
    if (message.length < KEY + KEY + TAG + TAG) throw new Error('Invalid handshake.');
    this.remoteEphemeral = Buffer.from(message.subarray(0, KEY));
    this.mixEphemeral(this.remoteEphemeral);
    this.mixKey(exchange(this.local, this.remoteEphemeral));
    this.remote = this.open(message.subarray(KEY, KEY + KEY + TAG));
    this.mixKey(exchange(this.local, this.remote));
    return { remote: this.remote, payload: this.open(message.subarray(KEY + KEY + TAG)) };
  }
  answer(psk, payload = Buffer.alloc(0)) {
    this.mixEphemeral(this.ephemeral.public);
    this.mixKey(exchange(this.ephemeral, this.remoteEphemeral));
    this.mixKey(exchange(this.ephemeral, this.remote));
    this.mixKeyAndHash(psk);
    const message = Buffer.concat([this.ephemeral.public, this.seal(payload)]);
    return { message, ...this.split(false) };
  }
}
