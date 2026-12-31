import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../link/computer_link.dart';
import '../session_model.dart';
import 'icons.dart';
import 'markdown_view.dart';
import 'motion.dart';
import 'text_page.dart';
import 'theme.dart';
import 'widgets.dart';

/// One row of the transcript, drawn like the panel's new look.
class TranscriptItem extends StatelessWidget {
  const TranscriptItem({super.key, required this.item, required this.model, required this.railAbove, required this.railBelow, this.dayLabel});
  final Json item;
  final SessionModel model;
  final bool railAbove, railBelow;
  final String? dayLabel;

  static bool isStep(Json item) => item['t'] == 'tool' || item['t'] == 'thinking' || item['t'] == 'note' && item['kind'] == 'interrupted';

  @override
  Widget build(BuildContext context) {
    final row = switch (item['t']) {
      'user' => UserBubble(item: item),
      'text' => Padding(padding: const EdgeInsets.fromLTRB(gutter, 8, gutter, 8), child: MarkdownView(item['text'] as String, live: item['live'] == true)),
      'thinking' => _Step(above: railAbove, below: railBelow, color: PanelColors.of(context).dotRest, child: Opacity(opacity: .8, child: Text(item['text'] as String, style: PanelColors.of(context).body.copyWith(color: PanelColors.of(context).quiet)))),
      'tool' => ToolRow(item: item, model: model, above: railAbove, below: railBelow),
      'compact' => _Compacted(item: item),
      _ => _Note(item: item, above: railAbove, below: railBelow),
    };
    return dayLabel == null ? row : Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [DayLine(dayLabel!), row]);
  }
}

class DayLine extends StatelessWidget {
  const DayLine(this.label, {super.key});
  final String label;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), wave = Expanded(child: CustomPaint(size: const Size.fromHeight(7), painter: _WavePainter(c.quiet.withValues(alpha: .5))));
    return Padding(padding: const EdgeInsets.symmetric(horizontal: gutter, vertical: 14), child: Row(children: [wave, Padding(padding: const EdgeInsets.symmetric(horizontal: 10), child: Text(label, style: c.secondary)), wave]));
  }
}

class _WavePainter extends CustomPainter {
  const _WavePainter(this.color);
  final Color color;
  @override
  void paint(Canvas canvas, Size size) {
    final path = Path()..moveTo(0, 3.5);
    for (var x = 0.0; x < size.width; x += 7) {
      path.relativeQuadraticBezierTo(3.5, (x / 7).round().isEven ? -3.5 : 3.5, 7, 0);
    }
    canvas..clipRect(Offset.zero & size)..drawPath(path, Paint()..style = PaintingStyle.stroke..color = color);
  }

  @override
  bool shouldRepaint(_WavePainter old) => old.color != color;
}

class UserBubble extends StatefulWidget {
  const UserBubble({super.key, required this.item, this.queued = false, this.actions});
  final Json item;
  final bool queued;
  final Widget? actions;
  @override
  State<UserBubble> createState() => _UserBubbleState();
}

