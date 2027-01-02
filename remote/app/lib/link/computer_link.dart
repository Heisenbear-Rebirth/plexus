import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/foundation.dart';

import 'noise.dart';
import 'pairing.dart';

enum LinkState { connecting, online, computerOffline, signedOut, rejected, closed }

class LinkException implements Exception {
  const LinkException(this.message);
  final String message;
  @override
  String toString() => message;
}

/// Opens the relay's connection to one computer. Replaced in tests.
typedef SocketOpener = Future<RelaySocket> Function(Uri relay, String token, String computer);

abstract class RelaySocket {
  Stream<Uint8List> get frames;
  int? get closeCode;
  void add(Uint8List frame);

  /// How often to test the connection from this side; null for never.
  set pingInterval(Duration? every);
  Future<void> close();
}

class _IoSocket implements RelaySocket {
  _IoSocket(this._socket);
  final WebSocket _socket;
  @override
  Stream<Uint8List> get frames => _socket.where((data) => data is List<int>).map((data) => data is Uint8List ? data : Uint8List.fromList(data as List<int>));
  @override
  int? get closeCode => _socket.closeCode;
  @override
  void add(Uint8List frame) => _socket.add(frame);
  @override
  set pingInterval(Duration? every) => _socket.pingInterval = every;
  @override
  Future<void> close() => _socket.close();
}

Future<RelaySocket> openRelaySocket(Uri relay, String token, String computer) async {
  final uri = relay.replace(scheme: relay.scheme == 'http' ? 'ws' : 'wss', path: '/api/client', queryParameters: {'id': computer});
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 12);
  return _IoSocket(await WebSocket.connect(uri.toString(), headers: {'Authorization': 'Bearer $token'}, customClient: client));
}

/// Pairs with the computer whose code was scanned. Returns it with the secret
/// that this phone alone shares with it.
Future<Computer> pair({required PairingCode code, required String token, required KeyPair identity, required String phoneName, SocketOpener open = openRelaySocket}) async {
  final computer = Computer(name: '', key: code.key, secret: code.secret);
  late final RelaySocket socket;
  try {
    socket = await open(code.relay, token, computer.id);
  } catch (_) {
    throw const LinkException('连不上这台电脑，请确认它的远程控制已打开。');
  }
  try {
    final handshake = Initiator(local: identity, remote: code.key), frames = StreamIterator(socket.frames);
    socket.add(handshake.start(utf8.encode(jsonEncode({'v': 1, 'pair': code.id}))));
    Future<Uint8List> next() async {
      if (!await frames.moveNext().timeout(const Duration(seconds: 15))) throw const LinkException('配对码已失效，请在电脑上重新生成。');
      return frames.current;
    }

    final session = handshake.finish(await next(), code.secret);
    final about = jsonDecode(utf8.decode(session.payload)) as Map<String, dynamic>;
    final channel = SecureChannel(session, socket.add)..send({'op': 'pair', 'name': phoneName});
    while (true) {
      final message = channel.receive(await next());
      if (message?['ev'] == 'paired') return Computer(name: about['name'] as String? ?? '电脑', key: code.key, secret: base64Decode(message!['secret'] as String));
    }
  } on LinkException {
    rethrow;
  } on TimeoutException {
    throw const LinkException('电脑没有回应，请重试。');
  } catch (_) {
    throw const LinkException('配对失败，请在电脑上重新生成配对码。');
  } finally {
    unawaited(socket.close());
  }
}

/// Keeps an encrypted connection to one computer and matches replies to
/// requests. Reconnects by itself while [active].
class ComputerLink extends ChangeNotifier {
  ComputerLink({required this.relay, required this.token, required this.computer, required this.identity, SocketOpener open = openRelaySocket, this.retryBase = const Duration(seconds: 1)}) : _open = open;

  final Uri relay;
  final String token;
  final Computer computer;
  final KeyPair identity;
  final SocketOpener _open;
  final Duration retryBase;

  LinkState state = LinkState.connecting;
  String? computerName;
  final StreamController<Map<String, dynamic>> _events = StreamController.broadcast();
  @visibleForTesting
  void deliver(Map<String, dynamic> event) => _events.add(event);

  /// Everything the computer sends on its own.
  Stream<Map<String, dynamic>> get events => _events.stream;

  final Map<int, Completer<Map<String, dynamic>>> _pending = {};
  RelaySocket? _socket;
  SecureChannel? _channel;
  Timer? _retry;
  int _next = 0, _attempt = 0, _generation = 0;
  bool _active = false;

  /// While the app is not on screen the connection only waits for alerts:
  /// nothing else is asked for, and the relay alone keeps it alive.
  bool get resting => _resting;
  bool _resting = false;
  set resting(bool value) {
    if (_resting == value || state == LinkState.closed) return;
    _resting = value;
    _socket?.pingInterval = _pings;
    notifyListeners();
  }

  Duration? get _pings => _resting ? null : const Duration(seconds: 25);

  void _set(LinkState next) {
    if (state == next || state == LinkState.closed) return;
    state = next;
    notifyListeners();
  }

  void start() {
    if (_active || state == LinkState.closed) return;
    _active = true;
    _attempt = 0;
    unawaited(_dial());
  }

