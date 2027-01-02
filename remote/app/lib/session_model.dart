import 'dart:async';

import 'package:flutter/foundation.dart';

import 'link/computer_link.dart';
import 'link/noise.dart';

typedef Json = Map<String, dynamic>;

String newRequestId() {
  final b = randomBytes(16);
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  final h = b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();
  return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}';
}

/// One session on the computer, kept up to date from the differences it sends.
class SessionModel extends ChangeNotifier {
  SessionModel(this.link, this.id) {
    _events = link.events.listen((event) {
      if (event['ev'] == 'view' && event['session'] == id) _patch(event);
      if (event['ev'] == 'draft' && event['session'] == id) _drafted(event['draft'] as Json);
    });
    link.addListener(_linkChanged);
    _linkChanged();
  }

  final ComputerLink link;
  final String id;
  late final StreamSubscription<Json> _events;

  final Map<String, Json> _items = {};
  /// Items that were there when the session was opened, and older pages.
  List<String> earlier = [];
  /// Items that came in while it is open.
  List<String> latest = [];
  final Map<String, DateTime> _arrived = {};
  final Set<String> _leaving = {};
  /// Prompts on their way, shown at once under the key they will come back with.
  final Map<String, Json> _sending = {};
  Json status = {};
  Json? _cursor;
  bool loading = true, loadingOlder = false;
  String? error;
  Duration _clock = Duration.zero;
  bool _opened = false, _disposed = false;

  /// What is in its message box on the computer; null while unknown, or if that keeps none.
  Json? draft;
  void Function(Json draft)? onDraft;
  void _drafted(Json next) {
    draft = next;
    onDraft?.call(next);
  }

  Json item(String key) => _items[key] ?? _sending[key]!;
  List<Json> get sending => _sending.values.toList();
  /// Came in just now, as opposed to being scrolled into view.
  bool isFresh(String key) => _arrived[key]?.isAfter(DateTime.now().subtract(const Duration(milliseconds: 700))) ?? false;
  /// No longer part of the session; it is folding away.
  bool isLeaving(String key) => _leaving.contains(key);
  bool get hasOlder => _cursor != null;
  bool get isEmpty => earlier.isEmpty && latest.isEmpty;
  /// The computer's clock, which its times refer to.
  DateTime get now => DateTime.now().add(_clock);
  bool get busy => status['busy'] == true;
  bool get canAct => status['canAct'] == true && link.state == LinkState.online && _opened;
  List<Json> list(String key) => ((status[key] as List?) ?? const []).cast<Json>();

  void _linkChanged() {
    if (link.state != LinkState.online) {
      _opened = false;
    } else if (link.resting && _opened) {
      // Nobody is looking: the computer need not follow the session for us.
      _opened = false;
      unawaited(link.ask('close', {'session': id}).then((_) {}, onError: (_) {}));
    } else if (!link.resting && !_opened) {
      _opened = true;
      unawaited(_open());
    }
    if (!_disposed) notifyListeners();
  }

  Future<void> _open() async {
    try {
      final result = await link.ask('open', {'session': id});
      if (_disposed) return;
      if (result['draft'] case final Map<dynamic, dynamic> next) _drafted(next.cast());
      final items = (result['items'] as List).cast<Json>(), keys = [for (final i in items) i['k'] as String], cursor = (result['cursor'] as Map?)?.cast<String, dynamic>();
      _clock = DateTime.fromMillisecondsSinceEpoch(result['now'] as int).difference(DateTime.now());
      loading = false;
      error = null;
      if (keys.isNotEmpty && earlier.contains(keys.first)) {
        // After an interruption: what is known stays, and what is new joins it.
        if (earlier.first == keys.first) _cursor = cursor;
        return _patch({'set': items, 'order': keys, 'status': result['status']});
      }
      _items
        ..clear()
        ..addEntries(items.map((i) => MapEntry(i['k'] as String, i)));
      earlier = keys;
      latest = [];
      _arrived.clear();
      _leaving.clear();
      status = (result['status'] as Map).cast<String, dynamic>();
      _cursor = cursor;
    } on LinkException catch (e) {
      if (_disposed) return;
      loading = false;
      error = e.message;
    }
    notifyListeners();
  }

  Future<void> reload() async {
    loading = true;
    error = null;
    notifyListeners();
    await _open();
  }