class _UserBubbleState extends State<UserBubble> {
  bool _open = false;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), item = widget.item, text = item['text'] as String? ?? '', command = item['command'] as String?;
    final style = c.body.copyWith(color: widget.queued ? c.ink : c.strong), at = DateTime.tryParse(item['at'] as String? ?? '')?.toLocal();
    final chips = [for (final chip in (item['chips'] as List?) ?? const []) chip as String, if ((item['images'] as int? ?? 0) > 0) item['images'] == 1 ? 'Image' : '${item['images']} images'];
    final bubble = LayoutBuilder(builder: (context, box) {
      final width = box.maxWidth - 24, painter = TextPainter(text: TextSpan(text: text, style: style), textDirection: TextDirection.ltr, maxLines: 3, textScaler: MediaQuery.textScalerOf(context))..layout(maxWidth: width);
      final long = painter.didExceedMaxLines;
      painter.dispose();
      return Column(crossAxisAlignment: CrossAxisAlignment.end, mainAxisSize: MainAxisSize.min, children: [
        CustomPaint(
          painter: widget.queued ? DashedBorder(c.controlBorder.withValues(alpha: .52), 12) : null,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 7),
            decoration: BoxDecoration(color: widget.queued ? null : c.bubble, borderRadius: BorderRadius.circular(12)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              if (chips.isNotEmpty) Padding(padding: const EdgeInsets.only(bottom: 4), child: Wrap(spacing: 4, runSpacing: 4, children: [for (final chip in chips) _Chip(chip)])),
              if (command != null) Text(text.isEmpty ? command : '$command $text', style: style.copyWith(fontFamily: monoFont, fontWeight: FontWeight.w600)) else if (text.isNotEmpty) SelectableText(text, maxLines: long && !_open ? 3 : null, style: style, scrollPhysics: const NeverScrollableScrollPhysics()),
              if (long)
                InkWell(
                  onTap: () {
                    const HoldPlace().dispatch(context);
                    setState(() => _open = !_open);
                  },
                  child: Padding(padding: const EdgeInsets.only(top: 4), child: Row(mainAxisSize: MainAxisSize.min, children: [Text(_open ? 'Show less' : 'Show more', style: c.meta), const SizedBox(width: 3), RotatedBox(quarterTurns: _open ? 2 : 0, child: PanelGlyph(PanelIcon.caretDown, size: 12, color: c.quiet, stroke: 1.67))])),
                ),
            ]),
          ),
        ),
        ?widget.actions,
        if (at != null && !widget.queued) Padding(padding: const EdgeInsets.only(top: 2, right: 4), child: Text('${at.hour}:${at.minute.toString().padLeft(2, '0')}', style: c.meta)),
      ]);
    });
    return Padding(padding: EdgeInsets.fromLTRB(gutter, widget.queued ? 2 : 10, gutter, widget.queued ? 2 : 10), child: Align(alignment: Alignment.centerRight, child: FractionallySizedBox(widthFactor: .87, alignment: Alignment.centerRight, child: Align(alignment: Alignment.centerRight, child: bubble))));
  }
}

class _Chip extends StatelessWidget {
  const _Chip(this.label);
  final String label;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    return Container(padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3), decoration: BoxDecoration(color: c.fillControl, borderRadius: BorderRadius.circular(6)), child: Text(label, style: c.meta, overflow: TextOverflow.ellipsis));
  }
}

class DashedBorder extends CustomPainter {
  const DashedBorder(this.color, this.radius);
  final Color color;
  final double radius;
  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()..style = PaintingStyle.stroke..color = color;
    for (final metric in (Path()..addRRect(RRect.fromRectAndRadius((Offset.zero & size).deflate(.5), Radius.circular(radius)))).computeMetrics()) {
      for (var at = 0.0; at < metric.length; at += 7) {
        canvas.drawPath(metric.extractPath(at, at + 4), paint);
      }
    }
  }

  @override
  bool shouldRepaint(DashedBorder old) => old.color != color;
}

/// A row on the timeline: the dot, the rail to its neighbours, and the content.
class _Step extends StatelessWidget {
  const _Step({required this.above, required this.below, required this.child, this.color, this.hollow, this.ring, this.dashed});
  final bool above, below;
  final Color? color, hollow, ring, dashed;
  final Widget child;
  @override
  Widget build(BuildContext context) => TweenAnimationBuilder(
    tween: _MarkTween(end: _Mark(color, hollow, ring, dashed)),
    duration: const Duration(milliseconds: 220),
    child: Padding(padding: const EdgeInsets.fromLTRB(gutter + 20, 5, gutter, 5), child: child),
    builder: (context, mark, child) => CustomPaint(painter: _RailPainter(above: above, below: below, rail: PanelColors.of(context).rail, mark: mark, center: 5 + MediaQuery.textScalerOf(context).scale(chatSize) * .75), child: child),
  );
}

