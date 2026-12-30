import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';

import 'beat.dart';
import 'icons.dart';
import 'motion.dart';
import 'theme.dart';

const Cubic easeOut = Cubic(.23, 1, .32, 1);

/// Reacts the moment the finger lands: a little smaller, a little darker.
class Pressable extends StatefulWidget {
  const Pressable({super.key, required this.child, this.onTap, this.scale = .97, this.radius = 10, this.highlight = true, this.label});
  final Widget child;
  final VoidCallback? onTap;
  final double scale, radius;
  final bool highlight;
  final String? label;
  @override
  State<Pressable> createState() => _PressableState();
}

class _PressableState extends State<Pressable> {
  bool _down = false;
  void _set(bool down) {
    if (_down != down) setState(() => _down = down);
  }

  @override
  Widget build(BuildContext context) {
    final still = MediaQuery.disableAnimationsOf(context), enabled = widget.onTap != null;
    return Semantics(
      button: true,
      enabled: enabled,
      label: widget.label,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: enabled ? (_) => _set(true) : null,
        onTapUp: enabled ? (_) => _set(false) : null,
        onTapCancel: enabled ? () => _set(false) : null,
        onTap: widget.onTap,
        child: AnimatedScale(
          scale: _down && !still ? widget.scale : 1,
          duration: Duration(milliseconds: _down ? 90 : 220),
          curve: easeOut,
          child: AnimatedContainer(
            duration: Duration(milliseconds: _down ? 40 : 220),
            decoration: BoxDecoration(color: _down && widget.highlight ? PanelColors.of(context).fillHover : PanelColors.of(context).fillHover.withValues(alpha: 0), borderRadius: BorderRadius.circular(widget.radius)),
            child: widget.child,
          ),
        ),
      ),
    );
  }
}

/// A square icon button with a target that is comfortable to hit.
class GlyphButton extends StatelessWidget {
  const GlyphButton(this.icon, {super.key, required this.label, this.onTap, this.color, this.size = 18, this.extent = 40});
  final PanelIcon icon;
  final String label;
  final VoidCallback? onTap;
  final Color? color;
  final double size, extent;
  @override
  Widget build(BuildContext context) => Pressable(onTap: onTap, scale: .9, radius: 8, label: label, child: SizedBox.square(dimension: extent, child: Center(child: PanelGlyph(icon, size: size, color: color ?? PanelColors.of(context).quiet))));
}

/// The one main action of a page. Shows progress in place, so nothing moves.
class PrimaryButton extends StatelessWidget {
  const PrimaryButton(this.text, {super.key, this.onTap, this.busy = false, this.icon});
  final String text;
  final VoidCallback? onTap;
  final bool busy;
  final IconData? icon;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), enabled = onTap != null && !busy;
    return Pressable(
      onTap: enabled ? onTap : null,
      highlight: false,
      radius: 14,
      child: AnimatedOpacity(
        duration: const Duration(milliseconds: 160),
        opacity: enabled || busy ? 1 : .45,
        child: Container(
          height: 52,
          decoration: BoxDecoration(color: c.plexus, borderRadius: BorderRadius.circular(14)),
          alignment: Alignment.center,
          child: AnimatedSwitcher(
            duration: const Duration(milliseconds: 160),
            child: busy
                ? WorkingDots(key: const ValueKey('busy'), color: c.onPlexus, size: 18)
                : Row(key: const ValueKey('text'), mainAxisSize: MainAxisSize.min, children: [
                    if (icon != null) Padding(padding: const EdgeInsets.only(right: 8), child: Icon(icon, size: 20, color: c.onPlexus)),
                    Text(text, style: c.body.copyWith(fontSize: 16, fontWeight: FontWeight.w600, color: c.onPlexus)),
                  ]),
          ),
        ),
      ),
    );
  }
}

/// A titled group of rows on one raised surface.
class Group extends StatelessWidget {
  const Group({super.key, this.title, this.note, required this.children, this.margin = const EdgeInsets.symmetric(horizontal: gutter)});
  final String? title, note;
  final List<Widget> children;
  final EdgeInsets margin;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), dark = Theme.of(context).brightness == Brightness.dark;
    return Padding(
      padding: margin,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if (title != null) Padding(padding: const EdgeInsets.fromLTRB(14, 22, 14, 8), child: Text(title!, style: c.secondary.copyWith(fontWeight: FontWeight.w600))),
        Container(
          clipBehavior: Clip.antiAlias,
          decoration: BoxDecoration(color: dark ? c.raised : const Color(0xFFF6F5F3), borderRadius: BorderRadius.circular(16)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            for (final (index, child) in children.indexed) ...[if (index > 0) Padding(padding: const EdgeInsets.only(left: 16), child: Divider(height: 1, thickness: .7, color: c.hairline)), child],
          ]),
        ),
        if (note != null) Padding(padding: const EdgeInsets.fromLTRB(14, 8, 14, 0), child: Text(note!, style: c.meta)),
      ]),
    );
  }
}

