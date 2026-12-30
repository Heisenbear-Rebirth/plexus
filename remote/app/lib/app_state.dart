import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'link/computer_link.dart';
import 'link/noise.dart';
import 'link/pairing.dart';
import 'link/relay_client.dart';
import 'session_model.dart';

/// Where secrets are kept. On Android the values are encrypted with a key that
/// stays in the Keystore.
abstract class SecretStore {
  Future<String?> read(String key);
  Future<void> write(String key, String? value);
}

class DeviceSecretStore implements SecretStore {
  static const _storage = FlutterSecureStorage();
  @override
  Future<String?> read(String key) => _storage.read(key: key);
  @override
  Future<void> write(String key, String? value) => value == null ? _storage.delete(key: key) : _storage.write(key: key, value: value);
}

class AppState extends ChangeNotifier {
  AppState({required this.store, this.clientFactory = RelayClient.new, this.open = openRelaySocket, this.phoneName = '手机'});

  final SecretStore store;
  final RelayClient Function(Uri) clientFactory;
  final SocketOpener open;
  final String phoneName;

  bool loaded = false;
  Uri? relay;
  String? username, _token;
  late KeyPair _identity;
  List<Computer> computers = [];
  int _selected = 0;
  bool lock = true;
  ThemeMode theme = ThemeMode.system;
  PairingCode? pendingCode;
  ComputerLink? link;
  List<Json>? sessions;
  StreamSubscription<Json>? _events;
  Timer? _pause;

  bool get signedIn => _token != null;
  Computer? get computer => computers.isEmpty ? null : computers[_selected.clamp(0, computers.length - 1)];

  Future<void> load() async {
    Json saved = {};
    try {
      final text = await store.read('plexus');
      if (text != null) saved = jsonDecode(text) as Json;
    } catch (_) {
      // The Keystore key is gone, for example after a restore to a new phone.
      // Nothing stored can be read any more, so start again.
    }
    _identity = saved['identity'] is String ? KeyPair(base64Decode(saved['identity'] as String)) : KeyPair.generate();
    relay = Uri.tryParse(saved['relay'] as String? ?? '');
    if (relay?.host.isEmpty ?? true) relay = null;
    username = saved['username'] as String?;
    _token = relay == null ? null : saved['token'] as String?;
    computers = [for (final c in (saved['computers'] as List?) ?? const []) Computer.fromJson((c as Map).cast())];
    _selected = saved['selected'] as int? ?? 0;
    lock = saved['lock'] as bool? ?? true;
    theme = ThemeMode.values.asNameMap()[saved['theme']] ?? ThemeMode.system;
    loaded = true;
    if (saved['identity'] == null) await _save();
    _connect();
    notifyListeners();
  }

  Future<void> _save() => store.write('plexus', jsonEncode({
    'identity': base64Encode(_identity.private), 'relay': relay?.toString(), 'username': username, 'token': _token,
    'computers': [for (final c in computers) c.toJson()], 'selected': _selected, 'lock': lock, 'theme': theme.name,
  }));

  Future<void> login(Uri address, String name, String password) async {
    final result = await clientFactory(address).login(name, password);
    // Another account cannot reach the computers of the earlier one.
    if (username != null && (username != result.username || relay?.host != address.host)) computers = [];
    relay = address;
    username = result.username;
    _token = result.token;
    await _save();
    _connect();
    notifyListeners();
  }

  Future<void> logout() async {
    final token = _token, address = relay;
    _token = null;
    computers = [];
    pendingCode = null;
    await _save();
    _connect();
    notifyListeners();
    // The login also ends on the server; if that fails it expires by itself.
    if (token != null && address != null) await clientFactory(address).logout(token).catchError((_) {});
  }

  Future<void> addComputer(PairingCode code) async {
    if (code.relay.host != relay?.host || code.username != username) throw LinkException('这个配对码属于 ${code.relay.host} 上的“${code.username}”，请先用那个账号登录。');
    final added = await pair(code: code, token: _token!, identity: _identity, phoneName: phoneName, open: open);
    computers = [...computers.where((c) => c.id != added.id), added];
    _selected = computers.length - 1;
    pendingCode = null;
    await _save();
    _connect();
    notifyListeners();
  }

  Future<void> select(Computer computer) async {
    _selected = computers.indexOf(computer);
    await _save();
    _connect();
    notifyListeners();
  }

  Future<void> removeComputer(Computer computer) async {
    computers = computers.where((c) => c.id != computer.id).toList();
    _selected = 0;
    await _save();
    _connect();
    notifyListeners();
  }

  Future<void> setLock(bool value) async {
    lock = value;
    notifyListeners();
    await _save();
  }

  Future<void> setTheme(ThemeMode value) async {
    theme = value;
    notifyListeners();
    await _save();
  }

  void _connect() {
    unawaited(_events?.cancel());
    link?.removeListener(_linkChanged);
    link?.dispose();
    link = null;
    sessions = null;
    final target = computer, token = _token, address = relay;
    if (target == null || token == null || address == null) return;
    final next = link = ComputerLink(relay: address, token: token, computer: target, identity: _identity, open: open)..addListener(_linkChanged);
    _events = next.events.listen((event) {
      if (event['ev'] != 'sessions') return;
      sessions = (event['sessions'] as List).cast();
      notifyListeners();
    });
    next.start();
  }

  void _linkChanged() {
    final current = link;
    if (current == null) return;
    if (current.state == LinkState.online) {
      unawaited(refresh());
      final name = current.computerName, target = computer;
      if (name != null && target != null && name != target.name) {
        computers = [for (final c in computers) c.id == target.id ? c.renamed(name) : c];
        unawaited(_save());
      }
    }
    if (current.state == LinkState.signedOut && _token != null) {
      _token = null;
      unawaited(_save());
    }
    notifyListeners();
  }

  Future<void> refresh() async {
    final current = link;
    if (current == null) return;
    current.retryNow();
    if (current.state != LinkState.online) return;
    try {
      final result = await current.ask('sessions');
      if (link != current) return;
      sessions = (result['sessions'] as List).cast();
      notifyListeners();
    } on LinkException {
      // The link reconnects and asks again.
    }
  }

  /// A short look at another app keeps the connection; a longer one ends it.
  void background() => _pause ??= Timer(const Duration(seconds: 45), () => link?.pause());
  void foreground() {
    _pause?.cancel();
    _pause = null;
    link
      ?..start()
      ..retryNow();
  }

  @override
  void dispose() {
    _pause?.cancel();
    unawaited(_events?.cancel());
    link?.dispose();
    super.dispose();
  }
}
