import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:plexus_remote/link/noise.dart';
import 'package:plexus_remote/link/pairing.dart';

Uint8List hex(String text) => Uint8List.fromList([for (var i = 0; i < text.length; i += 2) int.parse(text.substring(i, i + 2), radix: 16)]);
String unhex(List<int> bytes) => bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();

void main() {
  test('the handshake and traffic match the published Noise test vector byte for byte', () {
    final v = jsonDecode(File('test/fixtures/noise-ikpsk2-aesgcm.json').readAsStringSync()) as Map<String, dynamic>;
    final messages = (v['messages'] as List).cast<Map<String, dynamic>>();
    final phone = Initiator(prologue: hex(v['init_prologue'] as String), local: KeyPair(hex(v['init_static'] as String)), ephemeral: KeyPair(hex(v['init_ephemeral'] as String)), remote: hex(v['init_remote_static'] as String));
    expect(unhex(phone.start(hex(messages[0]['payload'] as String))), messages[0]['ciphertext']);
    final done = phone.finish(hex(messages[1]['ciphertext'] as String), hex((v['init_psks'] as List).first as String));
    expect(unhex(done.payload), messages[1]['payload']);
    expect(unhex(done.hash), v['handshake_hash']);
    for (final (index, m) in messages.skip(2).indexed) {
      if (index.isEven) {
        expect(unhex(done.send.encrypt(hex(m['payload'] as String))), m['ciphertext']);
      } else {
        expect(unhex(done.receive.decrypt(hex(m['ciphertext'] as String))), m['payload']);
      }
    }
  });

  test('changed and repeated messages are refused, and so is a degenerate key', () {
    final key = randomBytes(32), sealed = CipherState(key).encrypt(utf8.encode('stop')), receiver = CipherState(key);
    expect(() => receiver.decrypt(Uint8List.fromList(sealed)..[0] ^= 1), throwsA(isA<NoiseException>()));
    expect(utf8.decode(receiver.decrypt(sealed)), 'stop');
    expect(() => receiver.decrypt(sealed), throwsA(isA<NoiseException>()));
    expect(() => KeyPair.generate().exchange(Uint8List(32)), throwsA(isA<NoiseException>()));
  });

  test('long messages are split and rejoined', () {
    final key = randomBytes(32), frames = <Uint8List>[];
    Established session() => Established(payload: Uint8List(0), send: CipherState(key), receive: CipherState(key), hash: Uint8List(0));
    final sender = SecureChannel(session(), frames.add), receiver = SecureChannel(session(), (_) {}), text = '数据🙂' * 20000;
    sender.send({'text': text});
    expect(frames.length, greaterThan(2));
    final got = [for (final f in frames) receiver.receive(f)];
    expect(got.last!['text'], text);
    expect(got.take(got.length - 1), everyElement(isNull));
  });

  test('only a complete pairing code is accepted', () {
    String code(Map<String, Object> value) => 'plexus1:${base64Url.encode(utf8.encode(jsonEncode(value))).replaceAll('=', '')}';
    final key = base64Url.encode(List.filled(32, 7)).replaceAll('=', ''), good = {'r': 'https://relay.example.com', 'u': 'alice', 'k': key, 'p': 'abc', 's': key};
    expect(PairingCode.parse(code(good))!.relay.host, 'relay.example.com');
    for (final bad in ['', 'https://example.com', 'plexus1:%%%', code({...good, 'k': 'AAAA'}), code({...good, 'r': 'x'})]) {
      expect(PairingCode.parse(bad), isNull, reason: bad);
    }
    final computer = Computer(name: 'PC', key: hex('01' * 32), secret: hex('02' * 32));
    expect(Computer.fromJson(jsonDecode(jsonEncode(computer.toJson())) as Map<String, dynamic>).id, computer.id);
  });
}
