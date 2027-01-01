import 'package:flutter/material.dart';

import '../app_state.dart';
import '../link/computer_link.dart';
import '../session_model.dart';
import 'icons.dart';
import 'theme.dart';
import 'widgets.dart';

/// Above the message box while something of Plexus itself waits for the user.
class MaintenanceBanner extends StatelessWidget {
  const MaintenanceBanner({super.key, required this.text, required this.onTap});
  final String text;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
      child: Pressable(
        onTap: onTap,
        radius: 12,
        child: Container(
          padding: const EdgeInsets.fromLTRB(14, 12, 10, 12),
          decoration: BoxDecoration(color: c.attention.withValues(alpha: .13), borderRadius: BorderRadius.circular(12)),
          child: Row(children: [
            Container(width: 8, height: 8, decoration: BoxDecoration(color: c.attention, shape: BoxShape.circle)),
            const SizedBox(width: 10),
            Expanded(child: Text(text, style: c.body.copyWith(height: 1.35, color: c.strong))),
            Text('处理', style: c.body.copyWith(height: 1.35, fontWeight: FontWeight.w600, color: c.attention)),
            const SizedBox(width: 2),
            PanelGlyph(PanelIcon.caretRight, size: 14, color: c.attention),
          ]),
        ),
      ),
    );
  }
}

/// How far a maintenance is, and what the user can decide about it: the same
/// words and choices as on its card on the computer.
class CycleCard extends StatelessWidget {
  const CycleCard({super.key, required this.cycle, required this.busy, required this.online, required this.onAct, required this.onStop});
  final Json cycle;
  final bool busy, online;
  final ValueChanged<String> onAct;
  final VoidCallback onStop;

  Future<void> _choose(BuildContext context, String action) async {
    if (action.startsWith('cancel-') && !await confirm(context, title: '结束这次维护？', detail: action == 'cancel-release' ? '停止后续整理，并发送等待中的消息。' : '停止后续整理。现在等待中的消息先不发送，留在这里由你发送或忽略；之后的新消息照常发送。', action: '结束维护')) return;
    onAct(action);
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), waits = cycle['waits'] == true, primary = (cycle['primary'] as Map?)?.cast<String, dynamic>(), stages = ((cycle['stages'] as List?) ?? const []).cast<String>(), at = cycle['index'] as int? ?? 0;
    final description = cycle['description'] as String?, hint = cycle['hint'] as String?, more = ((cycle['more'] as List?) ?? const []).cast<Json>(), ready = online && !busy;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(24, 0, 24, 18),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(cycle['title'] as String, style: c.body.copyWith(fontSize: pt(17), height: 1.35, fontWeight: FontWeight.w600, color: waits ? c.attention : c.strong)),
          if (description != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text(description, style: c.body)),
          if (hint != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(hint, style: c.secondary)),
          if (stages.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 16),
              child: Semantics(
                label: '第 ${at + 1} 步，共 ${stages.length} 步：${stages[at]}',
                excludeSemantics: true,
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  for (final (index, stage) in stages.indexed) ...[
                    if (index > 0) const SizedBox(width: 6),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        AnimatedContainer(duration: const Duration(milliseconds: 240), curve: easeOut, height: 4, decoration: BoxDecoration(color: index < at ? c.plexus : index == at ? (waits ? c.attention : c.plexus.withValues(alpha: .5)) : c.fillHover, borderRadius: BorderRadius.circular(2))),
                        const SizedBox(height: 6),
                        Text(stage, style: c.meta.copyWith(color: index == at ? c.ink : c.quiet, fontWeight: index == at ? FontWeight.w600 : null)),
                      ]),
                    ),
                  ],
                ]),
              ),
            ),
        ]),
      ),
      if (primary != null)
        Padding(padding: const EdgeInsets.symmetric(horizontal: gutter), child: PrimaryButton(primary['label'] as String, busy: busy, onTap: ready && primary['disabled'] != true ? () => _choose(context, primary['action'] as String) : null))
      else if (!waits)
        Padding(padding: const EdgeInsets.symmetric(horizontal: gutter), child: OutlinedButton(style: OutlinedButton.styleFrom(minimumSize: Size.fromHeight(hit(52)), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14))), onPressed: ready ? onStop : null, child: const Text('停止整理'))),
      if (waits && more.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 16), child: Group(children: [for (final choice in more) GroupRow(title: choice['label'] as String, onTap: ready ? () => _choose(context, choice['action'] as String) : null)])),
    ]);
  }
}

/// Plexus was restarted while something was under way. It goes on only if the
/// user says so.
Future<void> askToContinue(BuildContext context, AppState app, List<Json> items) async {
  final messenger = ScaffoldMessenger.of(context), one = items.length == 1 ? items.first : null;
  final action = await showPanelSheet<String>(context, (context) {
    final c = PanelColors.of(context);
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(24, 0, 24, 16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(one == null ? '接续这 ${items.length} 个会话？' : '接续“${one['name']}”？', style: c.body.copyWith(fontSize: pt(19), height: 1.35, fontWeight: FontWeight.w600, color: c.strong)),
        const SizedBox(height: 6),
        Text('Plexus 重启前，${one == null ? '它们还有工作没做完' : '它还有工作没做完：${one['work']}'}。确认后会先核对连接和额度，再接着做。', style: c.body.copyWith(color: c.quiet)),
        const SizedBox(height: 20),
        PrimaryButton('接续', onTap: () => Navigator.pop(context, 'approve')),
        const SizedBox(height: 8),
        TextButton(style: TextButton.styleFrom(minimumSize: Size.fromHeight(hit(48)), foregroundColor: c.ink), onPressed: () => Navigator.pop(context, 'defer'), child: const Text('稍后')),
        TextButton(style: TextButton.styleFrom(minimumSize: Size.fromHeight(hit(48)), foregroundColor: c.errorText), onPressed: () => Navigator.pop(context, 'end'), child: const Text('不再接续')),
      ]),
    );
  });
  if (action == null || !context.mounted) return;
  if (action == 'end' && !await confirm(context, title: '不再接续？', detail: '停下的上下文维护会结束，因额度中断的任务不再自动继续，之后启动也不再询问。会话和聊天记录不受影响；等待中的消息照常发送。', action: '不再接续', danger: true)) return;
  try {
    await app.decideRestart(items, action);
    if (action == 'approve') notify(messenger, '已确认，核对连接和额度后接续');
  } on LinkException catch (e) {
    notify(messenger, e.message);
  }
}
