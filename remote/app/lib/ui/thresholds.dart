import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';

import '../link/computer_link.dart';
import '../session_model.dart';
import 'icons.dart';
import 'motion.dart';
import 'theme.dart';
import 'widgets.dart';

String percentText(num value) => '${value == value.roundToDouble() ? value.round() : value}%';

/// When a session is compacted: one line for the whole context, with the two
/// thresholds on it and the place where the session is now.
class ThresholdSettings extends StatefulWidget {
  const ThresholdSettings({super.key, required this.thresholds, required this.percent, required this.automatic, required this.online, required this.onSave});

  /// `soft`, `hard` and the `revision` they belong to.
  final Json thresholds;
  final double? percent;
  final bool automatic, online;
  final Future<Json> Function(Json next) onSave;
  @override
  State<ThresholdSettings> createState() => _ThresholdSettingsState();
}

class _ThresholdSettingsState extends State<ThresholdSettings> {
  bool _open = false, _saving = false, _saved = false;
  String? _error;
  // What the user set, until the computer has confirmed it.
  (num, num)? _draft;
  late int _revision = widget.thresholds['revision'] as int;

  (num, num) get _values => _draft ?? (widget.thresholds['soft'] as num, widget.thresholds['hard'] as num);

  @override
  void didUpdateWidget(ThresholdSettings old) {
    super.didUpdateWidget(old);
    final revision = widget.thresholds['revision'] as int;
    if (revision < _revision || _saving) return;
    _revision = revision;
    if (old.thresholds['revision'] != revision && _draft != null && !_held) _draft = null;
  }

  bool _held = false;
  void _change(num soft, num hard) => setState(() {
    _held = true;
    _saved = false;
    _error = null;
    _draft = (soft, hard);
  });

  Future<void> _save() async {
    _held = false;
    if (_saving) return;
    // What is moved meanwhile is saved right after.
    while (_draft != null && !_held) {
      final (soft, hard) = _draft!;
      setState(() => _saving = true);
      try {
        final result = (await widget.onSave({'soft': soft, 'hard': hard, 'revision': _revision}))['thresholds'] as Json;
        _revision = result['revision'] as int;
        if (_draft != (soft, hard)) continue;
        _saved = true;
        if (widget.thresholds['revision'] == _revision) _draft = null;
        break;
      } on LinkException catch (e) {
        _error = e.message;
        _draft = null;
        _revision = math.max(_revision, widget.thresholds['revision'] as int);
      } finally {
        _saving = false;
        if (mounted) setState(() {});
      }
    }
  }

  String _hint((num, num) values) {
    if (!widget.automatic) return '打开自动管理后，才会按阈值整理。';
    final now = widget.percent;
    if (now != null && now >= values.$2) return '现在已超过“优先整理”，会很快暂停工作并开始整理。';
    if (now != null && now >= values.$1) return '现在已超过“空闲时整理”，手上的工作结束后就会整理。';
    return _saved && !_held ? '已保存。' : '松手后自动保存。';
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), values = _values, soft = values.$1, hard = values.$2;
    Widget legend(String title, String detail, num value, Color color) => Padding(
      padding: const EdgeInsets.only(top: 14),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Padding(padding: const EdgeInsets.only(top: 6, right: 10), child: Container(width: 10, height: 10, decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(3)))),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(title, style: c.body.copyWith(height: 1.4, color: c.strong)), Text(detail, style: c.secondary.copyWith(height: 1.4))])),
        Text(percentText(value), style: c.body.copyWith(fontSize: pt(17), height: 1.3, fontWeight: FontWeight.w600, letterSpacing: -.2, color: c.strong, fontFeatures: const [FontFeature.tabularFigures()])),
      ]),
    );
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Semantics(
        expanded: _open,
        child: GroupRow(title: '整理阈值', detail: '空闲 ${percentText(soft)} · 优先 ${percentText(hard)}', onTap: () => setState(() => _open = !_open), trailing: AnimatedRotation(turns: _open ? .25 : 0, duration: const Duration(milliseconds: 180), curve: easeOut, child: PanelGlyph(PanelIcon.caretRight, size: 14, color: c.quiet))),
      ),
      Presence(
        child: !_open
            ? null
            : Padding(
                padding: const EdgeInsets.fromLTRB(16, 2, 16, 16),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  ThresholdTrack(soft: soft, hard: hard, percent: widget.percent, enabled: widget.online, onChanged: _change, onEnd: _save),
                  legend('空闲时整理', '达到后，等当前工作结束再整理', soft, ThresholdTrack.idle(c)),
                  legend('优先整理', '达到后，暂停工作并先保存进度', hard, c.plexus),
                  const SizedBox(height: 14),
                  Text(_error ?? _hint(values), style: c.secondary.copyWith(height: 1.4, color: _error == null ? null : c.errorText)),
                ]),
              ),
      ),
    ]);
  }
}

