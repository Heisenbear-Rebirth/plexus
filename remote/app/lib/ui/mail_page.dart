import 'dart:async';

import 'package:flutter/material.dart';

import '../link/computer_link.dart';
import '../mail_model.dart';
import '../session_model.dart';
import 'arrange.dart';
import 'icons.dart';
import 'markdown_view.dart' show CopyButton;
import 'motion.dart';
import 'theme.dart';
import 'widgets.dart';

DateTime? _at(Json message) => DateTime.tryParse(message['at'] as String? ?? '')?.toLocal();
String _two(int n) => '$n'.padLeft(2, '0');
String _clock(DateTime? at) => at == null ? '' : '${at.hour}:${_two(at.minute)}';
String _day(DateTime? at) {
  if (at == null) return '更早';
  final now = DateTime.now(), days = DateTime(now.year, now.month, now.day).difference(DateTime(at.year, at.month, at.day)).inHours / 24;
  return switch (days.round()) { <= 0 => '今天', 1 => '昨天', _ => '${at.year == now.year ? '' : '${at.year} 年 '}${at.month} 月 ${at.day} 日' };
}

/// Green arrived, orange waits for the user, red went wrong, grey does neither.
Color _tone(PanelColors c, String status) => switch (status) { 'submitted' => c.success, 'held' || 'unknown' => c.attention, 'failed' || 'undelivered' => c.error, 'pending' => c.working, _ => c.dotRest };

/// What the sessions wrote to each other, newest first. With `session`, only
/// what it sent and received.
class MailPage extends StatefulWidget {
  const MailPage({super.key, required this.link, this.session, this.name});
  final ComputerLink link;
  final String? session, name;
  @override
  State<MailPage> createState() => _MailPageState();
}

class _MailPageState extends State<MailPage> {
  late final MailModel _model = MailModel(widget.link, session: widget.session);

  @override
  void dispose() {
    _model.dispose();
    super.dispose();
  }

  void _open(Json message) => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => LetterPage(model: _model, message: message)));

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    return Scaffold(
      appBar: AppBar(
        title: widget.name == null
            ? const Text('通信记录')
            : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [const Text('通信记录'), Text(widget.name!, maxLines: 1, overflow: TextOverflow.ellipsis, style: c.meta.copyWith(height: 1.3))]),
      ),
      body: ListenableBuilder(
        listenable: Listenable.merge([_model, widget.link]),
        builder: (context, _) => ListView(
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          padding: EdgeInsets.only(bottom: 32 + MediaQuery.paddingOf(context).bottom),
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(gutter, 6, gutter, 0),
              child: TextField(onChanged: _model.search, autocorrect: false, style: c.body.copyWith(fontSize: 16, height: 1.25), decoration: InputDecoration(hintText: '搜索通信内容', isDense: true, filled: true, fillColor: c.fillControl, prefixIcon: Icon(Icons.search_rounded, size: 20, color: c.quiet), prefixIconConstraints: const BoxConstraints(minWidth: 40), contentPadding: const EdgeInsets.symmetric(vertical: 11), enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide.none))),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(gutter, 12, gutter, 0),
              child: Container(padding: const EdgeInsets.all(4), decoration: BoxDecoration(color: c.fillControl, borderRadius: BorderRadius.circular(15)), child: Choice(options: const {false: '全部', true: '未送达'}, value: _model.unsent, onChanged: (only) => _model.show(onlyUnsent: only))),
            ),
            ..._content(c),
          ],
        ),
      ),
    );
  }

  List<Widget> _content(PanelColors c) {
    final messages = _model.messages;
    Widget say(String text) => Padding(padding: const EdgeInsets.fromLTRB(40, 56, 40, 8), child: Text(text, textAlign: TextAlign.center, style: c.body.copyWith(color: c.quiet, height: 1.6)));
    if (_model.error case final error? when messages == null) return [say(error)];
    if (messages == null) return [Padding(padding: const EdgeInsets.only(top: 72), child: Center(child: widget.link.state == LinkState.computerOffline ? say('电脑没有连上服务器。') : WorkingDots(color: c.quiet, size: 24)))];
    final days = <String, List<Json>>{};
    for (final message in messages) {
      (days[_day(_at(message))] ??= []).add(message);
    }
    return [
      LiveColumn(children: [
        if (messages.isEmpty) KeyedSubtree(key: const ValueKey('none'), child: say(_model.query.isNotEmpty ? '没有匹配的通信。' : _model.unsent ? '消息都已送达。' : '会话之间互发消息后，会显示在这里。')),
        for (final MapEntry(key: day, value: rows) in days.entries) SessionSection(key: ValueKey(day), title: day, rows: [for (final m in rows) _LetterRow(key: ValueKey(m['id']), message: m, session: widget.session, onTap: () => _open(m))]),
      ]),
      Presence(child: !_model.more ? null : Padding(padding: const EdgeInsets.fromLTRB(gutter, 20, gutter, 0), child: Group(margin: EdgeInsets.zero, children: [GroupRow(title: '显示更早的通信', color: c.plexus, onTap: _model.loadingMore ? null : _model.loadMore, trailing: _model.loadingMore ? WorkingDots(color: c.quiet, size: 18) : null)]))),
    ];
  }
}

