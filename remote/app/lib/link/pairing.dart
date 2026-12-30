import 'dart:convert';
import 'dart:typed_data';

import 'package:crypto/crypto.dart' as hashes;


String _encode(List<int> bytes) => base64Url.encode(bytes).replaceAll('=', '');
Uint8List _decode(String text) => base64Url.decode(base64Url.normalize(text));

/// What the QR code on the computer says. The secret in it works once.
class PairingCode {
  const PairingCode({required this.relay, required this.username, required this.key, required this.id, required this.secret});
  final Uri relay;
  final String username;
  final Uint8List key;
  final String id;
  final Uint8List secret;

  static PairingCode? parse(String text) {
    const prefix = 'plexus1:';
    final trimmed = text.trim();
    if (!trimmed.startsWith(prefix)) return null;
    try {
      final value = jsonDecode(utf8.decode(_decode(trimmed.substring(prefix.length)))) as Map<String, dynamic>;
      final key = _decode(value['k'] as String), secret = _decode(value['s'] as String), relay = Uri.parse(value['r'] as String);
      if (key.length != 32 || secret.length != 32 || relay.host.isEmpty) return null;
      return PairingCode(relay: relay, username: value['u'] as String, key: key, id: value['p'] as String, secret: secret);
    } catch (_) {
      return null;
    }
  }
}

/// A computer this phone is paired with.
class Computer {
  const Computer({required this.name, required this.key, required this.secret});
  final String name;
  final Uint8List key;
  final Uint8List secret;

  /// The relay's name for it: a digest of its public key.
  String get id => _encode(hashes.sha256.convert(key).bytes);

  Computer renamed(String name) => Computer(name: name, key: key, secret: secret);
  Map<String, Object?> toJson() => {'name': name, 'key': _encode(key), 'secret': _encode(secret)};
  static Computer fromJson(Map<String, dynamic> json) =>
      Computer(name: json['name'] as String, key: _decode(json['key'] as String), secret: _decode(json['secret'] as String));
}
