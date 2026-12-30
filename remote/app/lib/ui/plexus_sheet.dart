import 'package:flutter/material.dart';

import '../link/computer_link.dart';
import '../session_model.dart';
import 'icons.dart';
import 'theme.dart';
import 'widgets.dart';

/// Plexus's own view of the session: how full its context is, and compacting.
class PlexusSheet extends StatefulWidget {
  const PlexusSheet({super.key, required this.model});
  final SessionModel model;
  @override
  State<PlexusSheet> createState() => _PlexusSheetState();
}

class _PlexusSheetState extends State<PlexusSheet> {
  bool _busy = false;
  String? _error;

  Future<void> _run(String op, [Map<String, Object?> input = const {}]) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.model.plexus(op, input);
    } on LinkException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  static String _count(num n) => n >= 1000000 ? '${(n / 1000000).toStringAsFixed(2)}M' : '${(n / 1000).round()}k';

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.model,
    builder: (context, _) {
      final c = PanelColors.of(context), s = widget.model.status, usage = (s['context'] as Map?)?.cast<String, dynamic>(), cycle = (s['cycle'] as Map?)?.cast<String, dynamic>(), waiting = s['waitingMessages'] as int? ?? 0, background = s['backgroundTasks'] as int? ?? 0;
      final percent = (usage?['windowPercent'] as num?)?.toDouble(), online = widget.model.link.state == LinkState.online && s['connected'] == true;
      return ListView(shrinkWrap: true, padding: const EdgeInsets.only(bottom: 16), children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(24, 4, 24, 20),
          child: Row(children: [
            SizedBox.square(
              dimension: 84,
              child: Stack(alignment: Alignment.center, children: [
                TweenAnimationBuilder(tween: Tween(begin: 0.0, end: percent ?? 0), duration: const Duration(milliseconds: 700), curve: easeOut, builder: (_, value, _) => ContextRing(size: 84, percent: value, color: (percent ?? 0) >= (s['threshold'] as num? ?? 80) ? c.attention : c.plexus, track: c.ink.withValues(alpha: .12))),
                Text(percent == null ? '—' : '${percent.round()}%', style: c.body.copyWith(fontSize: 19, fontWeight: FontWeight.w600, color: c.strong, letterSpacing: -.3)),
              ]),
            ),
            const SizedBox(width: 20),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('上下文', style: c.body.copyWith(fontSize: 19, height: 1.3, fontWeight: FontWeight.w600, color: c.strong)),
                const SizedBox(height: 2),
                Text(usage == null ? '会话打开并回复一次后显示用量。' : '已用 ${_count(usage['used'] as num)}，共 ${_count(usage['window'] as num)} tokens', style: c.secondary),
                if (cycle != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(cycle['title'] as String, style: c.secondary.copyWith(color: c.plexus, fontWeight: FontWeight.w500))),
              ]),
            ),
          ]),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: gutter),
          child: cycle == null
              ? PrimaryButton('立即整理上下文', busy: _busy, onTap: online ? () => _run('compact') : null)
              : OutlinedButton(style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(52), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14))), onPressed: _busy ? null : () => _run('stop-compact'), child: const Text('停止整理')),
        ),
        if (_error == null) const SizedBox(height: 16) else Padding(padding: const EdgeInsets.fromLTRB(28, 10, 28, 12), child: Text(_error!, style: c.secondary.copyWith(color: c.errorText))),
        Group(
          note: background > 0 ? '有 $background 个后台任务在运行，结束后才能整理。' : '整理前会先让 Claude 写好交接，整理后自动接着工作。',
          children: [
            GroupRow(title: '自动管理', detail: '保存进度、整理上下文并接续任务', onTap: _busy || !online ? null : () => _run('auto-compact', {'enabled': s['autoCompact'] != true}), trailing: Switch(value: s['autoCompact'] == true, onChanged: _busy || !online ? null : (on) => _run('auto-compact', {'enabled': on}))),
            if (waiting > 0) GroupRow(title: '等待送达的消息', trailing: Text('$waiting', style: c.body.copyWith(color: c.quiet))),
          ],
        ),
      ]);
    },
  );
}