/// The dot of a step. It changes from one state's look to the next's.
@immutable
class _Mark {
  const _Mark(this.fill, this.hollow, this.ring, this.dashed);
  final Color? fill, hollow, ring, dashed;
  @override
  bool operator ==(Object other) => other is _Mark && other.fill == fill && other.hollow == hollow && other.ring == ring && other.dashed == dashed;
  @override
  int get hashCode => Object.hash(fill, hollow, ring, dashed);
}

class _MarkTween extends Tween<_Mark> {
  _MarkTween({super.end});
  @override
  _Mark lerp(double t) {
    final a = begin!, b = end!;
    return t >= 1 ? b : _Mark(Color.lerp(a.fill, b.fill, t), Color.lerp(a.hollow, b.hollow, t), Color.lerp(a.ring, b.ring, t), Color.lerp(a.dashed, b.dashed, t));
  }
}

class _RailPainter extends CustomPainter {
  const _RailPainter({required this.above, required this.below, required this.rail, required this.center, required this.mark});
  final bool above, below;
  final Color rail;
  final _Mark mark;
  final double center;
  @override
  void paint(Canvas canvas, Size size) {
    const x = gutter + 6.5;
    final line = Paint()..color = rail..strokeWidth = 1;
    if (above) canvas.drawLine(const Offset(x, 0), Offset(x, center - 10.5), line);
    if (below) canvas.drawLine(Offset(x, center + 10.5), Offset(x, size.height), line);
    final at = Offset(x, center);
    final _Mark(:fill, :hollow, :ring, :dashed) = mark;
    final stroke = Paint()..style = PaintingStyle.stroke..strokeWidth = 1.5;
    if (ring != null) canvas.drawCircle(at, 6, Paint()..color = ring);
    if (fill != null) canvas.drawCircle(at, 3.5, Paint()..color = fill);
    if (hollow != null) canvas.drawCircle(at, 2.9, stroke..color = hollow);
    if (dashed != null) {
      for (var i = 0; i < 5; i++) {
        canvas.drawArc(Rect.fromCircle(center: at, radius: 3.4), i * 2 * math.pi / 5, math.pi / 5, false, stroke..color = dashed);
      }
    }
  }

  @override
  bool shouldRepaint(_RailPainter old) => old.above != above || old.below != below || old.mark != mark || old.center != center || old.rail != rail;
}

class ToolRow extends StatefulWidget {
  const ToolRow({super.key, required this.item, required this.model, required this.above, required this.below});
  final Json item;
  final SessionModel model;
  final bool above, below;
  @override
  State<ToolRow> createState() => _ToolRowState();
}

class _ToolRowState extends State<ToolRow> {
  bool _open = false;

  Json get item => widget.item;
  bool get _folds => item['fold'] == true;

  void _toggle() {
    const HoldPlace().dispatch(context);
    setState(() => _open = !_open);
  }

