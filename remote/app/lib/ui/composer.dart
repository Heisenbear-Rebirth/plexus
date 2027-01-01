import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../link/computer_link.dart';
import '../session_model.dart';
import 'beat.dart';
import 'desk.dart';
import 'icons.dart';
import 'motion.dart';
import 'theme.dart';
import 'transcript.dart';
import 'widgets.dart';

/// Unsent text stays while the app runs, also when another session is opened.
final Map<String, String> _drafts = {};

const Map<String, (String, String, PanelIcon)> modes = {
  'default': ('Manual', 'Asks before edits and most commands', PanelIcon.hand),
  'acceptEdits': ('Accept edits', 'Edits and deletes project files without asking', PanelIcon.code),
  'plan': ('Plan', 'Explores and presents a plan before editing', PanelIcon.scroll),
  'auto': ('Auto', 'Runs what it judges lower-risk, blocks the rest, rarely asks', PanelIcon.automatic),
  'bypassPermissions': ('Bypass permissions', 'Runs even dangerous commands without asking', PanelIcon.shieldSlash),
  'dontAsk': ('Don’t ask', 'Denies actions that need approval', PanelIcon.prohibit),
};
String effortName(String? effort) => switch (effort) { 'xhigh' => 'Extra high', final String e when e.isNotEmpty => e[0].toUpperCase() + e.substring(1), _ => '' };

/// The message box with the panel's footer: commands, context, model, cache
/// countdown, mode, and send or stop.
class Composer extends StatefulWidget {
  const Composer({super.key, required this.model, required this.text, required this.onContext, this.onSend, this.commands});
  final SessionModel model;
  final TextEditingController text;
  final ValueChanged<BuildContext> onContext;
  final VoidCallback? onSend;

  /// From the menu bar of a Mac.
  final Stream<String>? commands;
  @override
  State<Composer> createState() => _ComposerState();
}

class _ComposerState extends State<Composer> {
  late final FocusNode _focus = FocusNode(onKeyEvent: (_, event) => sendOnReturn(event, widget.text, _send));
  StreamSubscription<String>? _commands;
  bool _sending = false;

  SessionModel get model => widget.model;

  @override
  void initState() {
    super.initState();
    widget.text.text = _drafts[model.id] ?? '';
    widget.text.addListener(_changed);
    _focus.addListener(_changed);
    _begin();
    _commands = widget.commands?.listen((command) {
      if (command == 'stop' && model.busy) unawaited(_stop());
    });
  }

  /// With a keyboard at hand, writing can start as soon as the session is there.
  bool _begun = false;
  void _begin() {
    if (!onMac || _begun || !model.canAct) return;
    _begun = true;
    WidgetsBinding.instance.addPostFrameCallback((_) => mounted ? _focus.requestFocus() : null);
  }

  @override
  void didUpdateWidget(Composer old) {
    super.didUpdateWidget(old);
    _begin();
  }

  @override
  void dispose() {
    unawaited(_commands?.cancel());
    widget.text.removeListener(_changed);
    _focus.dispose();
    super.dispose();
  }

  void _changed() {
    _drafts[model.id] = widget.text.text;
    if (mounted) setState(() {});
  }

  void _tell(String message) => notify(ScaffoldMessenger.of(context), message, above: 116);

