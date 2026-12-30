import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plexus_remote/app_state.dart';
import 'package:plexus_remote/link/computer_link.dart';
import 'package:plexus_remote/phone.dart';
import 'package:plexus_remote/ui/update_card.dart';
import 'package:plexus_remote/updates.dart';

import 'fake_link.dart';
import 'pages_test.dart' show frame, loadFonts, settle, shot;

void main() {
  late Directory folder;
  late FakePhone phone;
  late FakeLink link;
  final package = List.generate(1000, (i) => i * 7 % 256), sha = sha256.convert(package).toString();
  Installed app({int code = 2003, bool allowed = true, bool metered = false, String? asks}) => Installed(version: '0.3.0', code: code, allowed: allowed, metered: metered, folder: folder.path, asks: asks);
  setUp(() {
    folder = Directory.systemTemp.createTempSync('plexus-update');
    phone = FakePhone()..app = app();
    link = FakeLink()
      ..package = package
      ..release = {'version': '0.4.0', 'code': 2004, 'size': package.length, 'sha256': sha, 'part': 64};
  });
  tearDown(() => folder.deleteSync(recursive: true));
  File file() => File('${folder.path}/$sha.gz');

  test('a newer version is downloaded over Wi-Fi and installed while the app is away', () async {
    File('${folder.path}/old.gz').writeAsStringSync('left over');
    final u = Updates(phone)..runsAway = true;
    await u.check(link);
    expect((u.stage, folder.listSync().length), (UpdateStage.ready, 1));
    expect(file().readAsBytesSync(), package);
    expect(u.waits, false, reason: 'it needs nobody');
    phone.outcome = 'installed';
    await u.whileAway();
    expect(phone.installs.single, {'path': file().path, 'sha256': sha, 'quietly': true});
    // The user says no: it is offered again, but not installed behind their back.
    phone
      ..outcome = 'cancelled'
      ..installs.clear();
    await u.now();
    await u.whileAway();
    expect((phone.installs.length, u.waits, u.error), (1, true, null));
    // This phone wants to ask: it is not tried again, and the user is told.
    phone
      ..app = app(asks: sha)
      ..outcome = 'asks';
    await u.whileAway();
    expect((phone.installs.length, u.waits, u.error), (1, true, null));
    await u.now();
    expect(phone.installs.last['quietly'], false);
    // The same or an older version is no news, and nothing is left behind.
    phone.app = app(code: 2004);
    await u.check(link);
    expect((u.stage, u.offer, folder.listSync().length), (UpdateStage.none, null, 0));
  });

  test('an interrupted download goes on where it stopped', () async {
    final u = Updates(phone);
    link.onPart = (offset) => offset >= 512 ? throw const LinkException('连接中断') : null;
    link.state = LinkState.connecting;
    await u.check(link);
    expect((u.stage, u.error, file().lengthSync()), (UpdateStage.available, null, 512));
    link
      ..state = LinkState.online
      ..onPart = null;
    link.calls.clear();
    await u.check(link);
    expect((u.stage, link.calls[1].$2['offset']), (UpdateStage.ready, 512));
    expect(file().readAsBytesSync(), package);
  });

  test('on a metered connection, or switched off, the user decides', () async {
    for (final (metered, auto) in [(true, true), (false, false)]) {
      phone.app = app(metered: metered, allowed: false);
      final u = Updates(phone)..auto = auto;
      await u.check(link);
      expect((u.stage, u.waits, link.asked.contains('update-part')), (UpdateStage.available, true, false));
      await u.now();
      expect((u.stage, phone.pages.single, phone.installs.length), (UpdateStage.ready, 'install', 0), reason: 'Android has to allow it first');
      phone.app = app(metered: metered);
      await u.returned();
      expect(phone.installs.single['quietly'], false, reason: 'back from the settings, it goes on');
      phone
        ..installs.clear()
        ..pages.clear();
      link.calls.clear();
      file().deleteSync();
    }
  });

  test('a damaged file is thrown away, and an older Plexus has nothing to offer', () async {
    final u = Updates(phone);
    await u.check(link);
    phone.outcome = 'damaged';
    await u.now();
    expect((u.stage, u.error, file().existsSync()), (UpdateStage.available, '下载的文件不完整，请重新下载。', false));
    link.release = null;
    await u.check(link);
    expect(u.supported, false);
    phone.app = null;
    final none = Updates(phone);
    await none.check(link);
    expect((none.own, none.waits), (null, false));
  });

  testWidgets('the card says what is left to do', (tester) async {
    await loadFonts();
    final view = tester.view..physicalSize = const Size(412 * 2, 892 * 2)..devicePixelRatio = 2;
    final state = AppState(store: MemoryStore(), phone: phone), u = state.updates;
    await tester.pumpWidget(frame(Scaffold(body: SafeArea(child: ListView(children: [UpdateCard(app: state), UpdateSettings(app: state)])))));
    expect(find.text('软件更新'), findsNothing);
    u
      ..own = app(allowed: false)
      ..offer = {...link.release!, 'size': 12899192}
      ..supported = true
      ..stage = UpdateStage.ready
      ..changed();
    await settle(tester);
    expect((find.text('去允许').evaluate().length, find.text('还不能自动安装').evaluate().length), (1, 1));
    await shot(tester, 'update-allow');
    u
      ..stage = UpdateStage.available
      ..own = app(metered: true)
      ..changed();
    await settle(tester);
    expect(find.text('12.3 MB，从你的电脑下载。'), findsOneWidget);
    await shot(tester, 'update-available');
    await tester.runAsync(state.load);
    u
      ..stage = UpdateStage.available
      ..own = app(metered: true)
      ..offer = {...link.release!, 'size': 12899192};
    await tester.runAsync(state.updateLater);
    await settle(tester);
    expect((find.text('下载并安装').evaluate().length, find.text('有新版本 0.4.0，12.3 MB').evaluate().length), (0, 1), reason: 'put off, but still in the settings');
    view.reset();
    await tester.pumpWidget(const SizedBox());
  });
}