  Future<void> _full() async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      final detail = await widget.model.detail(item['k'] as String);
      if (mounted) await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => TextPage(title: '${item['name']} ${item['subject'] ?? ''}'.trim(), detail: detail)));
    } on LinkException catch (e) {
      notify(messenger, e.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), state = item['state'] as String, subject = item['subject'] as String? ?? '', extra = item['extra'] as String?;
    final (Color? fill, Color? hollow, Color? ring) = switch (state) {
      'running' => (c.brand, null, c.brand.withValues(alpha: .35)),
      'waiting' => (c.waiting, null, c.waiting.withValues(alpha: .35)),
      'done' => (c.success, null, null),
      'error' => (c.error, null, null),
      'blocked' => (c.warning, null, null),
      'stopped' => (null, c.quiet, null),
      'background' => (null, c.brand, null),
      'writing' || 'queued' => (null, null, null), // A dashed circle: not whole yet, or not its turn yet.
      _ => (c.dotRest, null, null),
    };
    final status = _status(c), body = _folds && !_open ? null : _body(c);
    final header = Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Expanded(
        child: Text.rich(
          TextSpan(children: [
            TextSpan(text: item['name'] as String, style: subject.isEmpty ? c.body.copyWith(fontWeight: FontWeight.w500) : c.body.copyWith(color: c.quiet)),
            if (subject.isNotEmpty) TextSpan(text: '  $subject', style: c.body.copyWith(fontSize: secondarySize, fontWeight: FontWeight.w500, fontFamily: item['mono'] == true || item['plain'] == true ? monoFont : null)),
            if (extra != null && extra.isNotEmpty) TextSpan(text: '  $extra', style: c.secondary),
          ]),
          maxLines: 3,
          overflow: TextOverflow.ellipsis,
        ),
      ),
      if (status != null) Padding(padding: const EdgeInsets.only(left: 8), child: status),
      if (_folds) Padding(padding: const EdgeInsets.only(left: 3, top: 5), child: AnimatedRotation(turns: _open ? .25 : 0, duration: const Duration(milliseconds: 120), child: PanelGlyph(PanelIcon.caretRight, size: 12, color: c.quiet, stroke: 1.67))),
    ]);
    return _Step(
      above: widget.above, below: widget.below, color: fill, hollow: hollow, ring: ring, dashed: state == 'writing' || state == 'queued' ? c.ink : null,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if (_folds) InkWell(onTap: _toggle, child: header) else header,
        if (item['note'] case final String note) Text(note, style: c.secondary),
        ?body,
      ]),
    );
  }

  Widget? _status(PanelColors c) {
    if (item['added'] != null) {
      final added = item['added'] as int, removed = item['removed'] as int;
      return Text.rich(TextSpan(style: c.secondary, children: [if (added > 0) TextSpan(text: '+$added', style: TextStyle(color: c.addedText)), if (added > 0 && removed > 0) const TextSpan(text: ' '), if (removed > 0) TextSpan(text: '−$removed', style: TextStyle(color: c.removedText))]));
    }
    final text = item['status'] as String?;
    if (text == null) return null;
    final (Color? fill, Color? ink) = switch (item['state']) {
      'error' => (c.failedPill, c.errorText),
      'stopped' => (c.neutralPill, c.ink),
      'blocked' => (c.warning.withValues(alpha: .2), c.warning),
      _ => (null, null),
    };
    final label = Text(text, style: c.secondary.copyWith(color: ink, fontWeight: fill == null ? null : FontWeight.w500));
    return fill == null ? label : Container(margin: const EdgeInsets.only(top: 1), padding: const EdgeInsets.symmetric(horizontal: 7), decoration: BoxDecoration(color: fill, borderRadius: BorderRadius.circular(20)), child: label);
  }

  Widget? _body(PanelColors c) {
    final parts = <Widget>[];
    Widget box(List<Widget> rows) => Container(
      margin: const EdgeInsets.symmetric(vertical: 7),
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(color: c.well, border: Border.all(color: c.wellBorder), borderRadius: BorderRadius.circular(8)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [for (final (i, row) in rows.indexed) Container(decoration: i == 0 ? null : BoxDecoration(border: Border(top: BorderSide(color: c.divider))), padding: const EdgeInsets.all(8), child: row)]),
    );
    if (item['diff'] case final List<dynamic> diff when diff.isNotEmpty) {
      parts.add(DiffView(rows: diff, hidden: item['diffMore'] as int? ?? 0, dull: item['dull'] == true, onMore: _full));
    }
    final input = item['in'] as List?, output = item['out'] as List?, sign = item['sign'] as String?, failed = item['state'] == 'error';
    if (input != null || output != null) {
      parts.add(box([
        if (input != null) Row(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(sign == null ? 'IN  ' : '$sign ', style: c.code.copyWith(color: c.quiet)), Expanded(child: Clipped(input, style: c.code.copyWith(color: c.strong), onMore: _full))]),
        if (output != null) Clipped(output, style: c.code.copyWith(color: failed ? c.errorText : c.ink), onMore: _full),
      ]));
    }
    for (final (key, label) in const [('prompt', 'Prompt'), ('request', 'Request')]) {
      if (item[key] case final List<dynamic> text) parts.add(Padding(padding: const EdgeInsets.only(top: 4), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [Text(label, style: c.meta), box([Clipped(text, style: c.code, onMore: _full)])])));
    }
    if (item['markdown'] case final String markdown when markdown.isNotEmpty) parts.add(box([MarkdownView(markdown)]));
    if (item['todos'] case final List<dynamic> todos) {
      parts.add(Padding(
        padding: const EdgeInsets.only(top: 6),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          for (final todo in todos.cast<Json>())
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Padding(padding: const EdgeInsets.only(top: 4, right: 8), child: CheckMark(checked: todo['state'] == 'completed', working: todo['state'] == 'in_progress')),
                Expanded(child: Text(todo['text'] as String, style: c.body.copyWith(color: todo['state'] == 'completed' ? c.quiet : c.ink, fontWeight: todo['state'] == 'in_progress' ? FontWeight.w500 : null, decoration: todo['state'] == 'completed' ? TextDecoration.lineThrough : null))),
              ]),
            ),
        ]),
      ));
    }
    if (item['questions'] case final List<dynamic> questions) {
      for (final q in questions.cast<Json>()) {
        parts.add(Padding(padding: const EdgeInsets.only(top: 4), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [Text(q['question'] as String, style: c.body.copyWith(color: c.quiet)), if (q['answer'] != null) Text(q['answer'] as String, style: c.body.copyWith(fontWeight: FontWeight.w500))])));
      }
    }
    return parts.isEmpty ? null : Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: parts);
  }
}