class GroupRow extends StatelessWidget {
  const GroupRow({super.key, required this.title, this.detail, this.leading, this.trailing, this.onTap, this.color, this.chevron = false});
  final String title;
  final String? detail;
  final Widget? leading, trailing;
  final VoidCallback? onTap;
  final Color? color;
  final bool chevron;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    return Pressable(
      onTap: onTap,
      scale: 1,
      radius: 0,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
        child: Row(children: [
          if (leading != null) Padding(padding: const EdgeInsets.only(right: 12), child: leading),
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(title, style: c.body.copyWith(fontSize: 15.5, height: 1.35, color: color ?? c.strong)), if (detail != null) Padding(padding: const EdgeInsets.only(top: 2), child: Text(detail!, style: c.secondary.copyWith(height: 1.4)))])),
          if (trailing != null) Padding(padding: const EdgeInsets.only(left: 12), child: trailing),
          if (chevron) Padding(padding: const EdgeInsets.only(left: 6), child: PanelGlyph(PanelIcon.caretRight, size: 14, color: c.quiet)),
        ]),
      ),
    );
  }
}

/// A few choices next to each other, one of them taken. The mark slides over
/// when another is tapped, and can be dragged or flicked there.
class Choice<T> extends StatefulWidget {
  const Choice({super.key, required this.options, required this.value, required this.onChanged});
  final Map<T, String> options;
  final T value;
  final ValueChanged<T> onChanged;
  @override
  State<Choice<T>> createState() => _ChoiceState<T>();
}

class _ChoiceState<T> extends State<Choice<T>> with SingleTickerProviderStateMixin {
  // Where the mark still is, measured from where it belongs.
  final Spring _way = Spring(duration: .38);
  late final Ticker _ticker;
  Duration _last = Duration.zero;
  double _part = 0, _grip = 0;
  double? _drag;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker(_step);
  }

  List<T> get _keys => widget.options.keys.toList();
  int get _at => _keys.indexOf(widget.value);

  @override
  void didUpdateWidget(Choice<T> old) {
    super.didUpdateWidget(old);
    final from = _keys.indexOf(old.value);
    if (from == _at || from < 0 || _drag != null) return;
    _way.offset += (from - _at) * _part;
    _go();
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  void _go() {
    if (MediaQuery.disableAnimationsOf(context)) return _way.stop();
    if (_ticker.isActive || _way.still) return;
    _last = Duration.zero;
    unawaited(_ticker.start().orCancel.then((_) {}, onError: (_) {}));
  }

  void _step(Duration elapsed) {
    setState(() => _way.step((elapsed - _last).inMicroseconds / 1e6));
    _last = elapsed;
    if (_way.still) _ticker.stop();
  }

  double get _place => _drag ?? _at * _part + _way.offset;
  double get _end => _part * (widget.options.length - 1);

  void _grab(double x) {
    _ticker.stop();
    final place = _place;
    _way.stop();
    // The mark is held where it is touched; from elsewhere it comes to the finger.
    _grip = x >= place && x <= place + _part ? x - place : _part / 2;
    setState(() => _drag = _within(x - _grip));
  }

  // Past either end it follows less and less.
  double _within(double place) {
    double give(double past) => past * _part * .3 / (_part + .3 * past);
    return place < 0 ? -give(-place) : place > _end ? _end + give(place - _end) : place;
  }

  void _move(double x) {
    final before = _nearest(_drag ?? 0);
    setState(() => _drag = _within(x - _grip));
    if (_nearest(_drag!) != before) HapticFeedback.selectionClick();
  }

  int _nearest(double place) => (place / _part).round().clamp(0, widget.options.length - 1);

  void _release(double speed) {
    final place = _drag;
    if (place == null) return;
    // It goes on to where the finger was throwing it.
    final to = _nearest(place + (speed / 1000 * .99 / .01).clamp(-_part, _part)), picked = _keys[to];
    _drag = null;
    _way
      ..bounce = .3
      ..offset = place - _at * _part
      ..speed = speed.clamp(-3000, 3000);
    if (to != _at) widget.onChanged(picked);
    setState(_go);
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), keys = _keys, dark = Theme.of(context).brightness == Brightness.dark;
    return SizedBox(
      height: 44,
      child: LayoutBuilder(
        builder: (context, box) {
          final part = box.maxWidth / keys.length;
          if (_part != part) _way.stop();
          _part = part;
          final shown = _drag == null ? _at : _nearest(_drag!);
          return GestureDetector(
            behavior: HitTestBehavior.opaque,
            onHorizontalDragStart: (d) => _grab(d.localPosition.dx),
            onHorizontalDragUpdate: (d) => _move(d.localPosition.dx),
            onHorizontalDragEnd: (d) => _release(d.primaryVelocity ?? 0),
            onHorizontalDragCancel: () => _release(0),
            child: Stack(children: [
              Transform.translate(
                offset: Offset(_place, 0),
                child: AnimatedScale(
                  scale: _drag == null ? 1 : 1.04,
                  duration: const Duration(milliseconds: 160),
                  curve: easeOut,
                  child: SizedBox(width: part, height: 44, child: DecoratedBox(decoration: BoxDecoration(color: dark ? c.fillHover : Colors.white, borderRadius: BorderRadius.circular(11), boxShadow: dark ? null : const [BoxShadow(color: Color(0x1A000000), blurRadius: 6, offset: Offset(0, 1))]))),
                ),
              ),
              Row(children: [
                for (final (index, key) in keys.indexed)
                  Expanded(
                    child: Semantics(
                      inMutuallyExclusiveGroup: true,
                      selected: key == widget.value,
                      child: Pressable(
                        onTap: () {
                          _way.bounce = 0;
                          widget.onChanged(key);
                        },
                        radius: 11,
                        highlight: false,
                        child: SizedBox(height: 44, child: Center(child: AnimatedDefaultTextStyle(duration: const Duration(milliseconds: 160), style: DefaultTextStyle.of(context).style.merge(c.body).copyWith(fontWeight: index == shown ? FontWeight.w600 : FontWeight.w400, color: index == shown ? c.strong : c.quiet), child: Text(widget.options[key]!)))),
                      ),
                    ),
                  ),
              ]),
            ]),
          );
        },
      ),
    );
  }
}

