import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/physics.dart';
import 'package:flutter/services.dart';

import '../link/computer_link.dart';
import '../session_model.dart' show Json;
import 'desk.dart';
import 'icons.dart';
import 'theme.dart';
import 'widgets.dart';

/// How much traffic remote control causes, as the computer counts it and shows
/// it too (public/traffic-pane.mjs, which this follows in every number and word).
class Traffic {
  Traffic(Json report)
    : period = report['period'] as String,
      from = DateTime.parse(report['from'] as String),
      to = DateTime.parse(report['to'] as String),
      today = DateTime.parse(report['today'] as String),
      first = report['first'] == null ? null : DateTime.parse(report['first'] as String),
      days = report['days'] as int,
      bars = [for (final bar in report['bars'] as List) [for (final n in bar as List) (n as num).toDouble()]],
      totals = [for (final (kind, _) in kinds) (report['totals'] as Map)[kind] as Map];

  static const List<(String, String)> kinds = [('windows', 'Windows'), ('mac', 'Mac'), ('android', 'Android')];
  final String period;
  final DateTime from, to, today;
  final DateTime? first;
  final int days;
  final List<List<double>> bars;
  final List<Map<dynamic, dynamic>> totals;

  static double sum(Iterable<double> values) => values.fold(0, (a, b) => a + b);
  double received(int kind) => (totals[kind]['received'] as num).toDouble();
  double sent(int kind) => (totals[kind]['sent'] as num).toDouble();
  List<double> get all => [for (var i = 0; i < kinds.length; i++) received(i) + sent(i)];
  double? get mean => period == 'day' || days == 0 ? null : sum(all) / days;
  bool get current => !today.isBefore(from) && !today.isAfter(to);
  bool get older => first != null && first!.isBefore(from);

  static const String _week = '一二三四五六日';
  static DateTime _later(DateTime day, int days) => DateTime(day.year, day.month, day.day + days);
  static String _short(DateTime d) => '${d.month}月${d.day}日';
  static String dayOf(DateTime d) => '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
  String get before => dayOf(_later(from, -1));
  String get after => dayOf(_later(to, 1));

  String get title => switch (period) {
    'day' => '${current ? '今天 · ' : _later(today, -1) == from ? '昨天 · ' : ''}${_short(from)} 周${_week[from.weekday - 1]}',
    'week' => '${current ? '本周 · ' : ''}${_short(from)} – ${_short(to)}',
    _ => '${from.year}年${from.month}月',
  };
  String barName(int i) {
    if (period == 'day') return '$i:00 – ${i + 1}:00';
    final d = _later(from, i);
    return '${_short(d)} 周${_week[d.weekday - 1]}';
  }

  String tick(int i) => switch (period) { 'day' => i % 6 == 0 ? '$i时' : '', 'week' => _week[_later(from, i).weekday - 1], _ => i % 7 == 0 ? '${i + 1}' : '' };
  String get since => first == null ? '还没有记录。' : '从${_short(first!)}开始记录。';

  /// Counted in thousands, as phones and Macs do in their own settings.
  static String bytes(double n) {
    if (n <= 0) return '0 KB';
    final (unit, size) = n >= 999.5e6 ? ('GB', 1e9) : n >= 999.5e3 ? ('MB', 1e6) : ('KB', 1e3);
    final value = math.max(n / size, .1), text = value.toStringAsFixed(unit == 'GB' ? (value < 100 ? 2 : 0) : value < 99.95 ? 1 : 0);
    return '${text.contains('.') ? text.replaceFirst(RegExp(r'\.?0+$'), '') : text} $unit';
  }

  /// The top of the chart: twice a round number, so that the line in the middle has one too.
  static double top(double peak) {
    final half = math.max(peak, 1000) / 2, ten = math.pow(10, (math.log(half) / math.ln10 + 1e-9).floor()).toDouble();
    return 2 * ten * const [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].firstWhere((step) => step * ten >= half * .9999);
  }
}

/// Each kind of device keeps its colour everywhere; the three stay apart for colour-blind eyes.
List<Color> _tones(BuildContext context) => Theme.of(context).brightness == Brightness.dark ? const [Color(0xFF338CED), Color(0xFFE76624), Color(0xFF00A888)] : const [Color(0xFF257DE0), Color(0xFFF47230), Color(0xFF00B894)];

class TrafficPage extends StatefulWidget {
  const TrafficPage({super.key, required this.link});
  final ComputerLink link;
  @override
  State<TrafficPage> createState() => _TrafficPageState();
}

class _TrafficPageState extends State<TrafficPage> with SingleTickerProviderStateMixin {
  late final AnimationController _grown;
  String _period = 'week';
  String? _at, _error;
  Traffic? _shown;
  int _asked = 0;
  int? _chosen;

  @override
  void initState() {
    super.initState();
    _grown = AnimationController.unbounded(vsync: this, value: 1);
    unawaited(_load());
  }

  @override
  void dispose() {
    _grown.dispose();
    super.dispose();
  }