/// Text in pieces; a number between them stands for that many hidden lines.
class Clipped extends StatelessWidget {
  const Clipped(this.parts, {super.key, required this.style, this.onMore});
  final List<dynamic> parts;
  final TextStyle style;
  final VoidCallback? onMore;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      for (final part in parts)
        if (part is int)
          InkWell(onTap: onMore, child: Padding(padding: const EdgeInsets.symmetric(vertical: 5), child: Row(children: [Text(part == 1 ? '1 more line' : '$part more lines', style: c.meta), const SizedBox(width: 3), PanelGlyph(PanelIcon.caretRight, size: 12, color: c.quiet, stroke: 1.67)])))
        else
          SelectableText(part as String, style: style, scrollPhysics: const NeverScrollableScrollPhysics()),
    ]);
  }
}

class DiffView extends StatefulWidget {
  const DiffView({super.key, required this.rows, this.hidden = 0, this.dull = false, this.onMore, this.first = 6});
  final List<dynamic> rows;
  final int hidden, first;
  final bool dull;
  final VoidCallback? onMore;
  @override
  State<DiffView> createState() => _DiffViewState();
}

class _DiffViewState extends State<DiffView> {
  bool _all = false;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), folded = !_all && widget.rows.length > widget.first + 3, rows = folded ? widget.rows.take(widget.first).toList() : widget.rows;
    final more = folded ? widget.rows.length - widget.first + widget.hidden : widget.hidden;
    final digits = widget.rows.fold(2, (int most, row) => (row as List)[1] == null || '${row[1]}'.length < most ? most : '${row[1]}'.length), scale = MediaQuery.textScalerOf(context), numbers = scale.scale(codeSize) * .62 * digits + 6;
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 7),
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(border: Border.all(color: c.wellBorder), borderRadius: BorderRadius.circular(8), color: c.well),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        const SizedBox(height: 4),
        for (final row in rows.cast<List<dynamic>>()) _line(row, c, numbers),
        if (more > 0 || _all && widget.rows.length > widget.first + 3)
          InkWell(
            onTap: () {
              if (!folded && more > 0) return widget.onMore?.call();
              const HoldPlace().dispatch(context);
              setState(() => _all = folded);
            },
            child: Padding(padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6), child: Text(more == 0 ? 'Show less' : more == 1 ? '1 more line' : '$more more lines', style: c.meta)),
          )
        else
          const SizedBox(height: 4),
      ]),
    );
  }

  Widget _line(List<dynamic> row, PanelColors c, double numbers) {
    final kind = row[0] as String, text = row[2] as String;
    if (kind == '…') return Padding(padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3), child: Text(text, style: c.meta));
    final fill = widget.dull ? null : switch (kind) { '+' => c.addedFill, '-' => c.removedFill, _ => null }, sign = switch (kind) { '+' => c.addedText, '-' => c.removedText, _ => c.quiet };
    return Container(
      color: fill,
      padding: const EdgeInsets.only(left: 6, right: 6),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        SizedBox(width: numbers, child: Text('${row[1] ?? ''}', textAlign: TextAlign.right, softWrap: false, style: c.code.copyWith(color: c.quiet))),
        SizedBox(width: 20, child: Text(kind == '-' ? '−' : kind == '+' ? '+' : '', textAlign: TextAlign.center, style: c.code.copyWith(color: sign))),
        Expanded(child: Text(text.isEmpty ? ' ' : text.replaceAll('\t', '  '), style: c.code)),
      ]),
    );
  }
}

