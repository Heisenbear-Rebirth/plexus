import 'package:flutter/material.dart';

import '../app_state.dart';
import '../link/pairing.dart';
import 'desk.dart';
import 'lock_gate.dart';
import 'password_page.dart';
import 'text_size.dart';
import 'theme.dart';
import 'traffic_page.dart';
import 'update_card.dart';
import 'widgets.dart';

class SettingsPage extends StatelessWidget {
  const SettingsPage({super.key, required this.app, required this.onScan});
  final AppState app;
  final Future<void> Function() onScan;

  Future<void> _remove(BuildContext context, Computer computer) async {
    if (await confirm(context, title: '断开“${computer.name}”？', detail: '$device不再连接它，之后需要重新${onMac ? '配对' : '扫码'}。电脑上的配对记录请在电脑的远程控制里移除。', action: '断开', danger: true)) await app.removeComputer(computer);
  }

  Future<void> _logout(BuildContext context) async {
    final navigator = Navigator.of(context);
    if (!await confirm(context, title: '退出登录？', detail: '会清除$device上的登录和配对信息，之后需要重新登录并${onMac ? '配对' : '扫码'}。', action: '退出登录', danger: true)) return;
    navigator.popUntil((route) => route.isFirst);
    await app.logout();
  }

  Future<void> _setLock(BuildContext context, bool on) async {
    // Turning it off needs the same proof as opening the app.
    if (!on && !await unlock('关闭应用锁')) return;
    await app.setLock(on);
  }

