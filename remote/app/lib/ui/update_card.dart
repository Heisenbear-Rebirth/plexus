import 'package:flutter/material.dart';

import '../app_state.dart';
import '../updates.dart';
import 'motion.dart';
import 'theme.dart';
import 'widgets.dart';

/// On the list while a new version waits for something only the user can do.
class UpdateCard extends StatelessWidget {
  const UpdateCard({super.key, required this.app});
  final AppState app;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: app.updates,
    builder: (context, _) {
      final u = app.updates;
      return Presence(child: !u.waits ? null : onMac ? _desk(context, u) : _card(context, u));
    },
  );

  Widget _desk(BuildContext context, Updates u) {
    final c = PanelColors.of(context), quiet = TextButton.styleFrom(minimumSize: const Size(52, 32), foregroundColor: c.quiet);
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
      child: Container(
        padding: const EdgeInsets.fromLTRB(12, 10, 6, 4),
        decoration: BoxDecoration(color: c.plexus.withValues(alpha: .1), borderRadius: BorderRadius.circular(10)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('有新版本 Plexus ${u.version}', style: c.body.copyWith(fontWeight: FontWeight.w600, color: c.strong)),
          if (u.error ?? _onDesk(u) case final text?) Padding(
            padding: const EdgeInsets.only(top: 2, right: 6),
            child: Text(text, style: c.secondary.copyWith(color: u.error == null ? null : c.errorText)),
          ),
          if (u.busy) Padding(padding: const EdgeInsets.fromLTRB(0, 12, 6, 10), child: ProgressLine(value: u.stage == UpdateStage.installing ? 1 : u.percent / 100)) else Row(mainAxisAlignment: MainAxisAlignment.end, children: [
            TextButton(style: quiet, onPressed: app.updateLater, child: const Text('稍后')),
            TextButton(style: quiet.copyWith(foregroundColor: WidgetStatePropertyAll(c.plexus)), onPressed: u.now, child: Text(u.byHand ? '去下载' : '更新', style: const TextStyle(fontWeight: FontWeight.w600))),
          ]),
        ]),
      ),
    );
  }

  static String? _onDesk(Updates u) => u.byHand ? null : switch (u.stage) {
    UpdateStage.downloading => '正在下载 ${u.percent}%',
    UpdateStage.installing => '正在安装，Plexus 会重新打开。',
    _ => '${u.size}，从你的电脑下载。装好后 Plexus 会重新打开，系统会问一次钥匙串。',
  };

  Widget _card(BuildContext context, Updates u) {
    final c = PanelColors.of(context), quiet = TextButton.styleFrom(minimumSize: const Size(64, 48), foregroundColor: c.quiet), allowed = u.own!.allowed;
    final detail = u.error ?? switch (u.stage) {
      UpdateStage.available => '${u.size}，从你的电脑下载。',
      UpdateStage.downloading => '正在下载 ${u.percent}%',
      UpdateStage.installing => '正在安装，应用会关闭几秒。',
      _ => allowed ? '已下载。安装时应用会关闭几秒。' : '已下载。先允许 Plexus 安装应用，之后的更新会自动完成。',
    };
    return Padding(
      padding: const EdgeInsets.fromLTRB(gutter, 16, gutter, 0),
      child: Container(
        padding: const EdgeInsets.fromLTRB(18, 16, 10, 6),
        decoration: BoxDecoration(color: c.plexus.withValues(alpha: .1), borderRadius: BorderRadius.circular(16)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(u.stage == UpdateStage.available || u.stage == UpdateStage.downloading ? '有新版本 Plexus ${u.version}' : 'Plexus ${u.version} 可以安装了', style: c.body.copyWith(fontSize: pt(16), fontWeight: FontWeight.w600, color: c.strong)),
          const SizedBox(height: 2),
          Padding(padding: const EdgeInsets.only(right: 8), child: Text(detail, style: c.body.copyWith(color: u.error == null ? c.ink : c.errorText, fontFeatures: const [FontFeature.tabularFigures()]))),
          if (u.busy)
            Padding(padding: const EdgeInsets.fromLTRB(0, 14, 8, 14), child: ProgressLine(value: u.stage == UpdateStage.installing ? 1 : u.percent / 100))
          else
            Row(mainAxisAlignment: MainAxisAlignment.end, children: [
              TextButton(style: quiet, onPressed: app.updateLater, child: const Text('稍后')),
              TextButton(
                style: quiet.copyWith(foregroundColor: WidgetStatePropertyAll(c.plexus)),
                onPressed: u.now,
                child: Text(u.stage == UpdateStage.available ? '下载并安装' : allowed ? '安装' : '去允许', style: const TextStyle(fontWeight: FontWeight.w600)),
              ),
            ]),
        ]),
      ),
    );
  }
}