  Future<void> _send() async {
    final text = widget.text.text;
    if (text.trim().isEmpty || _sending) return;
    HapticFeedback.lightImpact();
    setState(() => _sending = true);
    widget.text.clear();
    widget.onSend?.call();
    try {
      await model.send(text);
    } on LinkException catch (e) {
      // Give the text back, in front of anything typed since.
      if (mounted) {
        widget.text.text = [text, widget.text.text].where((t) => t.isNotEmpty).join('\n');
        _tell(e.message);
      } else {
        _drafts[model.id] = text;
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _stop() async {
    HapticFeedback.mediumImpact();
    try {
      await model.act('interrupt');
    } on LinkException catch (e) {
      if (mounted) _tell(e.message);
    }
  }

  Color _modeColor(PanelColors c) => switch (model.status['permissionMode']) { 'acceptEdits' => c.ink, 'plan' => c.accent, 'bypassPermissions' => c.bypass, _ => c.brand };

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), dark = Theme.of(context).brightness == Brightness.dark, s = model.status, mode = s['permissionMode'] as String?, tone = _modeColor(c);
    final empty = widget.text.text.trim().isEmpty, stops = model.busy && empty, ready = model.canAct;
    return Container(
      margin: const EdgeInsets.fromLTRB(12, 0, 12, 12),
      decoration: BoxDecoration(
        color: c.raised,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: _focus.hasFocus ? tone : mode == 'plan' ? Color.alphaBlend(c.accent.withValues(alpha: .3), c.raised) : c.hairlineStrong),
        boxShadow: [BoxShadow(color: Color(dark ? 0x33000000 : 0x0F000000), blurRadius: 20, offset: const Offset(0, 4))],
      ),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        TextField(
          controller: widget.text,
          focusNode: _focus,
          enabled: ready,
          minLines: 1,
          maxLines: 7,
          maxLength: 100000,
          keyboardType: TextInputType.multiline,
          textCapitalization: TextCapitalization.sentences,
          style: c.body,
          cursorColor: tone,
          buildCounter: (_, {required currentLength, required isFocused, required maxLength}) => null,
          decoration: InputDecoration(
            filled: false,
            border: InputBorder.none,
            enabledBorder: InputBorder.none,
            focusedBorder: InputBorder.none,
            disabledBorder: InputBorder.none,
            isDense: true,
            contentPadding: const EdgeInsets.fromLTRB(14, 13, 14, 8),
            hintText: _hint(),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(5, 0, 6, 6),
          child: Row(children: [
            Builder(builder: (at) => GlyphButton(PanelIcon.slash, label: 'Show command menu', size: onMac ? 16 : 18, extent: _extent, onTap: ready ? () => _showCommands(at) : null)),
            _context(c),
            Expanded(child: Align(alignment: Alignment.centerLeft, child: _modelPill(c))),
            OnBeat(beat: Beat.slow, builder: (_) => _cache(c)),
            Builder(builder: (at) => GlyphButton(modes[mode]?.$3 ?? PanelIcon.hand, label: modes[mode]?.$1 ?? 'Mode', size: onMac ? 16 : 18, extent: _extent, color: mode == 'default' || mode == null ? c.quiet : tone, onTap: ready ? () => _pickMode(at) : null)),
            const SizedBox(width: 4),
            _action(c, tone, mode, stops: stops, enabled: ready && (stops || !empty)),
          ]),
        ),
      ]),
    );
  }

  String _hint() => switch (model.status['mode']) {
    'outdated' => '重开电脑上的这个面板后，才能从这里操作',
    'not-allowed' => '这个目录没有允许 Claude 连接',
    'offline' => '会话没有在电脑上打开',
    _ when model.link.state != LinkState.online => '正在连接电脑…',
    _ => model.busy ? 'Queue another message…' : 'Ask Claude',
  };

  /// Of the buttons below the text.
  double get _extent => onMac ? 28 : 36;

  Widget _action(PanelColors c, Color tone, String? mode, {required bool stops, required bool enabled}) {
    final (Color fill, Color ink) = switch (mode) { 'acceptEdits' => (c.ink, c.ground), 'plan' => (c.button, c.buttonText), 'bypassPermissions' => (c.bypass, c.raised), _ => (PanelColors.sendFill, PanelColors.sendIcon) };
    return Pressable(
      label: stops ? 'Stop' : 'Send message',
      scale: .9,
      radius: 9,
      highlight: false,
      onTap: enabled ? (stops ? _stop : _send) : null,
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 140),
        width: _extent,
        height: _extent,
        alignment: Alignment.center,
        decoration: BoxDecoration(color: enabled ? fill : tone.withValues(alpha: .18), borderRadius: BorderRadius.circular(onMac ? 7 : 9)),
        child: AnimatedSwitcher(
          duration: const Duration(milliseconds: 140),
          transitionBuilder: (child, animation) => FadeTransition(opacity: animation, child: ScaleTransition(scale: Tween(begin: .8, end: 1.0).animate(animation), child: child)),
          child: PanelGlyph(stops ? PanelIcon.stop : PanelIcon.arrowUp, key: ValueKey(stops), size: onMac ? 15 : 18, stroke: 1.56, color: enabled ? ink : tone.withValues(alpha: .7)),
        ),
      ),
    );
  }

  Widget _context(PanelColors c) {
    final percent = ((model.status['context'] as Map?)?['percent'] as num?)?.toDouble();
    return Builder(builder: (at) => Pressable(
      label: 'Context usage',
      scale: .94,
      radius: 8,
      onTap: () => widget.onContext(at),
      child: Padding(
        padding: EdgeInsets.symmetric(horizontal: 7, vertical: onMac ? 5 : 8),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          TweenAnimationBuilder(tween: Tween(end: percent ?? 0), duration: const Duration(milliseconds: 500), curve: easeOut, builder: (_, value, _) => ContextRing(percent: value, color: (percent ?? 0) >= 100 ? c.error : c.brand, track: c.ink.withValues(alpha: .16))),
          if (percent != null) Padding(padding: const EdgeInsets.only(left: 5), child: Text('${percent.round()}%', style: c.meta)),
        ]),
      ),
    ));
  }

  Widget _modelPill(PanelColors c) {
    final name = model.status['modelName'] as String?, effort = effortName(model.status['effort'] as String?);
    if (name == null) return const SizedBox();
    return Builder(builder: (at) => Pressable(
      label: 'Switch model or effort',
      scale: .97,
      radius: 8,
      onTap: model.canAct ? () => _pickModel(at) : null,
      child: Padding(padding: EdgeInsets.symmetric(horizontal: 7, vertical: onMac ? 6 : 9), child: Text.rich(TextSpan(children: [TextSpan(text: name, style: TextStyle(color: c.ink)), if (effort.isNotEmpty) TextSpan(text: ' $effort')]), style: c.meta.copyWith(height: 1.2), maxLines: 1, overflow: TextOverflow.ellipsis)),
    ));
  }

  /// The clock with the minutes left, or the clock alone once it has run out.
  Widget _cache(PanelColors c) {
    final cache = (model.status['cache'] as Map?)?.cast<String, dynamic>();
    if (cache == null) return const SizedBox();
    final left = (cache['from'] as int) + (cache['ttl'] as int) - model.now.millisecondsSinceEpoch, warm = left > 0 && cache['compacted'] != true, minutes = (left / 60000).ceil();
    final tokens = cache['tokens'] as int, amount = tokens >= 1000000 ? '${(tokens / 1000000).toStringAsFixed(1)}M' : '${(tokens / 1000).round()}k';
    final idle = Duration(milliseconds: model.now.millisecondsSinceEpoch - (cache['from'] as int)), since = idle.inHours >= 24 ? '${idle.inDays}d ${idle.inHours % 24}h' : idle.inHours > 0 ? '${idle.inHours}h ${idle.inMinutes % 60}m' : '${idle.inMinutes}m';
    final hint = cache['compacted'] == true
        ? 'This session was compacted, so your next message can be slower.'
        : warm
        ? 'Prompt cache expires in about $minutes min.\nAfter that, your next message can be slower and cost more.'
        : 'This session has been idle for $since.\nYour next message can be slower and cost more (about $amount tokens).';
    return Tooltip(
      message: hint,
      triggerMode: onMac ? null : TooltipTriggerMode.tap,
      waitDuration: onMac ? const Duration(milliseconds: 500) : null,
      showDuration: const Duration(seconds: 4),
      margin: const EdgeInsets.symmetric(horizontal: 24),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(color: c.strong, borderRadius: BorderRadius.circular(10)),
      textStyle: c.secondary.copyWith(color: c.ground),
      child: Padding(padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 9), child: Row(mainAxisSize: MainAxisSize.min, children: [PanelGlyph(PanelIcon.clock, size: 15, color: c.quiet), if (warm) Padding(padding: const EdgeInsets.only(left: 3), child: Text('${minutes}m', style: c.meta))])),
    );
  }

  Future<void> _change(String action, Map<String, Object?> input) async {
    try {
      await model.act(action, input);
    } on LinkException catch (e) {
      if (mounted) _tell(e.message);
    }
  }

  Future<void> _pickMode(BuildContext at) async {
    final current = model.status['permissionMode'] as String?, names = ['default', 'acceptEdits', 'plan', if (model.status['autoMode'] == true) 'auto', if (current == 'bypassPermissions' || current == 'dontAsk') current!];
    final picked = await showPanelSheet<String>(context, from: at, (context) {
      final c = PanelColors.of(context);
      return ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(8, 0, 8, 12), children: [
        const _SheetTitle('Mode'),
        for (final name in names)
          Pressable(
            onTap: () => Navigator.pop(context, name),
            scale: .99,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
              child: Row(children: [
                PanelGlyph(modes[name]!.$3, size: 21, color: c.ink),
                const SizedBox(width: 14),
                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(modes[name]!.$1, style: c.body.copyWith(fontWeight: FontWeight.w500, color: c.strong)), Text(modes[name]!.$2, style: c.secondary)])),
                if (name == current) PanelGlyph(PanelIcon.check, size: 18, color: c.ink),
              ]),
            ),
          ),
        if (current == 'bypassPermissions') Padding(padding: const EdgeInsets.fromLTRB(12, 6, 12, 0), child: Text('从这里切换到其他模式后，只能在电脑上切回 Bypass permissions。', style: c.meta)),
      ]);
    });
    if (picked != null && picked != current) await _change('mode', {'mode': picked});
  }

  Future<void> _pickModel(BuildContext at) => showPanelSheet<void>(
    context,
    from: at,
    (context) => ListenableBuilder(
      listenable: model,
      builder: (context, _) {
        final c = PanelColors.of(context), efforts = ((model.status['efforts'] as List?) ?? const []).cast<String>(), effort = model.status['effort'] as String?;
        return ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(8, 0, 8, 12), children: [
          const _SheetTitle('Model'),
          for (final entry in model.list('models'))
            Pressable(
              scale: .99,
              onTap: () => entry['current'] == true ? null : _change('model', {'model': entry['value']}),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                child: Row(children: [
                  Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(entry['name'] as String, style: c.body.copyWith(fontWeight: FontWeight.w500, color: c.strong)), if ((entry['description'] as String? ?? '').isNotEmpty) Text(entry['description'] as String, style: c.secondary)])),
                  if (entry['current'] == true) PanelGlyph(PanelIcon.check, size: 18, color: c.ink),
                ]),
              ),
            ),
          if (efforts.isNotEmpty) ...[
            Padding(padding: const EdgeInsets.fromLTRB(12, 14, 12, 8), child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [Text('Effort', style: c.body.copyWith(fontWeight: FontWeight.w500, color: c.strong)), Text(effortName(effort), style: c.secondary)])),
            Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: EffortSlider(levels: efforts, value: effort, onPick: (level) => _change('effort', {'effort': level}))),
          ],
        ]);
      },
    ),
  );

  Future<void> _showCommands(BuildContext at) async {
    final List<Json> commands;
    try {
      commands = await model.commands();
    } on LinkException catch (e) {
      return _tell(e.message);
    }
    if (!mounted) return;
    final picked = await showPanelSheet<Json>(context, from: at.mounted ? at : null, width: 420, (context) => _CommandList(commands));
    if (picked == null || !mounted) return;
    final name = picked['name'] as String, typed = widget.text.text.trim();
    // As in the panel, picking runs it. One that takes words waits for them.
    if (name == 'model' || name == 'effort') return _pickModel(at.mounted ? at : context);
    if (typed.isEmpty && (picked['hint'] as String? ?? '').isEmpty) {
      widget.text.text = '/$name';
      return _send();
    }
    final text = '/$name $typed';
    widget.text.value = TextEditingValue(text: text, selection: TextSelection.collapsed(offset: text.length));
    _focus.requestFocus();
  }
}

