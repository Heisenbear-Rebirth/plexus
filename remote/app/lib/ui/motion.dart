import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/scheduler.dart';

/// Apple's spring. `duration` is how long it seems to take, and without
/// `bounce` it never overshoots. It runs towards zero from wherever it is and
/// keeps its speed when it is moved, so nothing jumps when plans change.
class Spring {
  Spring({this.duration = .36, this.bounce = 0});
  double duration, bounce, offset = 0, speed = 0;

  bool get still => offset.abs() < .3 && speed.abs() < 6;
  void stop() => offset = speed = 0;

  void step(double seconds) {
    final w = 2 * math.pi / duration, z = 1 - bounce, x = offset, v = speed;
    if (z >= 1) {
      final b = v + w * x, e = math.exp(-w * seconds);
      offset = (x + b * seconds) * e;
      speed = (b - w * (x + b * seconds)) * e;
    } else {
      final a = z * w, d = w * math.sqrt(1 - z * z), b = (v + a * x) / d, e = math.exp(-a * seconds), c = math.cos(d * seconds), s = math.sin(d * seconds);
      offset = e * (x * c + b * s);
      speed = e * ((b * d - a * x) * c - (x * d + a * b) * s);
    }
    if (still) stop();
  }
}

/// Lets its child take up its room gradually: when it comes (`enter`), when it
/// goes (`gone`), and whenever it becomes taller or shorter. What is above and
/// below moves along instead of jumping.
class Unfold extends StatefulWidget {
  const Unfold({super.key, required this.child, this.enter = false, this.gone = false, this.onGone});
  final Widget child;
  final bool enter, gone;
  final VoidCallback? onGone;
  @override
  State<Unfold> createState() => _UnfoldState();
}

class _UnfoldState extends State<Unfold> with SingleTickerProviderStateMixin {
  @override
  Widget build(BuildContext context) => IgnorePointer(ignoring: widget.gone, child: _UnfoldBox(vsync: this, enter: widget.enter, gone: widget.gone, reduced: MediaQuery.disableAnimationsOf(context), onGone: widget.onGone, child: widget.child));
}

class _UnfoldBox extends SingleChildRenderObjectWidget {
  const _UnfoldBox({required this.vsync, required this.enter, required this.gone, required this.reduced, required this.onGone, required super.child});
  final TickerProvider vsync;
  final bool enter, gone, reduced;
  final VoidCallback? onGone;
  @override
  RenderObject createRenderObject(BuildContext context) => _RenderUnfold(vsync, enter: enter, gone: gone, reduced: reduced)..onGone = onGone;
  @override
  void updateRenderObject(BuildContext context, _RenderUnfold box) => box
    ..onGone = onGone
    ..reduced = reduced
    ..gone = gone;
}

class _RenderUnfold extends RenderProxyBox {
  _RenderUnfold(TickerProvider vsync, {required bool enter, required bool gone, required this.reduced}) : _enter = enter, _gone = gone, _shown = enter ? 0 : 1 {
    _ticker = vsync.createTicker(_tick);
  }

  late final Ticker _ticker;
  final Spring _spring = Spring();
  final bool _enter;
  VoidCallback? onGone;

  /// Without movement things only fade.
  bool reduced;
  bool _gone;
  set gone(bool value) {
    if (_gone == value) return;
    _gone = value;
    markNeedsLayout();
  }

  double? _full;
  double _shown;
  Duration _last = Duration.zero;
  double get _wanted => _gone ? 0 : 1;

  void _tick(Duration elapsed) {
    final seconds = (elapsed - _last).inMicroseconds / 1e6, before = _spring.offset, faded = _shown;
    _last = elapsed;
    _spring.step(seconds);
    _shown = _gone ? math.max(0, _shown - seconds / .12) : math.min(1, _shown + seconds / .2);
    if ((faded < 1) != (_shown < 1)) markNeedsCompositingBitsUpdate();
    if (_spring.offset != before) markNeedsLayout();
    if (_shown != faded) markNeedsPaint();
    if (_spring.still && _shown == _wanted) {
      _ticker.stop();
      if (_gone) SchedulerBinding.instance.addPostFrameCallback((_) => onGone?.call());
    }
  }

  @override
  void performLayout() {
    child!.layout(constraints, parentUsesSize: true);
    final full = _gone ? 0.0 : child!.size.height, before = _full;
    if (reduced) {
      _spring.stop();
    } else if (before == null) {
      if (_enter) _spring.offset = -full;
    } else {
      _spring.offset += before - full;
    }
    _full = full;
    size = constraints.constrain(Size(child!.size.width, math.max(0, full + _spring.offset)));
    if (!_ticker.isActive && (!_spring.still || _shown != _wanted)) {
      _last = Duration.zero;
      unawaited(_ticker.start().orCancel.then((_) {}, onError: (_) {}));
    }
  }

  @override
  bool get alwaysNeedsCompositing => _shown < 1;

  @override
  void paint(PaintingContext context, Offset offset) {
    if (_shown <= 0 || size.height <= 0) return;
    void content(PaintingContext context, Offset offset) => child!.size.height > size.height + .5 ? context.pushClipRect(needsCompositing, offset, Offset.zero & size, super.paint) : super.paint(context, offset);
    _shown < 1 ? context.pushOpacity(offset, (_shown * 255).round(), content) : content(context, offset);
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }
}

