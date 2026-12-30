import 'dart:async';

import 'package:flutter/foundation.dart';

import 'link/computer_link.dart';
import 'session_model.dart';

/// The messages between sessions: of all of them, or of one. The computer says
/// when there is something new, and this asks for the part that is on screen.
class MailModel extends ChangeNotifier {
  MailModel(this.link, {this.session}) {
    _events = link.events.listen((event) {
      if (event['ev'] == 'mail') unawaited(load());
    });
    link.addListener(_linkChanged);
    _linkChanged();
  }

  static const int page = 40;
  final ComputerLink link;
  final String? session;
  late final StreamSubscription<Json> _events;

  List<Json>? messages;
  bool more = false, unsent = false, loadingMore = false;
  String query = '';
  String? error;
  int _limit = page, _request = 0;
  bool _asked = false, _disposed = false;
  Timer? _typing;

  void _linkChanged() {
    final here = link.state == LinkState.online && !link.resting;
    if (here && !_asked) unawaited(load());
    if (!here) _asked = false;
  }

  Future<void> load() async {
    if (link.state != LinkState.online) return;
    _asked = true;
    final mine = ++_request;
    try {
      final result = await link.ask('mail', {'session': ?session, if (query.isNotEmpty) 'q': query, 'unsent': unsent, 'limit': _limit});
      if (_disposed || mine != _request) return;
      messages = (result['messages'] as List).cast();
      more = result['more'] == true;
      error = null;
    } on LinkException catch (e) {
      if (_disposed || mine != _request) return;
      if (link.state == LinkState.online) error = e.message;
    }
    loadingMore = false;
    notifyListeners();
  }

  void show({required bool onlyUnsent}) {
    if (unsent == onlyUnsent) return;
    unsent = onlyUnsent;
    _limit = page;
    notifyListeners();
    unawaited(load());
  }

  void search(String text) {
    _typing?.cancel();
    _typing = Timer(const Duration(milliseconds: 250), () {
      if (query == text.trim()) return;
      query = text.trim();
      _limit = page;
      unawaited(load());
    });
  }

  void loadMore() {
    if (loadingMore || !more) return;
    loadingMore = true;
    _limit += page;
    notifyListeners();
    unawaited(load());
  }

  Future<Json> read(String id) => link.ask('mail-read', {'message': id});
  Future<Json> decide(String id, String action) => link.ask('mail-decide', {'message': id, 'action': action});

  @override
  void dispose() {
    _disposed = true;
    _typing?.cancel();
    link.removeListener(_linkChanged);
    unawaited(_events.cancel());
    if (link.state == LinkState.online && _asked) unawaited(link.ask('mail-close').then((_) {}, onError: (_) {}));
    super.dispose();
  }
}