class _LetterRow extends StatelessWidget {
  const _LetterRow({super.key, required this.message, required this.session, required this.onTap});
  final Json message;
  final String? session;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), from = message['from'] as Json, to = message['to'] as Json, status = message['status'] as String, name = c.body.copyWith(fontSize: 15.5, height: 1.35, fontWeight: FontWeight.w500, color: c.strong);
    Text text(Object? value, TextStyle style) => Text('$value', maxLines: 1, overflow: TextOverflow.ellipsis, style: style);
    final own = session == null ? null : from['address'] == 'claude:$session';
    return Semantics(
      label: '${from['name']} 发给 ${to['name']}，${_clock(_at(message))}，${message['label']}。${message['preview']}',
      excludeSemantics: true,
      child: Pressable(
        onTap: onTap,
        scale: 1,
        radius: 0,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Expanded(
                child: Row(children: own != null
                    ? [Text(own ? '发给 ' : '来自 ', style: name.copyWith(fontWeight: FontWeight.w400, color: c.quiet)), Flexible(child: text((own ? to : from)['name'], name))]
                    : [Flexible(child: text(from['name'], name)), Padding(padding: const EdgeInsets.symmetric(horizontal: 6), child: PanelGlyph(PanelIcon.caretRight, size: 12, color: c.quiet)), Flexible(child: text(to['name'], name))]),
              ),
              const SizedBox(width: 10),
              Text(_clock(_at(message)), style: c.meta),
            ]),
            const SizedBox(height: 3),
            Text((message['preview'] as String).replaceAll(RegExp(r'\s+'), ' '), maxLines: 2, overflow: TextOverflow.ellipsis, style: c.secondary.copyWith(height: 1.45)),
            Presence(child: status == 'submitted' ? null : Padding(padding: const EdgeInsets.only(top: 6), child: DeliveryMark(message: message))),
          ]),
        ),
      ),
    );
  }
}

/// How a message fared: a dot and a few words.
class DeliveryMark extends StatelessWidget {
  const DeliveryMark({super.key, required this.message});
  final Json message;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), tone = _tone(c, message['status'] as String);
    return Row(mainAxisSize: MainAxisSize.min, children: [
      AnimatedContainer(duration: const Duration(milliseconds: 240), width: 7, height: 7, decoration: BoxDecoration(color: tone, shape: BoxShape.circle)),
      const SizedBox(width: 7),
      SoftText(message['label'] as String, style: c.secondary.copyWith(height: 1.3, color: c.ink)),
    ]);
  }
}

/// One message in full, and what the user can decide about it.
class LetterPage extends StatefulWidget {
  const LetterPage({super.key, required this.model, required this.message});
  final MailModel model;
  final Json message;
  @override
  State<LetterPage> createState() => _LetterPageState();
}

class _LetterPageState extends State<LetterPage> {
  late Json _message = widget.message;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    widget.model.addListener(_changed);
    unawaited(_run(() => widget.model.read(_message['id'] as String)));
  }

  @override
  void dispose() {
    widget.model.removeListener(_changed);
    super.dispose();
  }

  /// The list says when something about it has changed.
  void _changed() {
    final row = widget.model.messages?.where((m) => m['id'] == _message['id']).firstOrNull;
    if (row != null && row['status'] != _message['status'] && !_busy) unawaited(_run(() => widget.model.read(_message['id'] as String)));
  }

  Future<void> _run(Future<Json> Function() ask) async {
    try {
      final message = await ask();
      if (!mounted) return;
      setState(() {
        _message = message;
        _error = null;
      });
    } on LinkException catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  Future<void> _decide(String action) async {
    if (action == 'discard' && !await confirm(context, title: '忽略这条消息？', detail: '不会再发给接收会话，也不能改回发送。消息仍留在通信记录里。', action: '忽略')) return;
    if (!mounted) return;
    setState(() => _busy = true);
    await _run(() => widget.model.decide(_message['id'] as String, action));
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), m = _message, text = m['text'] as String?, at = _at(m), choices = ((m['choices'] as List?) ?? const []).cast<Json>();
    GroupRow party(String title, Object? who) => GroupRow(title: ((who as Json)['name']) as String, detail: '$title · ${clientName(who['client'])}');
    return Scaffold(
      appBar: AppBar(title: const Text('通信'), actions: [if (text != null) CopyButton(text), const SizedBox(width: 8)]),
      body: ListView(padding: EdgeInsets.only(top: 6, bottom: 32 + MediaQuery.paddingOf(context).bottom), children: [
        Group(children: [party('发送方', m['from']), party('接收方', m['to'])]),
        Padding(
          padding: const EdgeInsets.fromLTRB(gutter + 14, 14, gutter + 14, 0),
          child: Row(children: [DeliveryMark(message: m), const Spacer(), Text(at == null ? '' : '${_day(at)} ${_clock(at)}', style: c.secondary)]),
        ),
        Unfold(
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            for (final (note, color) in [(m['error'], c.errorText), (m['detail'], c.quiet), (m['note'], c.quiet), (_error, c.errorText)])
              if (note != null && note != '') Padding(padding: const EdgeInsets.fromLTRB(gutter + 14, 8, gutter + 14, 0), child: Text('$note', style: c.secondary.copyWith(color: color))),
            if (choices.isNotEmpty) ...[
              const SizedBox(height: 16),
              Padding(padding: const EdgeInsets.symmetric(horizontal: gutter), child: PrimaryButton(choices.first['label'] as String, busy: _busy, onTap: () => _decide(choices.first['action'] as String))),
              for (final choice in choices.skip(1)) Center(child: TextButton(style: TextButton.styleFrom(minimumSize: const Size(120, 48), foregroundColor: c.ink), onPressed: _busy ? null : () => _decide(choice['action'] as String), child: Text(choice['label'] as String))),
            ],
          ]),
        ),
        const SizedBox(height: 16),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: gutter),
          child: Container(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
            decoration: BoxDecoration(color: cardColor(context), borderRadius: BorderRadius.circular(16)),
            child: Unfold(child: text == null ? Text(m['preview'] as String? ?? '', style: c.body.copyWith(color: c.quiet)) : SelectableText(text, style: c.body.copyWith(height: 1.6))),
          ),
        ),
      ]),
    );
  }
}