  void _patch(Json patch) {
    for (final item in ((patch['set'] as List?) ?? const []).cast<Json>()) {
      _items[item['k'] as String] = item;
    }
    for (final change in ((patch['append'] as List?) ?? const []).cast<List<dynamic>>()) {
      final item = _items[change[0]];
      if (item != null) _items[change[0] as String] = {...item, 'text': '${item['text']}${change[1]}'};
    }
    if (patch['order'] case final List<dynamic> order) {
      // One item that never came must not take the rest of the conversation with it.
      final keys = order.cast<String>().where((key) => _items.containsKey(key) || _sending.containsKey(key)).toList(), known = keys.toSet();
      // Older pages are not in the computer's list; they stay in front.
      final first = earlier.indexWhere(known.contains), pages = first < 0 ? earlier : earlier.sublist(0, first), before = earlier.toSet();
      final split = keys.lastIndexWhere(before.contains) + 1;
      final now = DateTime.now(), old = latest, had = {...before, ...old};
      earlier = [...pages, ...keys.take(split)];
      latest = keys.sublist(split);
      final fresh = latest.where((key) => !had.contains(key) && !_sending.containsKey(key)).toList();
      // After a long absence it is all simply there.
      for (final key in fresh.length > 12 ? const <String>[] : fresh) {
        _arrived[key] = now;
      }
      // One that is gone keeps its place until it has folded away.
      var after = 0;
      for (final key in old) {
        final at = latest.indexOf(key);
        if (at >= 0) {
          after = at + 1;
          _leaving.remove(key);
        } else if (_items.containsKey(key)) {
          latest.insert(after++, key);
          if (_leaving.add(key)) _later(500, () => _drop(key));
        }
      }
      final shown = {...earlier, ...latest};
      _items.removeWhere((key, _) => !shown.contains(key));
    }
    if (patch['status'] case final Map<dynamic, dynamic> next) status = next.cast<String, dynamic>();
    final queued = {for (final entry in list('queue')) entry['uuid']};
    _sending.removeWhere((key, _) => _items.containsKey(key) || queued.contains(key));
    notifyListeners();
  }

  final Set<Timer> _timers = {};
  void _later(int ms, VoidCallback run) {
    if (_disposed) return;
    late final Timer timer;
    _timers.add(timer = Timer(Duration(milliseconds: ms), () {
      _timers.remove(timer);
      run();
    }));
  }

  void _drop(String key) {
    if (_disposed || !_leaving.remove(key)) return;
    latest = latest.where((k) => k != key).toList();
    _items.remove(key);
    notifyListeners();
  }

  Future<void> loadOlder() async {
    final cursor = _cursor;
    if (cursor == null || loadingOlder || link.state != LinkState.online) return;
    loadingOlder = true;
    try {
      final result = await link.ask('older', {'session': id, 'cursor': cursor});
      if (_disposed || _cursor != cursor) return;
      final items = (result['items'] as List).cast<Json>().where((i) => !_items.containsKey(i['k'])).toList();
      for (final item in items) {
        _items[item['k'] as String] = item;
      }
      earlier = [for (final i in items) i['k'] as String, ...earlier];
      _cursor = (result['cursor'] as Map?)?.cast<String, dynamic>();
    } on LinkException {
      // Scrolling up again tries once more.
    } finally {
      loadingOlder = false;
      if (!_disposed) notifyListeners();
    }
  }

  Future<Json> act(String action, [Map<String, Object?> input = const {}]) => link.ask('act', {'session': id, 'action': action, 'request': newRequestId(), ...input});

  /// Sends a prompt. It is on screen from the first moment; Claude's own record
  /// takes its place, because the request's number becomes the prompt's.
  Future<void> send(String text) async {
    final key = newRequestId();
    _sending[key] = {'k': key, 't': 'user', 'text': text.trim(), 'uuid': key, 'sending': true, 'queued': busy};
    _arrived[key] = DateTime.now();
    notifyListeners();
    try {
      await act('send', {'text': text, 'request': key});
      // It may come back under another prompt it was merged with.
      _later(12000, () => _forget(key));
    } on LinkException {
      _forget(key);
      rethrow;
    }
  }

  void _forget(String key) {
    if (_sending.remove(key) != null && !_disposed) notifyListeners();
  }
  Future<Json> plexus(String op, [Map<String, Object?> input = const {}]) => link.ask(op, {'session': id, ...input});
  Future<Json> detail(String key) => link.ask('detail', {'session': id, 'key': key});
  Future<List<Json>> commands() async => ((await link.ask('commands', {'session': id}))['commands'] as List).cast<Json>();

  @override
  void dispose() {
    _disposed = true;
    for (final timer in _timers) {
      timer.cancel();
    }
    link.removeListener(_linkChanged);
    unawaited(_events.cancel());
    if (link.state == LinkState.online && _opened) unawaited(link.ask('close', {'session': id}).then((_) {}, onError: (_) {}));
    super.dispose();
  }
}