class _SheetTitle extends StatelessWidget {
  const _SheetTitle(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Padding(padding: const EdgeInsets.fromLTRB(12, 0, 12, 8), child: Text(text, style: PanelColors.of(context).body.copyWith(fontSize: pt(19), height: 1.3, fontWeight: FontWeight.w600, color: PanelColors.of(context).strong)));
}

/// A notch per level, with the thumb following the finger and settling on the
/// nearest one.
class EffortSlider extends StatefulWidget {
  const EffortSlider({super.key, required this.levels, required this.value, required this.onPick});
  final List<String> levels;
  final String? value;
  final ValueChanged<String> onPick;
  @override
  State<EffortSlider> createState() => _EffortSliderState();
}

class _EffortSliderState extends State<EffortSlider> {
  double? _drag;
  int get _index => widget.levels.indexOf(widget.value ?? '').clamp(0, widget.levels.length - 1);

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), last = widget.levels.length - 1;
    return LayoutBuilder(builder: (context, box) {
      const thumb = 26.0;
      final travel = box.maxWidth - thumb, at = _drag ?? (last == 0 ? 0 : _index / last);
      double fraction(double x) => ((x - thumb / 2) / travel).clamp(0, 1).toDouble();
      void settle(double value) {
        final level = widget.levels[(value * last).round()];
        HapticFeedback.selectionClick();
        setState(() => _drag = null);
        if (level != widget.value) widget.onPick(level);
      }

      return Semantics(
        slider: true,
        label: 'Effort',
        value: effortName(widget.value),
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTapUp: (d) => settle(fraction(d.localPosition.dx)),
          onHorizontalDragUpdate: (d) {
            final next = fraction(d.localPosition.dx);
            if ((next * last).round() != ((_drag ?? at) * last).round()) HapticFeedback.selectionClick();
            setState(() => _drag = next);
          },
          onHorizontalDragEnd: (_) => settle(_drag ?? at),
          child: SizedBox(
            height: 44,
            child: Stack(alignment: Alignment.centerLeft, children: [
              Container(height: 30, decoration: BoxDecoration(color: c.fillControl, borderRadius: BorderRadius.circular(15))),
              for (var i = 0; i <= last; i++) Positioned(left: thumb / 2 - 2 + (last == 0 ? 0 : travel * i / last), child: Container(width: 4, height: 4, decoration: BoxDecoration(color: c.quiet, shape: BoxShape.circle))),
              AnimatedPositioned(
                duration: _drag == null ? const Duration(milliseconds: 260) : Duration.zero,
                curve: easeOut,
                left: travel * at,
                child: Container(width: thumb, height: thumb, decoration: BoxDecoration(color: c.brand, shape: BoxShape.circle, boxShadow: const [BoxShadow(color: Color(0x33000000), blurRadius: 4, offset: Offset(0, 1))])),
              ),
            ]),
          ),
        ),
      );
    });
  }
}