/// The panel's three pulsing dots.
class WorkingDots extends StatelessWidget {
  const WorkingDots({super.key, required this.color, this.size = 14, this.still = false});
  final Color color;
  final double size;
  final bool still;

  @override
  Widget build(BuildContext context) {
    CustomPaint dots([int? step]) => CustomPaint(size: Size.square(size), painter: _DotsPainter(step, color));
    return RepaintBoundary(child: still || MediaQuery.disableAnimationsOf(context) ? dots() : OnBeat(beat: Beat.dots, builder: (_) => dots(Beat.dots.count % 10)));
  }
}

class _DotsPainter extends CustomPainter {
  const _DotsPainter(this.step, this.color);

  /// One of the ten steps of a loop; null stands still.
  final int? step;
  final Color color;
  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 12);
    final paint = Paint()..color = color, at = step;
    for (var i = 0; i < 3; i++) {
      canvas.drawCircle(Offset(at == null ? const [1.3, 6.0, 10.7][i] : 2 + 4.0 * i, 6), at == null ? const [1.2, 2.5, 1.2][i] : 1.35 + .45 * math.cos(2 * math.pi * (at / 10 - i / 4)), paint);
    }
  }

  @override
  bool shouldRepaint(_DotsPainter old) => old.step != step || old.color != color;
}

/// A short notice at the bottom, `above` whatever has its controls there.
void notify(ScaffoldMessengerState messenger, String text, {double above = 12}) => messenger
  ..hideCurrentSnackBar()
  ..showSnackBar(SnackBar(content: Text(text, maxLines: 3, overflow: TextOverflow.ellipsis), margin: EdgeInsets.fromLTRB(16, 0, 16, above), duration: const Duration(seconds: 3)));

Future<T?> showPanelSheet<T>(BuildContext context, WidgetBuilder builder) => showModalBottomSheet<T>(
  context: context,
  isScrollControlled: true,
  useSafeArea: true,
  shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(22))),
  sheetAnimationStyle: const AnimationStyle(duration: Duration(milliseconds: 280), curve: Cubic(.32, .72, 0, 1), reverseDuration: Duration(milliseconds: 200)),
  builder: (context) => SafeArea(top: false, child: ConstrainedBox(constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .82), child: builder(context))),
);

Future<bool> confirm(BuildContext context, {required String title, required String detail, required String action, bool danger = false}) async {
  final c = PanelColors.of(context);
  return await showPanelSheet<bool>(
        context,
        (context) => Padding(
          padding: const EdgeInsets.fromLTRB(24, 0, 24, 16),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(title, style: c.body.copyWith(fontSize: 19, height: 1.35, fontWeight: FontWeight.w600, color: c.strong)),
            const SizedBox(height: 6),
            Text(detail, style: c.body.copyWith(color: c.quiet)),
            const SizedBox(height: 20),
            FilledButton(style: FilledButton.styleFrom(backgroundColor: danger ? c.error : c.plexus, foregroundColor: danger ? Colors.white : c.onPlexus, minimumSize: const Size.fromHeight(50)), onPressed: () => Navigator.pop(context, true), child: Text(action)),
            const SizedBox(height: 8),
            TextButton(style: TextButton.styleFrom(minimumSize: const Size.fromHeight(48), foregroundColor: c.ink), onPressed: () => Navigator.pop(context, false), child: const Text('取消')),
          ]),
        ),
      ) ??
      false;
}