/// Shows its child while there is one, and folds it away when there is none.
class Presence extends StatefulWidget {
  const Presence({super.key, required this.child});
  final Widget? child;
  @override
  State<Presence> createState() => _PresenceState();
}

class _PresenceState extends State<Presence> {
  late Widget? _last = widget.child;
  bool _fresh = false;
  int _turn = 0;

  @override
  void didUpdateWidget(Presence old) {
    super.didUpdateWidget(old);
    if (widget.child == null) return;
    if (_last == null) {
      _fresh = true;
      _turn++;
    }
    _last = widget.child;
  }

  @override
  Widget build(BuildContext context) => _last == null ? const SizedBox(width: double.infinity) : Unfold(key: ValueKey(_turn), enter: _fresh, gone: widget.child == null, onGone: () => mounted && widget.child == null ? setState(() => _last = null) : null, child: _last!);
}

/// A column whose keyed children unfold where they come in and fold away where
/// they leave. One that moves does both.
class LiveColumn extends StatefulWidget {
  const LiveColumn({super.key, required this.children});
  final List<Widget> children;
  @override
  State<LiveColumn> createState() => _LiveColumnState();
}

class _Slot {
  _Slot(this.child, {this.fresh = false});
  final Key id = UniqueKey();
  final bool fresh;
  Widget child;
  bool gone = false;
}

class _LiveColumnState extends State<LiveColumn> {
  late List<_Slot> _slots = [for (final child in widget.children) _Slot(child)];

  @override
  void didUpdateWidget(LiveColumn old) {
    super.didUpdateWidget(old);
    final here = {for (final slot in _slots) if (!slot.gone) slot.child.key: slot}, places = {for (final (index, slot) in _slots.indexed) slot: index};
    final staying = _longestRun([for (final child in widget.children) if (here[child.key] case final slot?) places[slot]!]).map((place) => _slots[place]).toSet();
    final next = <_Slot>[];
    for (final child in widget.children) {
      final slot = here[child.key];
      next.add(slot != null && staying.contains(slot) ? (slot..child = child) : _Slot(child, fresh: true));
    }
    var after = 0;
    for (final slot in _slots) {
      if (staying.contains(slot)) {
        after = next.indexOf(slot) + 1;
      } else {
        next.insert(after++, slot..gone = true);
      }
    }
    _slots = next;
  }

  /// The most places that are already in order: these children stay put.
  static List<int> _longestRun(List<int> places) {
    if (places.isEmpty) return const [];
    final length = List.filled(places.length, 1), from = List.filled(places.length, -1);
    var best = 0;
    for (var i = 0; i < places.length; i++) {
      for (var j = 0; j < i; j++) {
        if (places[j] < places[i] && length[j] + 1 > length[i]) {
          length[i] = length[j] + 1;
          from[i] = j;
        }
      }
      if (length[i] > length[best]) best = i;
    }
    return [for (var i = best; i >= 0; i = from[i]) places[i]];
  }

  @override
  Widget build(BuildContext context) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
    for (final slot in _slots) Unfold(key: slot.id, enter: slot.fresh, gone: slot.gone, onGone: () => mounted && _slots.contains(slot) ? setState(() => _slots.remove(slot)) : null, child: slot.child),
  ]);
}

/// Fades and rises into place the first time it is built.
class Appear extends StatelessWidget {
  const Appear({super.key, required this.child, this.from = const Offset(0, 8)});
  final Widget child;
  final Offset from;
  @override
  Widget build(BuildContext context) {
    final still = MediaQuery.disableAnimationsOf(context);
    return TweenAnimationBuilder(
      tween: Tween(begin: 0.0, end: 1.0),
      duration: const Duration(milliseconds: 240),
      curve: const Cubic(.23, 1, .32, 1),
      child: child,
      builder: (_, value, child) => Opacity(opacity: value, child: still ? child : Transform.translate(offset: from * (1 - value), child: child)),
    );
  }
}

/// Text that changes with a short cross-fade.
class SoftText extends StatelessWidget {
  const SoftText(this.text, {super.key, this.style});
  final String text;
  final TextStyle? style;
  @override
  Widget build(BuildContext context) => AnimatedSwitcher(
    duration: const Duration(milliseconds: 180),
    layoutBuilder: (current, previous) => Stack(alignment: Alignment.centerLeft, children: [...previous, ?current]),
    child: Text(text, key: ValueKey(text), style: style, maxLines: 1, overflow: TextOverflow.ellipsis),
  );
}

/// Keeps the end of a list in view, `lag` pixels short of it, within the same
/// frame in which the list grows. A finger on the list always wins.
class FollowPhysics extends ScrollPhysics {
  const FollowPhysics({required this.lag, super.parent});

  /// Null while the end is not followed.
  final double? Function() lag;
  @override
  FollowPhysics applyTo(ScrollPhysics? ancestor) => FollowPhysics(lag: lag, parent: buildParent(ancestor));

  @override
  double adjustPositionForNewDimensions({required ScrollMetrics oldPosition, required ScrollMetrics newPosition, required bool isScrolling, required double velocity}) {
    final short = isScrolling ? null : lag();
    return short == null ? super.adjustPositionForNewDimensions(oldPosition: oldPosition, newPosition: newPosition, isScrolling: isScrolling, velocity: velocity) : math.max(newPosition.minScrollExtent, newPosition.maxScrollExtent - short);
  }
}

/// Sent when the reader opens or closes something: what was tapped stays where
/// it is, also at the end of the list.
class HoldPlace extends Notification {
  const HoldPlace();
}
