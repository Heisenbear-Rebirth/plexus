import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:crypto/crypto.dart' as hashes;
import 'package:cryptography/cryptography.dart' show Mac, SecretBox, SecretBoxAuthenticationError, SecretKeyData, SimpleKeyPairData, SimplePublicKey, KeyPairType;
import 'package:cryptography/dart.dart';

/// Noise_IKpsk2_25519_AESGCM_SHA256, the phone's side. The computer's side is
/// src/remote/noise.mjs; both are checked against the same published vector.
const String noiseName = 'Noise_IKpsk2_25519_AESGCM_SHA256';
const int maxNoiseMessage = 65535;
const int _tag = 16;
const int _key = 32;

class NoiseException implements Exception {
  const NoiseException(this.message);
  final String message;
  @override
  String toString() => message;
}

Uint8List randomBytes(int length) {
  final random = Random.secure();
  return Uint8List.fromList(List.generate(length, (_) => random.nextInt(256)));
}

class KeyPair {
  KeyPair(List<int> private)
    : private = Uint8List.fromList(private),
      public = _multiply(private, _base);
  factory KeyPair.generate() => KeyPair(randomBytes(_key));

  final Uint8List private;
  final Uint8List public;

  static final List<int> _base = [9, ...List.filled(31, 0)];

  /// Throws for a public key that would give an all-zero shared secret.
  Uint8List exchange(List<int> remote) {
    final secret = _multiply(private, remote);
    if (secret.every((byte) => byte == 0)) throw const NoiseException('Invalid public key.');
    return secret;
  }

  static Uint8List _multiply(List<int> private, List<int> point) {
    if (private.length != _key || point.length != _key) throw const NoiseException('Invalid key.');
    final shared = const DartX25519().sharedSecretSync(
      keyPairData: SimpleKeyPairData(_clamp(private), publicKey: SimplePublicKey(_base, type: KeyPairType.x25519), type: KeyPairType.x25519),
      remotePublicKey: SimplePublicKey(point, type: KeyPairType.x25519),
    );
    return Uint8List.fromList((shared as SecretKeyData).bytes);
  }

  static List<int> _clamp(List<int> key) {
    final out = List<int>.of(key);
    out[0] &= 248;
    out[31] = (out[31] & 127) | 64;
    return out;
  }
}

Uint8List _sha256(List<int> a, List<int> b) => Uint8List.fromList(hashes.sha256.convert([...a, ...b]).bytes);
Uint8List _hmac(List<int> key, List<int> data) => Uint8List.fromList(hashes.Hmac(hashes.sha256, key).convert(data).bytes);

List<Uint8List> _derive(List<int> chainingKey, List<int> input, int count) {
  final temporary = _hmac(chainingKey, input), outputs = <Uint8List>[];
  var last = Uint8List(0);
  for (var index = 1; index <= count; index++) {
    last = _hmac(temporary, [...last, index]);
    outputs.add(last);
  }
  return outputs;
}

/// One direction of traffic. The counter is the nonce and is never sent, so a
/// repeated, dropped or reordered message fails to decrypt.
class CipherState {
  CipherState([this._secret]);
  final Uint8List? _secret;
  int _counter = 0;
  static final DartAesGcm _aes = DartAesGcm.with256bits();

  Uint8List _nonce() {
    final nonce = Uint8List(12);
    ByteData.sublistView(nonce).setUint64(4, _counter);
    return nonce;
  }

  Uint8List encrypt(List<int> plaintext, [List<int> associated = const []]) {
    final secret = _secret;
    if (secret == null) return Uint8List.fromList(plaintext);
    if (plaintext.length + _tag > maxNoiseMessage) throw const NoiseException('Message too long.');
    final box = _aes.encryptSync(plaintext, secretKeyData: SecretKeyData(secret), nonce: _nonce(), aad: associated);
    _counter++;
    return Uint8List(box.cipherText.length + _tag)
      ..setAll(0, box.cipherText)
      ..setAll(box.cipherText.length, box.mac.bytes);
  }

  Uint8List decrypt(Uint8List message, [List<int> associated = const []]) {
    final secret = _secret;
    if (secret == null) return message;
    if (message.length < _tag || message.length > maxNoiseMessage) throw const NoiseException('Invalid encrypted message.');
    final split = message.length - _tag;
    try {
      final plain = _aes.decryptSync(
        SecretBox(Uint8List.sublistView(message, 0, split), nonce: _nonce(), mac: Mac(Uint8List.sublistView(message, split))),
        secretKeyData: SecretKeyData(secret),
        aad: associated,
      );
      _counter++;
      return Uint8List.fromList(plain);
    } on SecretBoxAuthenticationError {
      throw const NoiseException('Message could not be verified.');
    }
  }
}

class Established {
  const Established({required this.payload, required this.send, required this.receive, required this.hash});
  final Uint8List payload;
  final CipherState send;
  final CipherState receive;
  final Uint8List hash;
}

