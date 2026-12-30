import 'dart:math';

import 'package:flutter/material.dart';

import '../session_model.dart';
import 'beat.dart';
import 'theme.dart';
import 'widgets.dart';

const List<String> verbs = ['Accomplishing', 'Actioning', 'Actualizing', 'Baking', 'Booping', 'Brewing', 'Calculating', 'Cerebrating', 'Channeling', 'Churning', 'Clauding', 'Coalescing', 'Cogitating', 'Computing', 'Combobulating', 'Concocting', 'Considering', 'Contemplating', 'Cooking', 'Crafting', 'Creating', 'Crunching', 'Deciphering', 'Deliberating', 'Determining', 'Discombobulating', 'Doing', 'Effecting', 'Elucidating', 'Enchanting', 'Envisioning', 'Finagling', 'Flibbertigibbeting', 'Forging', 'Forming', 'Frolicking', 'Generating', 'Germinating', 'Hatching', 'Herding', 'Honking', 'Ideating', 'Imagining', 'Incubating', 'Inferring', 'Manifesting', 'Marinating', 'Meandering', 'Moseying', 'Mulling', 'Mustering', 'Noodling', 'Percolating', 'Perusing', 'Philosophizing', 'Pontificating', 'Pondering', 'Processing', 'Puttering', 'Puzzling', 'Reticulating', 'Ruminating', 'Schlepping', 'Shimmying', 'Simmering', 'Smooshing', 'Spelunking', 'Spinning', 'Stewing', 'Sussing', 'Synthesizing', 'Thinking', 'Tinkering', 'Transmuting', 'Unfurling', 'Unraveling', 'Vibing', 'Wandering', 'Whirring', 'Wibbling', 'Working', 'Wrangling'];
final RegExp _thoughtful = RegExp('think|cerebrat|cogitat|consider|contemplat|deliberat|mull|ponder|ruminat', caseSensitive: false);

String elapsedText(Duration time) {
  final s = time.inSeconds;
  if (s < 60) return '${s}s';
  if (s < 3600) return '${s ~/ 60}m ${s % 60}s';
  return '${s ~/ 3600}h ${s % 3600 ~/ 60}m';
}

String tokensText(num tokens) => tokens < 1000 ? '${tokens.floor()} tokens' : '${(tokens / 1000).toStringAsFixed(1)}k tokens';

/// "●●● Percolating… 11s · thinking · 85 tokens", with the panel's timing.
class WorkingLine extends StatefulWidget {
  const WorkingLine({super.key, required this.model});
  final SessionModel model;
  @override
  State<WorkingLine> createState() => _WorkingLineState();
}

class _WorkingLineState extends State<WorkingLine> {
  static final Random _random = Random();
  String _verb = verbs[_random.nextInt(verbs.length)];
  int _changes = 0, _due = 2;
  final Stopwatch _since = Stopwatch()..start();
  double _shown = 0;
  Beat? _beat;

  double get _target => ((widget.model.status['thinking'] as Map?)?['tokens'] as num?)?.toDouble() ?? 0;

  // Seconds are enough, except while the token count runs up to a new estimate.
  void _listen() {
    final next = !TickerMode.of(context) ? null : _shown < _target ? Beat.tenth : Beat.second;
    if (next == _beat) return;
    _beat?.removeListener(_step);
    _beat = next?..addListener(_step);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _listen();
  }

  @override
  void didUpdateWidget(WorkingLine old) {
    super.didUpdateWidget(old);
    _listen();
  }

  void _step() {
    final target = _target;
    setState(() {
      // Counts up to each new estimate instead of jumping to it.
      _shown = target < _shown ? target : min(target, _shown + max(1, (target - _shown) / 10));
      if (_since.elapsed.inSeconds >= _due) {
        // Another word after 2, 3, then every 5 seconds.
        _since.reset();
        _due = ++_changes > 1 ? 5 : 3;
        if (widget.model.status['thinking'] == null) _verb = verbs[_random.nextInt(verbs.length)];
      }
    });
    _listen();
  }

  @override
  void dispose() {
    _beat?.removeListener(_step);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), s = widget.model.status, thinking = s['thinking'] != null, retry = (s['retry'] as Map?)?.cast<String, dynamic>(), cause = retry?['cause'] as String?;
    if (thinking && _thoughtful.hasMatch(_verb)) _verb = verbs.where((v) => !_thoughtful.hasMatch(v)).elementAt(_random.nextInt(60));
    final started = s['turnStartedAt'] as int?, elapsed = started == null ? Duration.zero : widget.model.now.difference(DateTime.fromMillisecondsSinceEpoch(started));
    final word = s['compacting'] == true ? 'Compacting…' : cause ?? '$_verb…';
    final color = switch (s['permissionMode']) { _ when cause != null => c.quiet, 'plan' => c.accent, 'bypassPermissions' => c.error, _ => c.brand };
    final details = [if (elapsed.inSeconds >= 5) elapsedText(elapsed), if (thinking && retry == null) 'thinking', if (thinking && retry == null && _shown >= 1) tokensText(_shown)];
    final wait = retry == null ? 0 : ((retry['until'] as num) - widget.model.now.millisecondsSinceEpoch) ~/ 1000;
    return Semantics(
      label: thinking ? 'Claude is thinking' : 'Claude is working',
      excludeSemantics: true,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(gutter, 8, gutter, 8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            WorkingDots(color: color, still: cause != null && wait > 0),
            const SizedBox(width: 7),
            AnimatedSwitcher(duration: const Duration(milliseconds: 180), layoutBuilder: (current, previous) => Stack(alignment: Alignment.centerLeft, children: [...previous, ?current]), child: Text(word, key: ValueKey(word), style: c.body.copyWith(fontWeight: FontWeight.w500))),
            const SizedBox(width: 7),
            Flexible(child: Text(details.join(' · '), style: c.secondary, overflow: TextOverflow.ellipsis)),
          ]),
          if (retry != null) Padding(padding: const EdgeInsets.only(left: 21), child: Text('${wait > 0 ? 'Retrying in ${wait}s' : 'Retrying'} · attempt ${retry['attempt']} of ${retry['max']}', style: c.secondary)),
        ]),
      ),
    );
  }
}