/// The line itself. Either knob is dragged from anywhere near it and keeps its
/// distance to the finger; neither passes the other.
class ThresholdTrack extends StatefulWidget {
  const ThresholdTrack({super.key, required this.soft, required this.hard, required this.percent, required this.enabled, required this.onChanged, required this.onEnd});
  final num soft, hard;
  final double? percent;
  final bool enabled;
  final void Function(num soft, num hard) onChanged;
  final VoidCallback onEnd;
  static Color idle(PanelColors c) => c.plexus.withValues(alpha: .42);
  @override
  State<ThresholdTrack> createState() => _ThresholdTrackState();
}

class _ThresholdTrackState extends State<ThresholdTrack> with SingleTickerProviderStateMixin {
  static const double _knob = 28;
  late final Ticker _ticker;
  Duration _last = Duration.zero;
  // How far each knob still is from its value, in pixels.
  final List<Spring> _way = [Spring(duration: .32), Spring(duration: .32)];
  int? _held;
  // Where the finger came down, where it began to pull, and where the held knob was then and is now.
  double _down = 0, _from = 0, _start = 0, _at = 0, _width = 1;

  List<num> get _values => [widget.soft, widget.hard];
  double _x(num value) => value / 100 * _width;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker(_step);
  }

  @override
  void didUpdateWidget(ThresholdTrack old) {
    super.didUpdateWidget(old);
    for (final (i, before) in [old.soft, old.hard].indexed) {
      if (i != _held && before != _values[i]) _way[i].offset += _x(before) - _x(_values[i]);
    }
    _go();
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  void _go() {
    if (MediaQuery.disableAnimationsOf(context)) {
      for (final way in _way) {
        way.stop();
      }
      return;
    }
    if (_ticker.isActive || _way.every((w) => w.still)) return;
    _last = Duration.zero;
    unawaited(_ticker.start().orCancel.then((_) {}, onError: (_) {}));
  }

  void _step(Duration elapsed) {
    final seconds = (elapsed - _last).inMicroseconds / 1e6;
    _last = elapsed;
    setState(() {
      for (final way in _way) {
        way.step(seconds);
      }
    });
    if (_way.every((w) => w.still)) _ticker.stop();
  }

  double _place(int i) => i == _held ? _at : _x(_values[i]) + _way[i].offset;

  void _grab(double x) {
    // The nearer one; between two that are close, the one in the finger's direction.
    final a = (_down - _place(0)).abs(), b = (_down - _place(1)).abs(), picked = (a - b).abs() < 16 ? (x < _down ? 0 : 1) : a < b ? 0 : 1;
    _from = x;
    _start = _at = _place(picked);
    _way[picked].stop();
    setState(() => _held = picked);
  }

  void _move(double x) {
    final i = _held;
    if (i == null) return;
    final least = i == 0 ? 1 : (widget.soft + 1).ceil(), most = i == 0 ? (widget.hard - 1).floor() : 99, low = _x(least), high = _x(most), wanted = _start + x - _from;
    // Past its limits it follows less and less.
    double give(double past) => past * 24 * .55 / (24 + .55 * past);
    setState(() => _at = wanted < low ? low - give(low - wanted) : wanted > high ? high + give(wanted - high) : wanted);
    if (least > most) return;
    final value = (wanted / _width * 100).round().clamp(least, most), before = _values[i];
    if (value == before) return;
    if (value ~/ 5 != before ~/ 5) HapticFeedback.selectionClick();
    widget.onChanged(i == 0 ? value : widget.soft, i == 0 ? widget.hard : value);
  }

  void _release() {
    final i = _held;
    if (i == null) return;
    _way[i]
      ..offset = _at - _x(_values[i])
      ..speed = 0;
    setState(() => _held = null);
    _go();
    widget.onEnd();
  }

  void _nudge(int i, int by) {
    final value = _values[i].round() + by;
    if (value < (i == 0 ? 1 : widget.soft + 1) || value > (i == 0 ? widget.hard - 1 : 99)) return;
    widget.onChanged(i == 0 ? value : widget.soft, i == 0 ? widget.hard : value);
    widget.onEnd();
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), now = widget.percent, still = MediaQuery.disableAnimationsOf(context);
    return Opacity(
      opacity: widget.enabled ? 1 : .5,
      child: LayoutBuilder(
        builder: (context, box) {
          _width = box.maxWidth;
          Widget knob(int i) => Positioned(
            left: _place(i) - _knob / 2,
            top: 10,
            child: Semantics(
              slider: true,
              enabled: widget.enabled,
              label: i == 0 ? '空闲时整理' : '优先整理',
              value: percentText(_values[i]),
              increasedValue: percentText(_values[i] + 1),
              decreasedValue: percentText(_values[i] - 1),
              onIncrease: widget.enabled ? () => _nudge(i, 1) : null,
              onDecrease: widget.enabled ? () => _nudge(i, -1) : null,
              child: AnimatedScale(
                scale: _held == i && !still ? 1.16 : 1,
                duration: Duration(milliseconds: _held == i ? 120 : 220),
                curve: easeOut,
                child: Container(width: _knob, height: _knob, decoration: const BoxDecoration(color: Colors.white, shape: BoxShape.circle, boxShadow: [BoxShadow(color: Color(0x33000000), blurRadius: 6, offset: Offset(0, 1.5)), BoxShadow(color: Color(0x14000000), spreadRadius: .5)])),
              ),
            ),
          );
          return GestureDetector(
            behavior: HitTestBehavior.opaque,
            onHorizontalDragDown: (d) => _down = d.localPosition.dx,
            onHorizontalDragStart: widget.enabled ? (d) => _grab(d.localPosition.dx) : null,
            onHorizontalDragUpdate: widget.enabled ? (d) => _move(d.localPosition.dx) : null,
            onHorizontalDragEnd: widget.enabled ? (_) => _release() : null,
            onHorizontalDragCancel: widget.enabled ? _release : null,
            child: SizedBox(
              height: now == null ? 48 : 68,
              child: Stack(clipBehavior: Clip.none, children: [
                Positioned(left: 0, right: 0, top: 21, height: 6, child: CustomPaint(painter: _ZonesPainter(_place(0), _place(1), c.fillHover, ThresholdTrack.idle(c), c.plexus))),
                if (now != null) ...[
                  // The mark is exact; only the words keep within the line.
                  Positioned(left: _x(now.clamp(0, 100)) - 1, top: 40, child: Container(width: 2, height: 7, decoration: BoxDecoration(color: c.quiet, borderRadius: BorderRadius.circular(1)))),
                  Positioned(left: 0, right: 0, top: 47, height: 21, child: CustomSingleChildLayout(delegate: _Under(now.clamp(0, 100) / 100), child: Text('现在 ${now.round()}%', style: c.meta.copyWith(height: 1.3)))),
                ],
                // The one that is held lies on top.
                if (_held == 0) ...[knob(1), knob(0)] else ...[knob(0), knob(1)],
              ]),
            ),
          );
        },
      ),
    );
  }
}