class _Note extends StatelessWidget {
  const _Note({required this.item, required this.above, required this.below});
  final Json item;
  final bool above, below;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), kind = item['kind'] as String, text = item['text'] as String;
    if (kind == 'interrupted') return _Step(above: above, below: below, hollow: c.quiet, child: Text(text, style: c.body.copyWith(fontSize: secondarySize)));
    if (kind == 'output' && !text.contains('\n') && text.length < 60) return DayLine(text);
    final (Widget sign, Color ink) = switch (kind) {
      'error' => (Container(width: 7, height: 7, decoration: BoxDecoration(shape: BoxShape.circle, color: c.error)), c.errorText),
      'warning' => (PanelGlyph(PanelIcon.warning, size: 13, color: c.warning), c.ink),
      _ => (PanelGlyph(PanelIcon.info, size: 13, color: c.quiet), c.quiet),
    };
    return Padding(
      padding: const EdgeInsets.fromLTRB(gutter, 5, gutter, 5),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        SizedBox(width: 20, height: 20, child: Align(alignment: const Alignment(-.4, 0), child: sign)),
        Expanded(child: SelectableText(text, style: c.secondary.copyWith(color: ink), scrollPhysics: const NeverScrollableScrollPhysics())),
      ]),
    );
  }
}

class _Compacted extends StatefulWidget {
  const _Compacted({required this.item});
  final Json item;
  @override
  State<_Compacted> createState() => _CompactedState();
}

class _CompactedState extends State<_Compacted> {
  bool _open = false;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), summary = widget.item['summary'] as String? ?? '';
    return Padding(
      padding: const EdgeInsets.fromLTRB(gutter, 10, gutter, 10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        InkWell(onTap: () { const HoldPlace().dispatch(context); setState(() => _open = !_open); }, child: Row(children: [PanelGlyph(PanelIcon.info, size: 13, color: c.quiet), const SizedBox(width: 7), Flexible(child: Text(widget.item['text'] as String, style: c.secondary)), const SizedBox(width: 3), AnimatedRotation(turns: _open ? .25 : 0, duration: const Duration(milliseconds: 120), child: PanelGlyph(PanelIcon.caretRight, size: 12, color: c.quiet, stroke: 1.67))])),
        if (_open) Padding(padding: const EdgeInsets.only(left: 20, top: 6), child: MarkdownView(summary.isEmpty ? 'Conversation was compacted to free up context.' : summary, quiet: true)),
      ]),
    );
  }
}
