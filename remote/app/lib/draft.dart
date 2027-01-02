import 'dart:async';

import 'package:flutter/widgets.dart';

import 'link/computer_link.dart';
import 'session_model.dart';

/// What is known of a message box while the app runs, also when its page is closed.
class _Kept {
  /// As it is here, and as it was when this device and the computer last agreed.
  String text = '', agreed = '';
  int? revision;
}

/// Keeps a session's message box the same as in VS Code and on other devices
/// (src/message-box.mjs on the computer). What is being written here always
/// comes first; if somebody else wrote meanwhile, the computer keeps both.
class DraftSync {
  DraftSync(this.model, this.box) {
    box.text = _kept.text;
    model.onDraft = _told;
    box.addListener(_changed);
    if (model.draft case final Json draft) _told(draft);
  }

  static final Map<String, _Kept> _all = {};
  @visibleForTesting
  static void forget() => _all.clear();

  final SessionModel model;
  final TextEditingController box;
  late final _Kept _kept = _all.putIfAbsent(model.id, _Kept.new);
  Timer? _soon;
  Json? _late;
  bool _asking = false, _closed = false;

  /// The computer keeps message boxes; an older one does not.
  bool get _known => model.draft != null;
  bool get _composing => box.value.composing.isValid && !box.value.composing.isCollapsed;

  void _put(String text) {
    if (box.text == text) return;
    // The caret stays where it was if what is before it is the same.
    final at = box.selection.isValid ? box.selection.extentOffset : box.text.length, same = at < box.text.length && at <= text.length && text.startsWith(box.text.substring(0, at));
    box.value = TextEditingValue(text: text, selection: TextSelection.collapsed(offset: same ? at : text.length));
  }

  void _told(Json draft) {
    final text = draft['text'] as String;
    if (box.text == text || box.text == _kept.agreed && !_composing) {
      _late = null;
      _kept
        ..agreed = text
        ..revision = draft['revision'] as int;
      _put(text);
    } else if (box.text == _kept.agreed) {
      // An input method is at work, and may still leave everything as it was.
      _late = draft;
    } else {
      // Both have written. With the revision that this was based on, the computer keeps both.
      _send();
    }
  }

  void _changed() {
    _kept.text = box.text;
    if (_late case final Json draft when !_composing && box.text == _kept.agreed) return _told(draft);
    if (!_known || box.text == _kept.agreed) return;
    _soon ??= Timer(const Duration(milliseconds: 400), _send);
  }

  Future<void> _send() async {
    _soon?.cancel();
    _soon = null;
    if (_asking || box.text == _kept.agreed || model.link.state != LinkState.online) return;
    _asking = true;
    final sent = box.text;
    try {
      final answer = await model.link.ask('draft', {'session': model.id, 'text': sent, 'revision': ?_kept.revision}), text = answer['text'] as String;
      _kept
        ..agreed = text
        ..revision = answer['revision'] as int;
      if (_closed) {
        if (_kept.text == sent) _kept.text = text;
      } else if (text != sent) {
        // Something else was there too; what has been typed since stays in its place.
        _put(box.text == sent ? text : text.replaceFirst(sent, box.text));
      }
    } on LinkException {
      // It goes with the next change, or once the session is open again.
      return;
    } finally {
      _asking = false;
    }
    if (!_closed && box.text != _kept.agreed) _soon ??= Timer(const Duration(milliseconds: 400), _send);
  }

  /// A message that did not go out after its page was closed.
  void keep(String text) => _kept.text = text;

  void close() {
    if (_known) unawaited(_send());
    _closed = true;
    _soon?.cancel();
    box.removeListener(_changed);
    if (model.onDraft == _told) model.onDraft = null;
  }
}
