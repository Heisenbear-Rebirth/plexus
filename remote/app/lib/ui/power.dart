import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../app_state.dart';
import '../link/computer_link.dart';
import '../session_model.dart';
import 'desk.dart';
import 'motion.dart';
import 'programs_page.dart';
import 'theme.dart';
import 'widgets.dart';

/// On the list while the computer is about to go off, waits to do so, or could not.
class PowerCard extends StatelessWidget {
  const PowerCard({super.key, required this.app});
  final AppState app;

  @override
  Widget build(BuildContext context) {
    final power = app.power, online = app.link?.state == LinkState.online;
    if (power == null || (power['phase'] == 'off' && power['result'] == null && power['afterWork'] != true)) return const Presence(child: null);
    final c = PanelColors.of(context), phase = power['phase'] as String, view = power['view'] as Json, failed = power['result'] != null, waits = phase == 'off' && !failed;
    final tone = waits ? c.plexus : c.attention, asking = phase == 'asking';
    return Presence(
      child: Padding(
        padding: onMac ? const EdgeInsets.fromLTRB(12, 10, 12, 0) : const EdgeInsets.fromLTRB(gutter, 16, gutter, 0),
        child: Container(
          padding: onMac ? const EdgeInsets.fromLTRB(12, 9, 6, 9) : const EdgeInsets.fromLTRB(18, 14, 10, 14),
          decoration: BoxDecoration(color: tone.withValues(alpha: .12), borderRadius: BorderRadius.circular(onMac ? 10 : 16)),
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                asking ? Countdown(power: power, builder: (left) => _title(c, '电脑将在 $left 秒后关机')) : _title(c, view['title'] as String),
                const SizedBox(height: 2),
                Text(view['detail'] as String, style: c.body.copyWith(height: 1.45, color: c.ink)),
              ]),
            ),
            const SizedBox(width: 6),
            if (phase != 'leaving')
              TextButton(
                style: TextButton.styleFrom(minimumSize: Size(onMac ? 52 : 64, hit(48)), foregroundColor: tone),
                onPressed: online ? () => actOnPower(context, app, {'action': failed ? 'dismiss' : 'cancel'}) : null,
                child: Text(failed ? '知道了' : waits ? '取消' : '不关机', style: const TextStyle(fontWeight: FontWeight.w600)),
              ),
          ]),
        ),
      ),
    );
  }

  Widget _title(PanelColors c, String text) => Text(text, style: c.body.copyWith(fontSize: pt(16), height: 1.4, fontWeight: FontWeight.w600, color: c.strong, fontFeatures: const [FontFeature.tabularFigures()]));
}

/// The seconds that are left, counted here from what the computer said last.
class Countdown extends StatefulWidget {
  const Countdown({super.key, required this.power, required this.builder});
  final Json power;
  final Widget Function(int left) builder;
  @override
  State<Countdown> createState() => _CountdownState();
}

class _CountdownState extends State<Countdown> {
  final Stopwatch _since = Stopwatch();
  Timer? _tick;

  void _start() {
    _since
      ..reset()
      ..start();
  }

  @override
  void initState() {
    super.initState();
    _start();
    _tick = Timer.periodic(const Duration(milliseconds: 250), (_) => setState(() {}));
  }

  @override
  void didUpdateWidget(Countdown old) {
    super.didUpdateWidget(old);
    if (!identical(old.power, widget.power)) _start();
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.builder(math.max(0, (((widget.power['left'] as num? ?? 0) - _since.elapsedMilliseconds) / 1000).ceil()));
}

Future<void> actOnPower(BuildContext context, AppState app, Json input) async {
  final messenger = ScaffoldMessenger.of(context);
  try {
    await app.shutdown(input);
  } on LinkException catch (e) {
    notify(messenger, e.message);
  }
}

/// Turning the computer off: now, or once all work is done.
class PowerSheet extends StatelessWidget {
  const PowerSheet({super.key, required this.app});
  final AppState app;

  Future<void> _now(BuildContext context, List<Json> busy) async {
    final navigator = Navigator.of(context), names = busy.take(3).map((s) => '“${s['name']}”').join('、');
    final detail = '${busy.isEmpty ? '' : '$names${busy.length > 3 ? ' 等 ${busy.length} 个会话' : ''}还没有完成工作，关机会中断${busy.length == 1 ? '它' : '它们'}。'}电脑上会先提示 60 秒，期间在电脑或这里都能取消。';
    if (!await confirm(context, title: '关闭“${app.computer?.name ?? '电脑'}”？', detail: detail, action: '关机', danger: true) || !context.mounted) return;
    await actOnPower(context, app, {'action': 'now'});
    navigator.pop();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: app,
    builder: (context, _) {
      final c = PanelColors.of(context), power = app.power, online = app.link?.state == LinkState.online, ready = online && power?['available'] == true, armed = power?['afterWork'] == true, off = power?['phase'] == 'off';
      final busy = [for (final s in app.sessions ?? const <Json>[]) if (const {'working', 'waiting', 'limited'}.contains(s['state'])) s];
      void arm(bool on) => actOnPower(context, app, {'action': 'after-work', 'enabled': on});
      return ListView(shrinkWrap: true, padding: const EdgeInsets.only(bottom: 16), children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(24, 0, 24, 16),
          child: Text('关闭“${app.computer?.name ?? '电脑'}”', style: c.body.copyWith(fontSize: pt(19), height: 1.35, fontWeight: FontWeight.w600, color: c.strong)),
        ),
        Group(
          note: power == null
              ? '电脑上的 Plexus 版本较旧，更新后才能从这里关机。'
              : power['available'] != true
              ? '电脑上的 Plexus 桌面应用没有运行，无法显示关机提示，所以不能关机。'
              : '关机前会像点关闭按钮那样关闭所有打开的程序，不强制结束。有程序没关掉就不关机，并在这里告诉你。',
          children: [
            GroupRow(
              title: '任务全部结束后关机',
              detail: armed && off ? (power!['view'] as Json)['detail'] as String : '所有会话都完成后执行，只执行一次',
              onTap: ready || online && armed ? () => arm(!armed) : null,
              trailing: Toggle(value: armed, onChanged: ready || online && armed ? arm : null),
            ),
            if (off || power == null) GroupRow(title: '现在关机', color: ready ? c.errorText : c.quiet, onTap: ready ? () => _now(context, busy) : null) else GroupRow(title: '不关机了', color: c.plexus, onTap: online && power['phase'] != 'leaving' ? () => actOnPower(context, app, {'action': 'cancel'}) : null),
          ],
        ),
        const SizedBox(height: 16),
        Group(children: [
          GroupRow(
            title: '电脑上的程序',
            detail: '选择关机前先退出哪些托盘程序',
            chevron: true,
            onTap: online ? () => openPage<void>(context, ProgramsPage(link: app.link!)) : null,
          ),
        ]),
      ]);
    },
  );
}
