import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../link/computer_link.dart';
import '../session_model.dart';
import 'icons.dart';
import 'markdown_view.dart';
import 'theme.dart';
import 'transcript.dart';
import 'widgets.dart';

/// An open request of Claude, with the panel's choices. All of what is being
/// approved can be read here; nothing is shortened.
class PermissionCard extends StatefulWidget {
  const PermissionCard({super.key, required this.card, required this.model, this.waiting = 0, this.room = double.infinity});
  final Json card;
  final SessionModel model;
  final int waiting;

  /// The height there is, which a keyboard makes much smaller.
  final double room;
  @override
  State<PermissionCard> createState() => _PermissionCardState();
}

class _PermissionCardState extends State<PermissionCard> {
  final TextEditingController _reason = TextEditingController();
  final Map<String, Set<String>> _picked = {};
  final Map<String, TextEditingController> _typed = {};
  late String? _place = (widget.card['always'] as Map?)?['destination'] as String?;
  bool _busy = false;
  String? _error;

  Json get card => widget.card;

  @override
  void dispose() {
    _reason.dispose();
    for (final field in _typed.values) {
      field.dispose();
    }
    super.dispose();
  }

  Future<void> _answer(Map<String, Object?> input) async {
    if (_busy) return;
    HapticFeedback.lightImpact();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.model.act('answer', {'permissionId': card['id'], ...input});
    } on LinkException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _refuse() {
    final reason = _reason.text.trim();
    if (reason.isNotEmpty) _answer({'behavior': 'deny', 'message': reason});
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), kind = card['kind'] as String, dark = Theme.of(context).brightness == Brightness.dark;
    return Container(
      margin: const EdgeInsets.fromLTRB(12, 4, 12, 12),
      constraints: BoxConstraints(maxHeight: math.max(200, math.min(MediaQuery.sizeOf(context).height * .66, widget.room - 64))),
      decoration: BoxDecoration(
        color: c.raised,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: c.brand.withValues(alpha: .7)),
        boxShadow: [BoxShadow(color: Color(dark ? 0x33000000 : 0x0F000000), blurRadius: 20, offset: const Offset(0, 6))],
      ),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 8),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (card['agent'] == true) Text('From an agent', style: c.meta),
            Row(children: [Expanded(child: Text(card['title'] as String, style: c.body.copyWith(fontSize: pt(16), height: 1.35, fontWeight: FontWeight.w600, color: c.strong))), if (widget.waiting > 0) Text('+${widget.waiting}', style: c.secondary)]),
          ]),
        ),
        Flexible(child: SingleChildScrollView(padding: const EdgeInsets.fromLTRB(16, 0, 16, 8), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: kind == 'questions' ? _questions(c) : _details(c)))),
        if (_error != null) Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 6), child: Text(_error!, style: c.secondary.copyWith(color: c.errorText))),
        AbsorbPointer(absorbing: _busy, child: AnimatedOpacity(opacity: _busy ? .5 : 1, duration: const Duration(milliseconds: 140), child: Padding(padding: const EdgeInsets.fromLTRB(8, 0, 8, 10), child: kind == 'questions' ? _submit(c) : _choices(c)))),
      ]),
    );
  }

  List<Widget> _details(PanelColors c) {
    final command = card['command'] as String?, description = card['description'] as String?, sign = card['sign'] as String?;
    return [
      if (command != null && command.isNotEmpty)
        Container(
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(color: c.well, border: Border.all(color: c.wellBorder), borderRadius: BorderRadius.circular(8)),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [if (sign != null) Text('$sign ', style: c.code.copyWith(color: c.quiet)), Expanded(child: SelectableText(command, style: c.code.copyWith(color: c.strong)))]),
        ),
      if (card['diff'] case final List<dynamic> diff) DiffView(rows: diff, first: 24),
      if (card['markdown'] case final String plan when plan.isNotEmpty) MarkdownView(plan),
      if (description != null && description.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Text(description, style: c.body.copyWith(color: c.quiet))),
      for (final key in const ['reason', 'blockedPath'])
        if (card[key] case final String text) Padding(padding: const EdgeInsets.only(top: 8), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [Padding(padding: const EdgeInsets.only(top: 3, right: 6), child: PanelGlyph(PanelIcon.warning, size: 14, color: c.warning)), Expanded(child: Text(text, style: c.secondary))])),
    ];
  }

  Widget _choices(PanelColors c) {
    final always = (card['always'] as Map?)?.cast<String, dynamic>(), choices = (card['choices'] as List?)?.cast<List<dynamic>>();
    final options = <Widget>[
      if (choices != null) for (final (i, choice) in choices.indexed) _option(c, choice[1] as String, main: i == 0, () => _answer({'behavior': 'allow', 'plan': choice[0]})) else _option(c, 'Yes', main: true, () => _answer({'behavior': 'allow'})),
      if (always != null) _always(c, always),
      _option(c, card['no'] as String, () => _answer({'behavior': 'deny'})),
    ];
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      for (final option in options) Padding(padding: const EdgeInsets.only(bottom: 4), child: option),
      const SizedBox(height: 4),
      TextField(
        controller: _reason,
        minLines: 1,
        maxLines: 4,
        textInputAction: TextInputAction.send,
        onSubmitted: (_) => _refuse(),
        onChanged: (_) => setState(() {}),
        style: c.body,
        decoration: InputDecoration(
          hintText: 'Tell Claude what to do instead',
          isDense: true,
          contentPadding: EdgeInsets.symmetric(horizontal: 12, vertical: onMac ? 9 : 12),
          suffixIconConstraints: onMac ? const BoxConstraints(minHeight: 32) : null,
          suffixIcon: _reason.text.trim().isEmpty ? null : Padding(padding: EdgeInsets.all(onMac ? 3 : 5), child: _SendDot(onTap: _refuse, label: 'Send')),
        ),
      ),
    ]);
  }

  Widget _option(PanelColors c, String text, VoidCallback onTap, {bool main = false, Widget? below}) => Pressable(
    onTap: onTap,
    scale: .985,
    highlight: !main,
    child: Container(
      constraints: BoxConstraints(minHeight: hit(46)),
      padding: EdgeInsets.symmetric(horizontal: onMac ? 11 : 14, vertical: onMac ? 5 : 10),
      decoration: BoxDecoration(color: main ? c.button : c.fill, borderRadius: BorderRadius.circular(onMac ? 8 : 10)),
      alignment: Alignment.centerLeft,
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [Text(text, style: c.body.copyWith(fontWeight: FontWeight.w500, color: main ? c.buttonText : c.ink)), ?below]),
    ),
  );

  Widget _always(PanelColors c, Json always) {
    final places = (always['places'] as List?)?.cast<List<dynamic>>(), rules = (always['rules'] as List?)?.cast<String>() ?? const [], suffix = always['suffix'] as String?;
    void allow() => _answer({'behavior': 'allow', 'always': true, if (_place != null) 'destination': _place});
    if (places == null) return _option(c, always['text'] as String, allow);
    final place = places.firstWhere((p) => p[0] == _place, orElse: () => places.first);
    return _option(
      c,
      [always['text'], ?suffix].join(' '),
      allow,
      below: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Padding(padding: const EdgeInsets.only(top: 3), child: Text(rules.join('\n'), style: c.code.copyWith(fontSize: metaSize, color: c.quiet))),
        // Where the rule is kept. Tapping goes through the choices, as in the panel.
        GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () {
            HapticFeedback.selectionClick();
            setState(() => _place = places[(places.indexOf(place) + 1) % places.length][0] as String);
          },
          child: Padding(padding: const EdgeInsets.only(top: 6, right: 12, bottom: 2), child: Text(place[1] as String, style: c.secondary.copyWith(color: c.link, decoration: TextDecoration.underline, decorationStyle: TextDecorationStyle.dotted, decorationColor: c.link))),
        ),
      ]),
    );
  }

  List<Widget> _questions(PanelColors c) => [
    for (final (index, q) in ((card['questions'] as List).cast<Json>()).indexed) ...[
      if (index > 0) Padding(padding: const EdgeInsets.symmetric(vertical: 12), child: Divider(height: 1, color: c.hairline)),
      if ((q['header'] as String).isNotEmpty) Text(q['header'] as String, style: c.meta.copyWith(fontWeight: FontWeight.w600)),
      Padding(padding: const EdgeInsets.only(top: 2, bottom: 6), child: Text(q['question'] as String, style: c.body.copyWith(fontWeight: FontWeight.w600, color: c.strong))),
      for (final option in [...(q['options'] as List).cast<Json>(), const {'label': 'Other', 'description': ''}]) _pick(c, q, option),
    ],
  ];

  Widget _pick(PanelColors c, Json q, Json option) {
    final question = q['question'] as String, label = option['label'] as String, multi = q['multi'] == true, chosen = _picked.putIfAbsent(question, () => {}), on = chosen.contains(label), description = option['description'] as String? ?? '';
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Pressable(
        scale: .99,
        onTap: () {
          HapticFeedback.selectionClick();
          setState(() {
            if (on && multi) {
              chosen.remove(label);
            } else {
              if (!multi) chosen.clear();
              chosen.add(label);
            }
          });
        },
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 9),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            AnimatedContainer(
              duration: const Duration(milliseconds: 140),
              margin: const EdgeInsets.only(top: 2, right: 10),
              width: 18,
              height: 18,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: on ? c.button : null, border: Border.all(color: on ? c.button : c.controlBorder), borderRadius: BorderRadius.circular(multi ? 5 : 9)),
              child: on ? PanelGlyph(PanelIcon.check, size: 12, color: c.buttonText, stroke: 2) : null,
            ),
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(label, style: c.body.copyWith(fontWeight: FontWeight.w500)), if (description.isNotEmpty) Text(description, style: c.secondary), if (option['preview'] case final String preview when on) Padding(padding: const EdgeInsets.only(top: 6), child: CodeBlock(preview))])),
          ]),
        ),
      ),
      if (label == 'Other' && on) Padding(padding: const EdgeInsets.only(left: 34, bottom: 6), child: TextField(controller: _typed.putIfAbsent(question, TextEditingController.new), autofocus: true, minLines: 1, maxLines: 4, onChanged: (_) => setState(() {}), style: c.body, decoration: const InputDecoration(hintText: 'Type your answer…', isDense: true))),
    ]);
  }

  String? _answerTo(String question) {
    final typed = _typed[question]?.text.trim() ?? '', labels = [for (final label in _picked[question] ?? const <String>{}) label == 'Other' ? typed : label].where((l) => l.isNotEmpty);
    return labels.isEmpty ? null : labels.join(', ');
  }

  Widget _submit(PanelColors c) {
    final questions = [for (final q in (card['questions'] as List).cast<Json>()) q['question'] as String], answers = {for (final q in questions) q: ?_answerTo(q)}, ready = answers.length == questions.length;
    return Row(children: [
      Expanded(child: TextButton(style: TextButton.styleFrom(foregroundColor: c.quiet, minimumSize: Size.fromHeight(hit(46))), onPressed: () => _answer({'behavior': 'deny'}), child: const Text('Cancel'))),
      const SizedBox(width: 8),
      Expanded(flex: 2, child: FilledButton(onPressed: ready ? () => _answer({'behavior': 'allow', 'answers': answers}) : null, child: Text(ready || questions.length == 1 ? questions.length == 1 ? 'Submit answer' : 'Submit answers' : '${answers.length} of ${questions.length} answered'))),
    ]);
  }
}

class _SendDot extends StatelessWidget {
  const _SendDot({required this.onTap, required this.label});
  final VoidCallback onTap;
  final String label;
  @override
  Widget build(BuildContext context) => Pressable(onTap: onTap, label: label, scale: .9, radius: 8, child: Container(width: onMac ? 26 : 32, height: onMac ? 26 : 32, alignment: Alignment.center, decoration: BoxDecoration(color: PanelColors.sendFill, borderRadius: BorderRadius.circular(8)), child: const PanelGlyph(PanelIcon.arrowUp, size: 16, color: PanelColors.sendIcon, stroke: 1.56)));
}