class _CommandList extends StatefulWidget {
  const _CommandList(this.commands);
  final List<Json> commands;
  @override
  State<_CommandList> createState() => _CommandListState();
}

class _CommandListState extends State<_CommandList> {
  String _filter = '';
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), q = _filter.toLowerCase();
    final shown = widget.commands.where((x) => (x['name'] as String).toLowerCase().contains(q)).toList()..addAll(q.isEmpty ? const [] : widget.commands.where((x) => !(x['name'] as String).toLowerCase().contains(q) && (x['description'] as String).toLowerCase().contains(q)));
    // Claude's own commands come before skills, unless the panel is too old to tell them apart.
    final own = shown.where((x) => x['builtin'] == true).toList(), rest = shown.where((x) => x['builtin'] != true).toList(), told = own.isNotEmpty && rest.isNotEmpty;
    final rows = <Object>[if (told) 'Commands', ...own, if (told) 'Skills', ...rest];
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 8), child: TextField(autofocus: onMac, onChanged: (v) => setState(() => _filter = v), onSubmitted: onMac ? (_) => shown.isEmpty ? null : Navigator.pop(context, rows.whereType<Json>().first) : null, autocorrect: false, style: c.body, decoration: const InputDecoration(hintText: 'Filter commands…', isDense: true))),
        Flexible(
          child: ListView.builder(
            shrinkWrap: true,
            padding: const EdgeInsets.fromLTRB(8, 0, 8, 12),
            itemCount: rows.length + 1,
            itemBuilder: (context, i) {
              if (i == rows.length) return Padding(padding: const EdgeInsets.fromLTRB(12, 12, 12, 4), child: Text(shown.isEmpty ? '没有匹配的命令。' : '会打开窗口的命令，例如 /status、/memory、/permissions，只能在电脑上使用。', style: c.meta));
              if (rows[i] case final String title) return Padding(padding: const EdgeInsets.fromLTRB(12, 12, 12, 4), child: Text(title, style: c.secondary.copyWith(fontWeight: FontWeight.w600)));
              final command = rows[i] as Json, hint = command['hint'] as String? ?? '', description = command['description'] as String? ?? '';
              return Pressable(
                scale: .99,
                onTap: () => Navigator.pop(context, command),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text.rich(TextSpan(children: [TextSpan(text: '/${command['name']}', style: c.code.copyWith(fontWeight: FontWeight.w600, color: c.strong)), if (hint.isNotEmpty) TextSpan(text: '  $hint', style: c.meta)]), maxLines: 1, overflow: TextOverflow.ellipsis),
                    if (description.isNotEmpty) Text(description, style: c.secondary, maxLines: 2, overflow: TextOverflow.ellipsis),
                  ]),
                ),
              );
            },
          ),
        ),
      ]),
    );
  }
}

