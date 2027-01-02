import 'package:flutter/material.dart';

import '../app_state.dart';
import '../link/computer_link.dart';
import '../session_model.dart';
import 'desk.dart';
import 'icons.dart';
import 'mail_page.dart';
import 'maintenance.dart';
import 'motion.dart';
import 'programs_page.dart';
import 'theme.dart';
import 'thresholds.dart';
import 'widgets.dart';

/// Plexus's own view of the session: how full its context is, and compacting.
class PlexusSheet extends StatefulWidget {
  const PlexusSheet({super.key, required this.model, this.app, this.name = ''});
  final SessionModel model;
  final AppState? app;
  final String name;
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

  /// The window goes with everything in it; a single tab cannot be closed from outside.
  Future<void> _closeWindow() async {
    final link = widget.model.link;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final windows = ((await readPrograms(link))['windows'] as List).cast<Json>().where((w) => ((w['sessions'] as List?) ?? const []).any((s) => (s as Map)['id'] == widget.model.id)).toList();
      if (windows.length != 1) throw const LinkException('认不出它在哪个窗口里。请到“关机 → 电脑上的程序”里选择。');
      if (!mounted) return;
      final left = await closeWindows(context, link, windows);
      if (!mounted || left == null) return;
      if (left.isEmpty) return Navigator.of(context).pop();
      _error = left;
    } on LinkException catch (e) {
      _error = e.message;
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _held(String action, int count) async {
    final send = action == 'send';
    if (await confirm(context, title: send ? '发送保留的消息？' : '忽略保留的消息？', detail: send ? '$count 条消息会按原来的顺序发给这个会话。' : '$count 条消息不会再发送。', action: send ? '全部发送' : '全部忽略')) await _run('held', {'action': action, 'count': count});
  }

  static String? _level(Json s, double percent) {
    final own = (s['thresholds'] as Map?)?.cast<String, dynamic>();
    return percent >= (own?['hard'] as num? ?? s['threshold'] as num? ?? 80) ? 'high' : percent >= (own?['soft'] as num? ?? 101) ? 'warm' : null;
  }

  static String _count(num n) => n >= 1000000 ? '${(n / 1000000).toStringAsFixed(2)}M' : '${(n / 1000).round()}k';

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([widget.model, widget.app]),
    builder: (context, _) {
      final c = PanelColors.of(context), s = widget.model.status, usage = (s['context'] as Map?)?.cast<String, dynamic>(), cycle = (s['cycle'] as Map?)?.cast<String, dynamic>(), waiting = s['waitingMessages'] as int? ?? 0, background = s['backgroundTasks'] as int? ?? 0, held = s['heldMessages'] as int? ?? 0, restart = widget.app?.restartOf(widget.model.id);
      final percent = (usage?['windowPercent'] as num?)?.toDouble(), online = widget.model.link.state == LinkState.online && s['connected'] == true;
      return ListView(shrinkWrap: true, padding: const EdgeInsets.only(bottom: 16), children: [
        Padding(
          padding: onMac ? const EdgeInsets.fromLTRB(20, 0, 20, 16) : const EdgeInsets.fromLTRB(24, 4, 24, 20),
          child: Row(children: [
            SizedBox.square(
              dimension: onMac ? 68 : 84,
              child: Stack(alignment: Alignment.center, children: [
                LevelRing(size: onMac ? 68 : 84, from: 0, percent: percent ?? 0, color: c.level(_level(s, percent ?? 0)), track: c.ink.withValues(alpha: .12), duration: const Duration(milliseconds: 700)),
                Text(percent == null ? '—' : '${percent.round()}%', style: c.body.copyWith(fontSize: pt(19), fontWeight: FontWeight.w600, color: c.strong, letterSpacing: -.3)),
              ]),
            ),
            const SizedBox(width: 20),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('上下文', style: c.body.copyWith(fontSize: pt(19), height: 1.3, fontWeight: FontWeight.w600, color: c.strong)),
                const SizedBox(height: 2),
                Text(usage == null ? '会话打开并回复一次后显示用量。' : '已用 ${_count(usage['used'] as num)}，共 ${_count(usage['window'] as num)} tokens', style: c.secondary),
              ]),
            ),
          ]),
        ),
        // After a restart nothing goes on before the user agrees, so that comes first.
        Unfold(
          child: restart != null
              ? Padding(
                  padding: const EdgeInsets.fromLTRB(24, 0, 24, 0),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    Text('重启后等你确认', style: c.body.copyWith(fontSize: pt(17), height: 1.35, fontWeight: FontWeight.w600, color: c.attention)),
                    Padding(padding: const EdgeInsets.only(top: 4, bottom: 16), child: Text('${restart['work']}。确认前不会继续，也不会收到排队的消息。', style: c.body)),
                    PrimaryButton('选择是否接续', busy: _busy, onTap: online ? () => askToContinue(context, widget.app!, [restart]) : null),
                  ]),
                )
              : cycle != null
              ? CycleCard(cycle: cycle, busy: _busy, online: widget.model.link.state == LinkState.online, onAct: (action) => _run('maintenance', {'cycle': cycle['id'], 'action': action}), onStop: () => _run('stop-compact'))
              : Padding(padding: const EdgeInsets.symmetric(horizontal: gutter), child: PrimaryButton('立即整理上下文', busy: _busy, onTap: online ? () => _run('compact') : null)),
        ),
        if (_error == null) const SizedBox(height: 16) else Padding(padding: const EdgeInsets.fromLTRB(28, 10, 28, 12), child: Text(_error!, style: c.secondary.copyWith(color: c.errorText))),
        Presence(
          child: held == 0
              ? null
              : Padding(
                  padding: const EdgeInsets.only(bottom: 16),
                  child: Group(note: '新消息不受影响，照常发送。', children: [
                    GroupRow(title: '$held 条消息被保留，没有发送', color: c.attention),
                    GroupRow(title: '全部发送', detail: '按原来的顺序发给这个会话', onTap: _busy ? null : () => _held('send', held)),
                    GroupRow(title: '全部忽略', detail: '不再发送，仍留在通信记录里', onTap: _busy ? null : () => _held('discard', held)),
                  ]),
                ),
        ),
        Group(
          note: background > 0 ? '有 $background 个后台任务在运行，结束后才能整理。' : '整理前会先让 Claude 写好交接，整理后自动接着工作。',
          children: [
            GroupRow(title: '自动管理', detail: '保存进度、整理上下文并接续任务', onTap: _busy || !online ? null : () => _run('auto-compact', {'enabled': s['autoCompact'] != true}), trailing: Toggle(value: s['autoCompact'] == true, onChanged: _busy || !online ? null : (on) => _run('auto-compact', {'enabled': on}))),
            if ((s['thresholds'] as Map?)?.cast<String, dynamic>() case final thresholds?) ThresholdSettings(thresholds: thresholds, percent: percent, automatic: s['autoCompact'] == true, online: widget.model.link.state == LinkState.online, onSave: (next) => widget.model.plexus('thresholds', next)),
          ],
        ),
        const SizedBox(height: 16),
        Group(
          children: [
            GroupRow(title: '通信记录', detail: '这个会话与其他会话互发的消息', chevron: true, onTap: () => openPage<void>(context, MailPage(link: widget.model.link, session: widget.model.id, name: widget.name), above: true)),
            if (waiting > held) GroupRow(title: '等待送达的消息', trailing: Text('${waiting - held}', style: c.body.copyWith(color: c.quiet))),
            if (s['mode'] == 'live') GroupRow(title: '关闭它的 VS Code 窗口', detail: '之后可以再从这里打开', color: c.errorText, onTap: _busy || !online ? null : _closeWindow),
          ],
        ),
      ]);
    },
  );
}