  // The earlier picture stays until the new one is there.
  Future<void> _load() async {
    final mine = ++_asked;
    try {
      final next = Traffic(await widget.link.ask('traffic', {'period': _period, if (_at != null) 'at': _at}));
      if (!mounted || mine != _asked) return;
      setState(() {
        _shown = next;
        _at = next.current ? null : Traffic.dayOf(next.from);
        _error = _chosen = null;
      });
      if (MediaQuery.disableAnimationsOf(context)) return;
      unawaited(_grown.animateWith(SpringSimulation(SpringDescription.withDurationAndBounce(duration: const Duration(milliseconds: 420)), 0, 1, 0, snapToEnd: true)).orCancel.then((_) {}, onError: (_) {}));
    } on LinkException catch (e) {
      if (mounted && mine == _asked) setState(() => _error = e.message);
    }
  }

  void _go(String at) {
    _at = at;
    unawaited(_load());
  }

  void _choose(int? index) {
    final next = index == null || Traffic.sum(_shown!.bars[index]) == 0 ? null : index;
    if (next == _chosen) return;
    if (!onMac && next != null) HapticFeedback.selectionClick();
    setState(() => _chosen = next);
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), shown = _shown;
    return Scaffold(
      appBar: const PageBar(title: Text('流量')),
      body: PageList(children: [
        Padding(
          padding: EdgeInsets.fromLTRB(gutter, onMac ? 0 : 6, gutter, 0),
          child: Container(
            padding: EdgeInsets.all(onMac ? 2 : 4),
            decoration: BoxDecoration(color: c.fillControl, borderRadius: BorderRadius.circular(onMac ? 8 : 15)),
            child: Choice(options: const {'day': '天', 'week': '周', 'month': '月'}, value: _period, onChanged: (next) {
              setState(() => _period = next);
              unawaited(_load());
            }),
          ),
        ),
        if (shown != null) ..._content(c, shown),
        if (_error != null || shown == null) Padding(padding: const EdgeInsets.fromLTRB(40, 48, 40, 8), child: Center(child: _error == null ? WorkingDots(color: c.quiet, size: 24) : Text(_error!, textAlign: TextAlign.center, style: c.body.copyWith(color: c.quiet, height: 1.6)))),
      ]),
    );
  }

  List<Widget> _content(PanelColors c, Traffic shown) {
    final bar = _chosen == null ? null : shown.bars[_chosen!], values = bar ?? shown.all, total = Traffic.bytes(Traffic.sum(values)), mean = shown.mean, tones = _tones(context);
    Widget step(String label, bool back, bool can, String at) => Opacity(
      opacity: can ? 1 : .3,
      child: IgnorePointer(ignoring: !can, child: RotatedBox(quarterTurns: back ? 2 : 0, child: GlyphButton(PanelIcon.caretRight, label: label, size: onMac ? 15 : 18, extent: onMac ? 28 : 40, onTap: () => _go(at)))),
    );
    return [
      Group(
        margin: const EdgeInsets.fromLTRB(gutter, 14, gutter, 0),
        note: '${shown.since}按远程控制收发的数据加上网络包头估算。电脑和设备各算各的，所以总量等于服务器收发的流量。',
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Expanded(
                  child: Semantics(
                    liveRegion: true,
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(bar == null ? shown.title : shown.barName(_chosen!), style: c.secondary),
                      Text(total, style: c.body.copyWith(fontSize: onMac ? 24 : 30, height: 1.25, fontWeight: FontWeight.w600, letterSpacing: -.5, color: c.strong)),
                      if (shown.period != 'day') Visibility.maintain(visible: bar == null && mean != null, child: Row(children: [CustomPaint(size: const Size(16, 2), painter: _Dashes(c.quiet)), const SizedBox(width: 6), Text('日均 ${Traffic.bytes(mean ?? 0)}', style: c.secondary)])),
                    ]),
                  ),
                ),
                step('往前', true, shown.older, shown.before),
                step('往后', false, !shown.current, shown.after),
              ]),
              const SizedBox(height: 14),
              _chart(c, shown, tones, total),
            ]),
          ),
          for (final (i, (_, name)) in Traffic.kinds.indexed)
            GroupRow(
              title: name,
              detail: bar == null ? '接收 ${Traffic.bytes(shown.received(i))} · 发送 ${Traffic.bytes(shown.sent(i))}' : null,
              leading: Container(width: 10, height: 10, decoration: BoxDecoration(color: tones[i], borderRadius: BorderRadius.circular(3))),
              trailing: Text(Traffic.bytes(values[i]), style: c.body.copyWith(fontSize: pt(15.5), color: c.strong, fontFeatures: const [FontFeature.tabularFigures()])),
            ),
        ],
      ),
    ];
  }

  Widget _chart(PanelColors c, Traffic shown, List<Color> tones, String total) => LayoutBuilder(
    builder: (context, box) {
      final painter = _ChartPainter(shown: shown, chosen: _chosen, tones: tones, c: c, words: DefaultTextStyle.of(context).style.merge(c.meta).copyWith(height: 1.1), scaler: MediaQuery.textScalerOf(context), grown: _grown);
      int? at(Offset p) => p.dx < 0 || p.dx >= box.maxWidth - _ChartPainter.scale ? null : (p.dx / (box.maxWidth - _ChartPainter.scale) * shown.bars.length).floor();
      // A screen reader goes from bar to bar.
      int next(int by) => ((_chosen ?? (by > 0 ? -1 : shown.bars.length)) + by).clamp(0, shown.bars.length - 1);
      String read(int i) => '${shown.barName(i)}，${Traffic.bytes(Traffic.sum(shown.bars[i]))}';
      return Semantics(
        label: '流量图',
        value: _chosen == null ? '${shown.title}，$total' : read(_chosen!),
        increasedValue: read(next(1)),
        decreasedValue: read(next(-1)),
        onIncrease: () => setState(() => _chosen = next(1)),
        onDecrease: () => setState(() => _chosen = next(-1)),
        child: MouseRegion(
          onHover: (event) => _choose(at(event.localPosition)),
          onExit: (_) => _choose(null),
          // A tap shows one bar, and the same again all of them; a finger that moves along goes from bar to bar.
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTapUp: (details) {
              if (details.kind == PointerDeviceKind.mouse) return;
              final next = at(details.localPosition);
              _choose(next == _chosen ? null : next);
            },
            onHorizontalDragUpdate: (details) => _choose(at(details.localPosition) ?? _chosen),
            child: RepaintBoundary(child: CustomPaint(size: Size(box.maxWidth, _ChartPainter.height + 20), painter: painter)),
          ),
        ),
      );
    },
  );
}