class Initiator {
  Initiator({required this.local, required List<int> remote, List<int> prologue = const [], KeyPair? ephemeral})
    : remote = Uint8List.fromList(remote),
      _ephemeral = ephemeral ?? KeyPair.generate() {
    _hash = Uint8List.fromList(ascii.encode(noiseName)); // Exactly 32 bytes, so it is not hashed.
    _chainingKey = _hash;
    _mixHash(prologue);
    _mixHash(this.remote);
  }

  final KeyPair local;
  final Uint8List remote;
  final KeyPair _ephemeral;
  late Uint8List _hash;
  late Uint8List _chainingKey;
  CipherState _cipher = CipherState();

  void _mixHash(List<int> data) => _hash = _sha256(_hash, data);
  void _mixKey(List<int> input) {
    final keys = _derive(_chainingKey, input, 2);
    _chainingKey = keys[0];
    _cipher = CipherState(keys[1]);
  }

  void _mixEphemeral(List<int> key) {
    _mixHash(key);
    _mixKey(key);
  }

  Uint8List _seal(List<int> plaintext) {
    final body = _cipher.encrypt(plaintext, _hash);
    _mixHash(body);
    return body;
  }

  Uint8List start([List<int> payload = const []]) {
    _mixEphemeral(_ephemeral.public);
    _mixKey(_ephemeral.exchange(remote));
    final identity = _seal(local.public);
    _mixKey(local.exchange(remote));
    return Uint8List.fromList([..._ephemeral.public, ...identity, ..._seal(payload)]);
  }

  /// Throws unless the computer has its own key and the shared secret.
  Established finish(Uint8List message, List<int> psk) {
    if (message.length < _key + _tag) throw const NoiseException('Invalid handshake.');
    final remoteEphemeral = Uint8List.sublistView(message, 0, _key);
    _mixEphemeral(remoteEphemeral);
    _mixKey(_ephemeral.exchange(remoteEphemeral));
    _mixKey(local.exchange(remoteEphemeral));
    final keys = _derive(_chainingKey, psk, 3);
    _chainingKey = keys[0];
    _mixHash(keys[1]);
    _cipher = CipherState(keys[2]);
    final body = Uint8List.sublistView(message, _key), payload = _cipher.decrypt(body, _hash);
    _mixHash(body);
    final split = _derive(_chainingKey, const [], 2);
    return Established(payload: payload, send: CipherState(split[0]), receive: CipherState(split[1]), hash: _hash);
  }
}

/// JSON messages over an established session. A message longer than one frame
/// is split; the first byte of each frame says whether more follows.
class SecureChannel {
  SecureChannel(this._session, this._transmit);
  static const int _chunk = maxNoiseMessage - _tag - 1;
  static const int maxIncoming = 16 * 1024 * 1024;

  final Established _session;
  final void Function(Uint8List frame) _transmit;
  BytesBuilder _parts = BytesBuilder(copy: false);

  /// A part of a file travels as it is, next to a short message: byte 2, the
  /// length of the message in two bytes, the message, and the rest is the part.
  void send(Map<String, Object?> value, [Uint8List? part]) {
    final data = utf8.encode(jsonEncode(value));
    if (part != null) {
      if (data.length + part.length + 2 > _chunk) throw const NoiseException('Message too large.');
      return _transmit(_session.send.encrypt(Uint8List(3 + data.length + part.length)
        ..[0] = 2
        ..[1] = data.length >> 8
        ..[2] = data.length & 255
        ..setRange(3, 3 + data.length, data)
        ..setRange(3 + data.length, 3 + data.length + part.length, part)));
    }
    for (var offset = 0; offset == 0 || offset < data.length; offset += _chunk) {
      final end = min(offset + _chunk, data.length);
      final plain = Uint8List(1 + end - offset)
        ..[0] = end < data.length ? 1 : 0
        ..setRange(1, 1 + end - offset, data, offset);
      _transmit(_session.send.encrypt(plain));
    }
  }

  /// A complete message, or null while more frames are to come.
  Map<String, dynamic>? receive(Uint8List frame) {
    final plain = _session.receive.decrypt(frame);
    if (plain.length >= 3 && plain[0] == 2 && _parts.isEmpty) {
      final end = 3 + (plain[1] << 8) + plain[2];
      if (end > plain.length) throw const NoiseException('Invalid frame.');
      return {...jsonDecode(utf8.decode(Uint8List.sublistView(plain, 3, end))) as Map<String, dynamic>, 'data': Uint8List.sublistView(plain, end)};
    }
    if (plain.isEmpty || plain[0] > 1) throw const NoiseException('Invalid frame.');
    if (_parts.length + plain.length > maxIncoming) throw const NoiseException('Message too large.');
    _parts.add(Uint8List.sublistView(plain, 1));
    if (plain[0] == 1) return null;
    final data = _parts.takeBytes();
    _parts = BytesBuilder(copy: false);
    return jsonDecode(utf8.decode(data)) as Map<String, dynamic>;
  }
}
