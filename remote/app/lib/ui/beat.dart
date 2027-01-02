import 'dart:async';

import 'package:flutter/widgets.dart';

import 'theme.dart' show onMac;

/// A shared clock for what changes on screen by itself: the working dots,
/// counters, remaining times. One timer serves every listener, and it stands
/// still while nobody listens or the app is not on screen. What only decorates
/// also rests while a Mac's window is behind the one in use, or saves power.
class Beat extends ChangeNotifier with WidgetsBindingObserver {
  Beat._(this.every) {
    _all.add(this);
  }

  /// The panel redraws its dots ten times per loop of 1.44 s.
  static final Beat dots = Beat._(const Duration(milliseconds: 144));
  static final Beat tenth = Beat._(const Duration(milliseconds: 100));
  static final Beat second = Beat._(const Duration(seconds: 1));

  /// For what is shown in minutes.
  static final Beat slow = Beat._(const Duration(seconds: 15));

  final Duration every;
  int count = 0;
  Timer? _timer;
  bool _observing = false;

  static bool _calm = false;
  static final List<Beat> _all = [];

  /// The Mac saves power or is hot: nothing moves for decoration.
  static void rest(bool calm) {
    _calm = calm;
    for (final beat in _all) {
      beat._run();
    }
  }

  bool get _decorates => every < const Duration(milliseconds: 500);
  bool get _rests => _decorates && onMac && (_calm || WidgetsBinding.instance.lifecycleState == AppLifecycleState.inactive);

  static bool get onScreen => switch (WidgetsBinding.instance.lifecycleState) { null || AppLifecycleState.resumed || AppLifecycleState.inactive => true, _ => false };

  void _run() {
    if (hasListeners != _observing) {
      _observing = hasListeners;
      _observing ? WidgetsBinding.instance.addObserver(this) : WidgetsBinding.instance.removeObserver(this);
    }
    if (_observing && onScreen && !_rests) {
      _timer ??= Timer.periodic(every, (_) {
        count++;
        notifyListeners();
        _run(); // A listener that left while being told counts as gone only now.
      });
    } else {
      _timer?.cancel();
      _timer = null;
    }
  }

  @override
  void addListener(VoidCallback listener) {
    super.addListener(listener);
    _run();
  }

  @override
  void removeListener(VoidCallback listener) {
    super.removeListener(listener);
    _run();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) => _run();
}

/// Builds again with every beat, except on a page that is covered.
class OnBeat extends StatefulWidget {
  const OnBeat({super.key, required this.beat, required this.builder});
  final Beat beat;
  final WidgetBuilder builder;
  @override
  State<OnBeat> createState() => _OnBeatState();
}

class _OnBeatState extends State<OnBeat> {
  Beat? _heard;
  void _tick() => setState(() {});
  void _listen(Beat? next) {
    if (_heard == next) return;
    _heard?.removeListener(_tick);
    _heard = next?..addListener(_tick);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _listen(TickerMode.of(context) ? widget.beat : null);
  }

  @override
  void didUpdateWidget(OnBeat old) {
    super.didUpdateWidget(old);
    if (_heard != null) _listen(widget.beat);
  }

  @override
  void dispose() {
    _listen(null);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.builder(context);
}