class _Dashes extends CustomPainter {
  const _Dashes(this.color);
  final Color color;
  @override
  void paint(Canvas canvas, Size size) => dashed(canvas, Offset(0, size.height / 2), size.width, color);

  static void dashed(Canvas canvas, Offset from, double width, Color color) {
    final paint = Paint()..color = color..strokeWidth = 1.5;
    for (var x = 0.0; x < width; x += 7) {
      canvas.drawLine(from + Offset(x, 0), from + Offset(math.min(x + 4, width), 0), paint);
    }
  }

  @override
  bool shouldRepaint(_Dashes old) => old.color != color;
}

class _ChartPainter extends CustomPainter {
  _ChartPainter({required this.shown, required this.chosen, required this.tones, required this.c, required this.words, required this.scaler, required this.grown}) : super(repaint: grown);
  final Traffic shown;
  final int? chosen;
  final List<Color> tones;
  final PanelColors c;
  final TextStyle words;
  final TextScaler scaler;
  final Animation<double> grown;

  /// The height of the bars, and the room for the numbers next to them.
  static const double height = 140, scale = 58;

  @override
  void paint(Canvas canvas, Size size) {
    final width = size.width - scale, slot = width / shown.bars.length, bar = (slot * .62).clamp(3.0, 24.0), top = Traffic.top(shown.bars.map(Traffic.sum).reduce(math.max));
    void write(String text, Offset at, {bool middle = false}) {
      final line = TextPainter(text: TextSpan(text: text, style: words), textDirection: TextDirection.ltr, textScaler: scaler)..layout();
      line
        ..paint(canvas, middle ? at - Offset(line.width / 2, 0) : at - Offset(0, line.height / 2))
        ..dispose();
    }

    for (final (y, value) in [(.5, top), (height / 2, top / 2), (height - .5, 0.0)]) {
      canvas.drawRect(Rect.fromLTWH(0, y - .5, width, 1), Paint()..color = value == 0 ? c.hairlineStrong : c.hairline);
      write(value == 0 ? '0' : Traffic.bytes(value), Offset(width + 8, y));
    }
    for (final (i, values) in shown.bars.indexed) {
      final middle = slot * (i + .5), all = Traffic.sum(values);
      if (shown.tick(i) case final tick when tick.isNotEmpty) write(tick, Offset(middle, height + 7), middle: true);
      if (all == 0) continue;
      final full = math.max(3.0, all / top * height), gap = full > 24 ? 2.0 : full > 9 ? 1.0 : 0.0, parts = values.where((v) => v > 0).length, room = full - gap * (parts - 1);
      canvas
        ..save()
        ..translate(0, height)
        ..scale(1, grown.value)
        ..clipRRect(RRect.fromRectAndCorners(Rect.fromLTWH(middle - bar / 2, -full, bar, full), topLeft: const Radius.circular(4), topRight: const Radius.circular(4)));
      var y = 0.0;
      for (final (kind, value) in values.indexed) {
        if (value == 0) continue;
        final tall = value / all * room;
        canvas.drawRect(Rect.fromLTWH(middle - bar / 2, y - tall, bar, tall), Paint()..color = tones[kind].withValues(alpha: chosen == null || chosen == i ? 1 : .35));
        y -= tall + gap;
      }
      canvas.restore();
    }
    if (shown.mean case final mean? when mean > 0) _Dashes.dashed(canvas, Offset(0, height * (1 - mean / top)), width, c.quiet);
  }

  @override
  bool shouldRepaint(_ChartPainter old) => old.shown != shown || old.chosen != chosen || old.c != c || old.words != words || old.scaler != scaler;
}