/// Prompts Claude has not taken yet, below the working line.
class QueuedMessages extends StatefulWidget {
  const QueuedMessages({super.key, required this.model, required this.onEdit});
  final SessionModel model;
  final ValueChanged<String> onEdit;
  @override
  State<QueuedMessages> createState() => _QueuedMessagesState();
}

class _QueuedMessagesState extends State<QueuedMessages> {
  final Map<String, String> _doing = {};

  Future<void> _run(Json entry, String word, String action, {bool edit = false}) async {
    final uuid = entry['uuid'] as String, messenger = ScaffoldMessenger.of(context);
    HapticFeedback.lightImpact();
    setState(() => _doing[uuid] = word);
    try {
      await widget.model.act(action, {'uuid': uuid});
      if (edit) widget.onEdit(entry['text'] as String);
    } on LinkException catch (e) {
      notify(messenger, e.message);
    } finally {
      if (mounted) setState(() => _doing.remove(uuid));
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), queue = [...widget.model.list('queue'), ...widget.model.sending.where((prompt) => prompt['queued'] == true)], usable = widget.model.status['queueActions'] == true && widget.model.canAct, asking = widget.model.list('permissions').isNotEmpty;
    return LiveColumn(children: [
      for (final (index, entry) in queue.indexed)
        UserBubble(
          key: ValueKey(entry['uuid']),
          item: entry,
          queued: true,
          actions: _doing[entry['uuid']] != null || !usable || entry['sending'] == true
              ? Padding(padding: const EdgeInsets.only(top: 3, right: 6, bottom: 5), child: Text(_doing[entry['uuid']] ?? (entry['sending'] == true ? 'Sending…' : 'Queued'), style: c.meta))
              : Row(mainAxisSize: MainAxisSize.min, children: [
                  GlyphButton(PanelIcon.trash, label: 'Remove from queue', size: 16, extent: 38, onTap: () => _run(entry, 'Removing…', 'take-back')),
                  if ((entry['images'] as int? ?? 0) == 0) GlyphButton(PanelIcon.edit, label: 'Edit', size: 16, extent: 38, onTap: () => _run(entry, 'Moving…', 'take-back', edit: true)),
                  if (index == queue.length - 1) GlyphButton(PanelIcon.arrowUp, label: queue.length > 1 ? 'Send all now' : 'Send now', size: 16, extent: 38, color: asking ? c.quiet.withValues(alpha: .4) : c.ink, onTap: asking ? null : () => _run(entry, 'Sending…', 'send-now')),
                ]),
        ),
    ]);
  }
}