/// How far something is, as a line that fills up.
class ProgressLine extends StatelessWidget {
  const ProgressLine({super.key, required this.value});
  final double value;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    return Container(
      height: 4,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(color: c.fillHover, borderRadius: BorderRadius.circular(2)),
      child: TweenAnimationBuilder(
        tween: Tween(end: value),
        duration: const Duration(milliseconds: 240),
        curve: easeOut,
        builder: (_, value, _) => FractionallySizedBox(alignment: Alignment.centerLeft, widthFactor: value.clamp(0, 1), child: ColoredBox(color: c.plexus)),
      ),
    );
  }
}

/// The settings' own group about updates.
class UpdateSettings extends StatelessWidget {
  const UpdateSettings({super.key, required this.app});
  final AppState app;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: app.updates,
    builder: (context, _) {
      final u = app.updates, own = u.own, c = PanelColors.of(context);
      if (app.phoneStatus?.version case final version? when onMac) {
        final action = u.busy || u.stage == UpdateStage.none ? null : u.byHand ? '去下载' : '更新';
        return Group(title: '软件更新', children: [
          GroupRow(
            title: 'Plexus $version',
            detail: u.error ?? switch (u.stage) {
              UpdateStage.none => '有新版本时在列表上方提示，你点“更新”才会下载和安装',
              UpdateStage.downloading => '正在下载 ${u.version}，${u.percent}%',
              UpdateStage.installing => '正在安装 ${u.version}',
              _ => u.byHand ? '有新版本 ${u.version}，下载后替换“应用程序”里的 Plexus' : '有新版本 ${u.version}，${u.size}',
            },
            chevron: action == null && !u.busy,
            onTap: action == null && !u.busy ? () => app.phone.openSettings('releases') : null,
            trailing: action == null ? null : TextButton(onPressed: u.now, child: Text(action, style: TextStyle(color: c.plexus, fontWeight: FontWeight.w600))),
          ),
        ]);
      }
      if (own == null) return const SizedBox.shrink();
      final (String text, String? action) = switch (u.stage) {
        UpdateStage.none => (u.supported == true ? '已是最新' : u.supported == false ? '电脑上的 Plexus 版本较旧，更新后才能提供新版应用' : '连上电脑后检查', null),
        UpdateStage.available => ('有新版本 ${u.version}，${u.size}', '更新'),
        UpdateStage.downloading => ('正在下载 ${u.version}，${u.percent}%', null),
        UpdateStage.ready => ('${u.version} 已下载', '安装'),
        UpdateStage.installing => ('正在安装 ${u.version}', null),
      };
      return Group(title: '软件更新', children: [
        GroupRow(title: 'Plexus ${own.version}', detail: u.error ?? text, trailing: action == null ? null : TextButton(onPressed: u.now, child: Text(action, style: TextStyle(color: c.plexus, fontWeight: FontWeight.w600)))),
        GroupRow(title: '自动更新', detail: '连着 Wi‑Fi 时从电脑下载，不用应用时安装', onTap: () => app.setAutoUpdate(!u.auto), trailing: Toggle(value: u.auto, onChanged: app.setAutoUpdate)),
        if (u.auto && !own.allowed) GroupRow(title: '还不能自动安装', detail: '点这里，允许 Plexus 安装应用', color: c.warning, chevron: true, onTap: () => app.phone.openSettings('install')),
      ]);
    },
  );
}