  /// Ends the connection, for example while the app is in the background.
  void pause() {
    _active = false;
    _generation++;
    _retry?.cancel();
    _drop();
    _set(LinkState.connecting);
  }

  /// Makes sure that the connection still works, and replaces it if not.
  /// After `moved` to another network the old one certainly does not.
  Future<void> verify({bool moved = false}) async {
    if (!_active) return;
    if (state == LinkState.online && !moved) {
      try {
        await ask('about').timeout(const Duration(seconds: 12));
        return;
      } on LinkException {
        // It was lost while waiting; _dial tries again.
      } on TimeoutException {
        // Silent: start over below.
      }
      if (!_active) return;
    }
    if (state == LinkState.online) _set(LinkState.connecting);
    retryNow();
  }

  /// Tries again at once, for example when the user asks.
  void retryNow() {
    if (!_active || state == LinkState.online) return;
    _generation++;
    _retry?.cancel();
    _drop();
    _attempt = 0;
    unawaited(_dial());
  }

  void _drop() {
    final socket = _socket;
    _socket = null;
    _channel = null;
    if (socket != null) unawaited(socket.close().catchError((_) {}));
    final waiting = _pending.values.toList();
    _pending.clear();
    for (final reply in waiting) {
      reply.completeError(const LinkException('连接中断，请看会话里的实际结果。'));
    }
  }

  Future<void> _dial() async {
    final generation = ++_generation;
    if (state != LinkState.computerOffline) _set(LinkState.connecting);
    int? code;
    try {
      final socket = await _open(relay, token, computer.id);
      if (generation != _generation) return unawaited(socket.close());
      _socket = socket..pingInterval = _pings;
      final handshake = Initiator(local: identity, remote: computer.key);
      Timer? limit = Timer(const Duration(seconds: 15), () => unawaited(socket.close()));
      socket.add(handshake.start(utf8.encode('{"v":1}')));
      await for (final frame in socket.frames) {
        if (generation != _generation) return;
        final channel = _channel;
        if (channel == null) {
          final session = handshake.finish(frame, computer.secret);
          limit?.cancel();
          limit = null;
          computerName = (jsonDecode(utf8.decode(session.payload)) as Map<String, dynamic>)['name'] as String?;
          _channel = SecureChannel(session, socket.add);
          _attempt = 0;
          _set(LinkState.online);
          continue;
        }
        final message = channel.receive(frame);
        if (message == null) continue;
        final id = message['id'];
        if (id is! int) {
          deliver(message);
          continue;
        }
        final reply = _pending.remove(id);
        if (message['error'] case final String error) {
          reply?.completeError(LinkException(error));
        } else if (message['data'] case final Uint8List data) {
          reply?.complete({'data': data});
        } else {
          reply?.complete((message['result'] as Map?)?.cast<String, dynamic>() ?? {});
        }
      }
      limit?.cancel();
      code = socket.closeCode;
    } catch (error) {
      if (generation != _generation) return;
      code = await _reason(error);
    }
    if (generation != _generation) return;
    // The computer ends the handshake when it does not know this phone.
    final refused = code == 4004 && _channel == null;
    _drop();
    if (code == 4003 || code == 401) return _set(LinkState.signedOut);
    if (refused) return _set(LinkState.rejected);
    _set(code == 4001 || code == 404 ? LinkState.computerOffline : LinkState.connecting);
    // A computer that is switched off overnight must not empty the phone's battery.
    final wait = retryBase * min(_resting ? 300 : 30, pow(2, min(_attempt++, 9)).toInt());
    _retry = Timer(wait * (0.75 + Random().nextDouble() * 0.5), () => unawaited(_dial()));
  }

  /// The upgrade error hides the relay's answer, so ask it directly.
  Future<int?> _reason(Object error) async {
    if (error is! WebSocketException) return null;
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 8);
    try {
      final request = await client.getUrl(relay.replace(path: '/api/hosts'));
      request.headers.set('Authorization', 'Bearer $token');
      final response = await request.close().timeout(const Duration(seconds: 8));
      if (response.statusCode != 200) return response.statusCode;
      final body = jsonDecode(await utf8.decodeStream(response)) as Map<String, dynamic>;
      return (body['hosts'] as List).any((host) => (host as Map)['id'] == computer.id) ? null : 404;
    } catch (_) {
      return null;
    } finally {
      client.close(force: true);
    }
  }

  /// `data` in the input is a part of a file, which travels as it is.
  Future<Map<String, dynamic>> ask(String op, [Map<String, Object?> input = const {}]) {
    final channel = _channel;
    if (channel == null || state != LinkState.online) return Future.error(const LinkException('还没有连上电脑。'));
    final id = ++_next, reply = Completer<Map<String, dynamic>>();
    _pending[id] = reply;
    final data = input['data'];
    data is Uint8List ? channel.send({'id': id, 'op': op, ...input}..remove('data'), data) : channel.send({'id': id, 'op': op, ...input});
    return reply.future.timeout(const Duration(seconds: 40), onTimeout: () {
      _pending.remove(id);
      throw const LinkException('电脑没有回应，请看会话里的实际结果。');
    });
  }

  @override
  void dispose() {
    pause();
    state = LinkState.closed;
    unawaited(_events.close());
    super.dispose();
  }
}
