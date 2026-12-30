import 'package:flutter/material.dart';

import '../app_state.dart';
import '../link/pairing.dart';
import 'lock_gate.dart';
import 'theme.dart';
import 'widgets.dart';

class SettingsPage extends StatelessWidget {
  const SettingsPage({super.key, required this.app, required this.onScan});
  final AppState app;
  final Future<void> Function() onScan;

  Future<void> _remove(BuildContext context, Computer computer) async {
    if (await confirm(context, title: '断开“${computer.name}”？', detail: '这台手机不再连接它，之后需要重新扫码。电脑上的配对记录请在电脑的远程控制里移除。', action: '断开', danger: true)) await app.removeComputer(computer);
  }

  Future<void> _logout(BuildContext context) async {
    final navigator = Navigator.of(context);
    if (!await confirm(context, title: '退出登录？', detail: '会清除这台手机上的登录和配对信息，之后需要重新登录并扫码。', action: '退出登录', danger: true)) return;
    navigator.popUntil((route) => route.isFirst);
    await app.logout();
  }

  Future<void> _setLock(BuildContext context, bool on) async {
    // Turning it off needs the same proof as opening the app.
    if (!on && !await unlock('关闭应用锁')) return;
    await app.setLock(on);
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: app,
    builder: (context, _) {
      final c = PanelColors.of(context);
      return Scaffold(
        appBar: AppBar(title: const Text('设置')),
        body: ListView(padding: EdgeInsets.only(bottom: 32 + MediaQuery.paddingOf(context).bottom), children: [
          Group(title: '电脑', note: '手机丢失时，请在电脑的“设置 → 远程控制”里移除它。', children: [
            for (final computer in app.computers) GroupRow(title: computer.name, detail: computer.id == app.computer?.id ? '当前使用' : null, trailing: TextButton(onPressed: () => _remove(context, computer), child: Text('断开', style: TextStyle(color: c.errorText)))),
            GroupRow(title: '配对另一台电脑', color: c.link, onTap: () { Navigator.of(context).pop(); onScan(); }),
          ]),
          Group(title: '安全', children: [GroupRow(title: '应用锁', detail: '打开应用时验证指纹、面容或锁屏密码', trailing: Switch.adaptive(value: app.lock, activeTrackColor: c.brand, onChanged: (on) => _setLock(context, on)))]),
          Group(title: '外观', children: [for (final (mode, label) in const [(ThemeMode.system, '跟随系统'), (ThemeMode.light, '浅色'), (ThemeMode.dark, '深色')]) GroupRow(title: label, onTap: () => app.setTheme(mode), trailing: AnimatedOpacity(duration: const Duration(milliseconds: 140), opacity: app.theme == mode ? 1 : 0, child: Icon(Icons.check_rounded, size: 20, color: c.brand)))]),
          Group(title: '账号', children: [
            GroupRow(title: app.username ?? '', detail: app.relay?.host),
            GroupRow(title: '退出登录', color: c.errorText, onTap: () => _logout(context)),
          ]),
        ]),
      );
    },
  );
}