  Future<void> _setNotify(BuildContext context, bool on) async {
    final messenger = ScaffoldMessenger.of(context);
    if (await hinted(messenger, app.setNotify(on))) return;
    // Android stops asking after a refusal; only its settings can undo that.
    messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(width: onMac ? 360 : null, content: const Text('系统没有允许通知'), action: SnackBarAction(label: '去设置', onPressed: () => app.phone.openSettings('notifications'))));
  }

  Future<void> _setIsland(bool on) async {
    await app.phone.setIsland(on);
    await app.refreshPhone();
  }

  Future<void> _setLogin(bool on) async {
    await app.phone.setLogin(on);
    await app.refreshPhone();
  }

  Future<void> _setMenubar(bool on) async {
    await app.phone.setMenubar(on);
    await app.refreshPhone();
  }

  void _try(BuildContext context) {
    app.phone.tryPop();
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(width: onMac ? 360 : null, content: Text(onMac ? '3 秒后弹出' : '3 秒后弹出，现在可以回到桌面')));
  }

  Group _notices(PanelColors c) {
    final phone = app.phoneStatus, on = app.notify, island = phone?.island, own = island == true && phone?.overlay == true;
    GroupRow fix(String title, String detail, String page) => GroupRow(title: title, detail: detail, color: c.warning, chevron: true, onTap: () => app.phone.openSettings(page));
    if (onMac) {
      return Group(title: '通知', note: on ? '关掉窗口后也会收到：应用留在程序坞，要退出时按 ⌘Q。' : null, children: [
        Builder(builder: (context) => GroupRow(title: '接收通知', onTap: () => _setNotify(context, !on), detail: app.noticesUnsupported ? '电脑上的 Plexus 版本较旧，更新后才能发送通知' : '等你处理、完成一轮、整理上下文、会话互发消息', trailing: Toggle(value: on, onChanged: (on) => _setNotify(context, on)))),
        if (on && phone?.allowed == false) fix('系统里关闭了通知', '点这里，在系统设置里允许', 'notifications'),
        if (on && phone?.allowed == true && phone?.obstacle == 'off') fix('通知不会弹出', '系统设置里，提醒样式选的是“无”', 'notifications'),
        if (on) Builder(builder: (context) => GroupRow(title: '试一下弹出', detail: '3 秒后弹出一次，像会话完成时那样', onTap: () => _try(context))),
        if (on && phone?.menubar != null) GroupRow(title: '菜单栏图标', detail: '显示等你处理和正在工作的会话，点开是全部会话', onTap: () => _setMenubar(!phone.menubar!), trailing: Toggle(value: phone!.menubar!, onChanged: _setMenubar)),
        if (on && island != null) GroupRow(title: '刘海上的灵动岛', detail: '状态变化时从刘海弹出；全屏时改发系统通知', onTap: () => _setIsland(!island), trailing: Toggle(value: island, onChanged: _setIsland)),
        if (phone?.login != null) GroupRow(title: '登录时启动', detail: '开机登录后自动打开 Plexus', onTap: () => _setLogin(!phone.login!), trailing: Toggle(value: phone!.login!, onChanged: _setLogin)),
      ]);
    }
    return Group(
      title: '通知',
      note: on ? '会话在工作时，状态会留在通知栏${phone?.pinned == true ? '和状态栏' : ''}。${phone?.asksFirst == true && !own ? '状态变化时没有弹出的话，请在系统的 Plexus 通知设置里打开“悬浮通知”。' : ''}' : null,
      children: [
        Builder(builder: (context) => GroupRow(title: '接收通知', onTap: () => _setNotify(context, !on), detail: app.noticesUnsupported ? '电脑上的 Plexus 版本较旧，更新后才能发送通知' : '等你处理、完成一轮、整理上下文、会话互发消息', trailing: Toggle(value: on, onChanged: (on) => _setNotify(context, on)))),
        // Only what needs fixing is listed; everything else is as it should be.
        if (on && phone?.allowed == false) fix('系统里关闭了通知', '点这里重新允许', 'notifications'),
        if (on && phone?.allowed == true && phone?.pinned == false) fix('状态栏里没有显示', '在系统里允许 Plexus 使用“实时更新”', 'pinned'),
        if (on && phone?.unrestricted == false) fix('通知可能延迟或中断', '允许 Plexus 在后台运行，不受省电限制', 'battery'),
        if (on && island != null) GroupRow(title: '展开的灵动岛', detail: '状态变化时弹出，点开是所有会话，和电脑上一样', onTap: () => _setIsland(!island), trailing: Toggle(value: island, onChanged: _setIsland)),
        if (on && island == true && !own) fix('还不能展开', '允许 Plexus 显示在其他应用的上层', 'overlay'),
        if (on && own && phone?.opens == false) fix('点会话时打不开应用', '在权限里允许 Plexus“后台弹出界面”', 'background'),
        if (on && phone?.allowed == true && phone?.obstacle == 'off') fix('状态变化时不会弹出', '“需要你处理”或“一轮完成”的弹出被关掉了', 'notifications'),
        if (on && phone?.obstacle == 'quiet') GroupRow(title: '勿扰模式开着', detail: '这时系统会拦下弹出和声音', chevron: true, onTap: () => app.phone.openSettings('quiet')),
        if (on) Builder(builder: (context) => GroupRow(title: '试一下弹出', detail: '3 秒后弹出一次，像会话完成时那样', onTap: () => _try(context))),
        if (on) GroupRow(title: '声音和类型', detail: '分别设置每一种通知', chevron: true, onTap: () => app.phone.openSettings('notifications')),
      ],
    );
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: app,
    builder: (context, _) {
      final c = PanelColors.of(context);
      return Scaffold(
        appBar: const PageBar(title: Text('设置')),
        body: PageList(children: [
          Group(title: '电脑', note: '${onMac ? '这台 Mac 丢失时' : '手机丢失时'}，请在电脑的“设置 → 远程控制”里移除它。', children: [
            for (final computer in app.computers) GroupRow(title: computer.name, detail: computer.id == app.computer?.id ? '当前使用' : null, trailing: TextButton(onPressed: () => _remove(context, computer), child: Text('断开', style: TextStyle(color: c.errorText)))),
            GroupRow(title: '配对另一台电脑', color: c.plexus, onTap: () { if (!onMac) Navigator.of(context).pop(); onScan(); }),
          ]),
          _notices(c),
          if (app.link case final link?) Group(title: '流量', children: [GroupRow(title: '流量统计', detail: '远程控制用了多少流量，可以按天、周、月查看', chevron: true, onTap: () => openPage<void>(context, TrafficPage(link: link)))]),
          Group(title: '安全', note: onMac ? 'Plexus 在系统的沙盒里运行，只会连接你的服务器，没有权限读取你的文件、相机、麦克风和屏幕。登录和配对信息存在钥匙串里。' : null, children: [GroupRow(title: '应用锁', detail: onMac ? '打开应用，或离开一分钟后回来时，验证触控 ID 或登录密码' : '打开应用时验证指纹、面容或锁屏密码', onTap: () => _setLock(context, !app.lock), trailing: Toggle(value: app.lock, onChanged: (on) => _setLock(context, on)))]),
          Group(title: '外观', children: [Padding(padding: const EdgeInsets.all(5), child: Choice(options: const {ThemeMode.system: '跟随系统', ThemeMode.light: '浅色', ThemeMode.dark: '深色'}, value: app.theme, onChanged: app.setTheme)), GroupRow(title: '字体大小', trailing: Text(textSizeName(app.textSize), style: c.secondary), chevron: true, onTap: () => openPage<void>(context, TextSizePage(app: app)))]),
          UpdateSettings(app: app),
          Group(title: '账号', children: [
            GroupRow(title: app.username ?? '', detail: app.relay?.host),
            GroupRow(title: '修改密码', chevron: true, onTap: () => openPage<void>(context, PasswordPage(app: app))),
            GroupRow(title: '退出登录', color: c.errorText, onTap: () => _logout(context)),
          ]),
        ]),
      );
    },
  );
}