/// Centres its child under a place on the line, without leaving the line.
class _Under extends SingleChildLayoutDelegate {
  const _Under(this.part);
  final double part;
  @override
  BoxConstraints getConstraintsForChild(BoxConstraints constraints) => constraints.loosen();
  @override
  Offset getPositionForChild(Size size, Size child) => Offset((size.width * part - child.width / 2).clamp(0, math.max(0, size.width - child.width)), 0);
  @override
  bool shouldRelayout(_Under old) => old.part != part;
}

class _ZonesPainter extends CustomPainter {
  const _ZonesPainter(this.soft, this.hard, this.rest, this.idle, this.first);
  final double soft, hard;
  final Color rest, idle, first;
  @override
  void paint(Canvas canvas, Size size) {
    canvas.clipRRect(RRect.fromRectAndRadius(Offset.zero & size, const Radius.circular(3)));
    canvas.drawRect(Rect.fromLTRB(0, 0, soft, size.height), Paint()..color = rest);
    canvas.drawRect(Rect.fromLTRB(soft, 0, hard, size.height), Paint()..color = idle);
    canvas.drawRect(Rect.fromLTRB(hard, 0, size.width, size.height), Paint()..color = first);
  }

  @override
  bool shouldRepaint(_ZonesPainter old) => old.soft != soft || old.hard != hard || old.rest != rest || old.idle != idle || old.first != first;
}
