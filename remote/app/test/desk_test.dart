import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plexus_remote/app_state.dart';
import 'package:plexus_remote/link/computer_link.dart';
import 'package:plexus_remote/main.dart';
import 'package:plexus_remote/phone.dart';
import 'package:plexus_remote/session_model.dart';
import 'package:plexus_remote/ui/beat.dart';
import 'package:plexus_remote/ui/composer.dart';
import 'package:plexus_remote/ui/desk.dart';
import 'package:plexus_remote/ui/home_page.dart';
import 'package:plexus_remote/ui/permission_card.dart';
import 'package:plexus_remote/ui/session_page.dart';
import 'package:plexus_remote/ui/widgets.dart';

import 'arrange_test.dart' show end, layoutOf, row, rows;
import 'fake_link.dart';
import 'pages_test.dart' show loadFonts, settle, shot;

final TargetPlatformVariant mac = TargetPlatformVariant.only(TargetPlatform.macOS);

Future<(AppState, FakeLink, FakePhone)> desk(WidgetTester tester, {String theme = 'light', Json? status, List<Json>? listed, bool signedIn = true, bool computers = true, String view = 'state'}) async {
  final store = MemoryStore(), link = FakeLink(status: status)..listed = listed ?? [...rows, row('论文修改', 'idle', folder: 'paper', percent: 12, minutes: 300), row('部署', 'idle', client: 'opencode', folder: 'infra', percent: 5, minutes: 900)], phone = FakePhone()..login = false..menubar = true..island = true..version = '0.7.0';
  link.layout = layoutOf();
  store.values['plexus'] = jsonEncode({'identity': base64Encode(List.filled(32, 1)), if (signedIn) ...{'relay': 'https://relay.example.com', 'username': 'alice', 'token': 't', 'computers': [if (computers) testComputer('书房电脑').toJson()]}, 'selected': 0, 'theme': theme, 'askedNotify': true, 'notify': true, 'view': view});
  final state = AppState(store: store, phone: phone, makeLink: ({required relay, required token, required computer, required identity, open = openRelaySocket}) => link);
  await tester.runAsync(state.load);
  // What the system's sidebar material looks like, roughly.
  final app = PlexusApp(app: state, authenticate: (_) async => true);
  await tester.pumpWidget(RepaintBoundary(key: const Key('shot'), child: ColoredBox(color: theme == 'dark' ? const Color(0xFF2B2B2E) : const Color(0xFFECECEE), child: app)));
  state.foreground();
  await settle(tester);
  return (state, link, phone);
}

Finder labelled(String label) => find.byWidgetPredicate((w) => w is Pressable && w.label == label);

Future<void> choose(WidgetTester tester, String name) async {
  await tester.tap(find.text(name).first);
  await settle(tester);
}

void main() {
  setUpAll(loadFonts);
  setUp(() {
    final view = TestWidgetsFlutterBinding.instance.platformDispatcher.views.first;
    view.physicalSize = const Size(1120 * 2, 760 * 2);
    view.devicePixelRatio = 2;
  });

  testWidgets('a session opens next to the list, which stays and marks it', (tester) async {
    for (final theme in ['light', 'dark']) {
      final (state, _, _) = await desk(tester, theme: theme);
      expect(find.text('在左边选择一个会话'), findsOneWidget);
      await shot(tester, 'mac-empty-$theme');
      await choose(tester, 'main');
      expect(find.byType(SessionPage), findsOneWidget);
      expect(find.text('数据清洗').hitTestable(), findsOneWidget, reason: 'the list is still there');
      expect(tester.getTopLeft(find.byType(SessionPage)).dx, 290);
      expect(state.viewing, sessionId);
      await shot(tester, 'mac-session-$theme');
      await end(tester, state);
    }
  }, variant: mac);

  testWidgets('Return sends, Shift+Return makes a line, and an input method keeps its Return', (tester) async {
    final (state, link, _) = await desk(tester);
    await choose(tester, 'main');
    final box = find.descendant(of: find.byType(Composer), matching: find.byType(TextField)), text = tester.widget<TextField>(box).controller!;
    expect(tester.widget<TextField>(box).focusNode!.hasFocus, isTrue, reason: 'writing can start at once');
    await tester.enterText(box, '你好');
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    await tester.pump();
    expect(link.calls.where((c) => c.$1 == 'act'), isEmpty);
    text.value = const TextEditingValue(text: '你好 shijie', selection: TextSelection.collapsed(offset: 9), composing: TextRange(start: 3, end: 9));
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    expect(link.calls.where((c) => c.$1 == 'act'), isEmpty, reason: 'this Return chooses the characters');
    text.value = const TextEditingValue(text: '你好 世界', selection: TextSelection.collapsed(offset: 5));
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await settle(tester);
    expect((link.lastAct()['action'], link.lastAct()['text'], text.text), ('send', '你好 世界', ''));
    await end(tester, state);
  }, variant: mac);

  testWidgets('menus come out of their buttons, and a question stands in the middle', (tester) async {
    final (state, link, _) = await desk(tester);
    await choose(tester, 'main');
    final button = labelled('Switch model or effort');
    await tester.tap(button);
    await settle(tester);
    final menu = find.text('Model'), at = tester.getRect(button);
    expect(menu, findsOneWidget);
    expect(tester.getBottomLeft(find.byType(EffortSlider)).dy, lessThan(at.top), reason: 'above the button it came from');
    expect((tester.getCenter(find.byType(EffortSlider)).dx - at.center.dx).abs(), lessThan(120));
    await shot(tester, 'mac-model');
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await settle(tester);
    expect(menu, findsNothing);
    await tester.tap(labelled('Show command menu'));
    await settle(tester);
    await shot(tester, 'mac-commands');
    await tester.enterText(find.widgetWithText(TextField, 'Filter commands…'), 'usa');
    await tester.pump();
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await settle(tester);
    expect(link.lastAct()['text'], '/usage', reason: 'Return takes the first one');
    await tester.tap(labelled('Plexus'));
    await settle(tester);
    await shot(tester, 'mac-plexus');
    await tester.ensureVisible(find.text('通信记录').last);
    await tester.tap(find.text('通信记录').last);
    await settle(tester);
    expect(find.text('立即整理上下文'), findsNothing, reason: 'the popover is gone with what it opened');
    expect(labelled('返回'), findsOneWidget);
    await shot(tester, 'mac-mail');
    await tester.tap(labelled('返回'));
    await settle(tester);
    expect(find.byType(Composer), findsOneWidget, reason: 'back at the session');
    await end(tester, state);
  }, variant: mac);

  testWidgets('a request of Claude takes the place of the message box', (tester) async {
    final (state, link, _) = await desk(tester, status: {'permissions': [{'id': 'p1', 'kind': 'tool', 'title': 'Allow this bash command?', 'command': 'npm run build -- --mode production', 'sign': r'$', 'description': 'Build the app', 'no': 'No', 'always': {'text': 'Yes, allow npm run build:*', 'rules': ['npm run build:*'], 'places': [['localSettings', 'for this project (just you)'], ['session', 'this session']], 'destination': 'localSettings'}}]});
    await choose(tester, 'main');
    expect(find.byType(PermissionCard), findsOneWidget);
    await shot(tester, 'mac-permission');
    await tester.tap(find.text('Yes'));
    await settle(tester);
    expect(link.lastAct()['behavior'], 'allow');
    await end(tester, state);
  }, variant: mac);

  testWidgets('the menu bar reaches the list, the settings and a running reply', (tester) async {
    final (state, link, phone) = await desk(tester, status: {'busy': true, 'turnStartedAt': DateTime.now().millisecondsSinceEpoch});
    phone.onMenu!('next');
    await settle(tester);
    expect(find.descendant(of: find.byType(SessionPage), matching: find.text('数据清洗')), findsOneWidget, reason: 'the first of the list');
    phone.onMenu!('next');
    await settle(tester);
    expect(state.viewing, sessionId);
    phone.onMenu!('stop');
    await settle(tester);
    expect(link.lastAct()['action'], 'interrupt');
    phone.onMenu!('search');
    await settle(tester);
    tester.testTextInput.enterText('论文');
    await settle(tester);
    expect((find.text('论文修改').evaluate().length, find.text('部署').evaluate().length), (1, 0));
    phone.onMenu!('settings');
    await settle(tester);
    await shot(tester, 'mac-settings');
    await tester.scrollUntilVisible(find.text('Plexus 0.7.0'), 200, scrollable: find.descendant(of: find.byType(PageList), matching: find.byType(Scrollable)).first);
    expect(find.text('Plexus 0.7.0'), findsOneWidget);
    phone.onMenu!('sidebar');
    await settle(tester);
    expect(find.text('搜索会话'), findsNothing);
    await shot(tester, 'mac-without-list');
    await end(tester, state);
  }, variant: mac);

  testWidgets('directories and groups, a chosen row, and the pointer over another', (tester) async {
    for (final view in ['directories', 'groups']) {
      final (state, _, _) = await desk(tester, view: view);
      await choose(tester, 'main');
      final pointer = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await pointer.addPointer(location: tester.getCenter(find.text('评审').first));
      await settle(tester);
      await shot(tester, 'mac-$view');
      await pointer.removePointer();
      if (view == 'groups') {
        await tester.tap(labelled('编辑分组').first);
        await settle(tester);
        await shot(tester, 'mac-group');
        await tester.tap(find.text('保存'));
        await settle(tester);
        expect(find.byType(Composer), findsOneWidget, reason: 'saving leads back to the session');
      }
      await end(tester, state);
    }
  }, variant: mac);

  testWidgets('a Mac signs in and takes a pasted code', (tester) async {
    final (state, _, _) = await desk(tester, signedIn: false);
    await shot(tester, 'mac-login');
    await tester.tap(find.text('输入电脑上的配对码'));
    await settle(tester);
    await shot(tester, 'mac-code');
    await tester.enterText(find.widgetWithText(TextField, 'plexus1:…'), 'something else');
    await tester.pump();
    expect(find.text('这不是 Plexus 的配对码。'), findsOneWidget);
    final key = base64Url.encode(List.filled(32, 7)).replaceAll('=', '');
    await tester.enterText(find.widgetWithText(TextField, 'plexus1:…'), 'plexus1:${base64Url.encode(utf8.encode(jsonEncode({'r': 'https://home.example.com', 'u': 'bob', 'k': key, 'p': 'x', 's': key})))}');
    await settle(tester);
    expect(find.text('登录并配对'), findsOneWidget);
    await end(tester, state);
  }, variant: mac);

  testWidgets('right after pairing, a session opens next to the list too', (tester) async {
    final (state, _, _) = await desk(tester, computers: false);
    expect(find.text('连接你的电脑'), findsOneWidget);
    await shot(tester, 'mac-welcome');
    state.computers = [testComputer('书房电脑')];
    await state.select(state.computers.first);
    await tester.pump(const Duration(milliseconds: 60));
    // The page before hears of the end of pairing while it fades away.
    tester.element(find.byType(HomePage).first).markNeedsBuild();
    await tester.pump(const Duration(milliseconds: 20));
    expect(find.byType(DeskShell), findsOneWidget);
    await settle(tester);
    await choose(tester, 'main');
    expect(tester.getTopLeft(find.byType(SessionPage)).dx, 290);
    await end(tester, state);
  }, variant: mac);

  testWidgets('what the keychain does not hand out is not overwritten', (tester) async {
    final store = _Shut()..values['plexus'] = '{"identity":"${base64Encode(List.filled(32, 1))}"}', state = AppState(store: store, phone: FakePhone());
    await tester.runAsync(state.load);
    await tester.pumpWidget(PlexusApp(app: state, authenticate: (_) async => true));
    await settle(tester);
    expect((state.sealed, store.written), (true, 0));
    expect(find.text('登录 Plexus'), findsNothing);
    store.open = true;
    await tester.runAsync(() => tester.tap(find.text('再试一次')));
    await settle(tester);
    expect((state.sealed, find.text('登录 Plexus').evaluate().length), (false, 1));
    await end(tester, state);
  }, variant: mac);

  testWidgets('a newer Mac app is fetched from the computer and installed, but only when asked for', (tester) async {
    final folder = Directory.systemTemp.createTempSync('plexus-update'), package = List.generate(1000, (i) => i * 7 % 256), sha = sha256.convert(package).toString();
    final (state, link, phone) = await desk(tester);
    phone.app = Installed(version: '0.8.0', code: 10, allowed: true, metered: false, folder: folder.path);
    Future<void> offer(Json release) async {
      link.release = release;
      await tester.runAsync(() async {
        await state.refresh();
        await Future<void>.delayed(const Duration(milliseconds: 60)); // It looks at real files.
      });
      await settle(tester);
    }

    await offer({'version': '0.9.0', 'code': 2011, 'size': 1, 'sha256': 'a' * 64, 'part': 1});
    expect((state.updates.offer, link.calls.lastWhere((c) => c.$1 == 'update').$2['platform']), (null, 'mac'), reason: 'the phone’s app is not mistaken for it');

    // A computer without the package only knows its name.
    await offer({'platform': 'mac', 'version': '0.9.0', 'code': 11});
    await shot(tester, 'mac-newer-page');
    await tester.tap(find.text('去下载'));
    expect(phone.pages, ['releases']);
    await tester.tap(find.text('稍后'));
    await settle(tester);
    await settle(tester);
    expect(find.text('有新版本 Plexus 0.9.0'), findsNothing);

    link.package = package;
    await offer({'platform': 'mac', 'version': '0.9.1', 'code': 12, 'size': package.length, 'sha256': sha, 'signature': 'signed', 'part': 64});
    await tester.runAsync(state.updates.whileAway);
    expect((find.text('有新版本 Plexus 0.9.1').evaluate().length, link.calls.where((c) => c.$1 == 'update-part').length, phone.installs.length), (1, 0, 0), reason: 'nothing happens by itself');
    await shot(tester, 'mac-newer');
    phone.outcome = 'failed';
    await tester.runAsync(() async {
      await tester.tap(find.text('更新'));
      while (phone.installs.isEmpty || state.updates.busy) {
        await Future<void>.delayed(const Duration(milliseconds: 5));
      }
    });
    await settle(tester);
    expect(phone.installs.single, {'path': '${folder.path}/$sha.gz', 'sha256': sha, 'quietly': false, 'signature': 'signed'});
    expect(File('${folder.path}/$sha.gz').readAsBytesSync(), package);
    // It did not work: the page is still there.
    expect(find.text('没有装上。可以到下载页手动更新。'), findsOneWidget);
    await shot(tester, 'mac-newer-failed');
    await tester.tap(find.text('去下载'));
    expect(phone.pages, ['releases', 'releases']);

    // The new app finds itself up to date and takes the file away.
    phone.app = Installed(version: '0.9.1', code: 12, allowed: true, metered: false, folder: folder.path);
    await offer(link.release!);
    expect((find.text('有新版本 Plexus 0.9.1').evaluate().length, folder.listSync().length), (0, 0));
    folder.deleteSync(recursive: true);
    await end(tester, state);
  }, variant: mac);

  testWidgets('the text grows from the menu and from the settings, and stays so', (tester) async {
    final (state, link, phone) = await desk(tester);
    double height() => tester.getSize(find.text('论文修改').first).height;
    final usual = height();
    phone.onMenu!('larger');
    await settle(tester);
    expect(state.textSize, 1.1);
    expect(height(), greaterThan(usual));
    for (var i = 0; i < 9; i++) {
      phone.onMenu!('larger');
    }
    await settle(tester);
    expect(state.textSize, 1.5);
    // The largest size breaks no page.
    await choose(tester, 'main');
    await shot(tester, 'mac-text-largest');
    phone.onMenu!('settings');
    await settle(tester);
    await shot(tester, 'mac-text-largest-settings');
    await tester.scrollUntilVisible(find.text('字体大小'), 200, scrollable: find.byType(Scrollable).last);
    await tester.ensureVisible(find.text('字体大小'));
    await settle(tester);
    await tester.tap(find.text('字体大小'));
    await settle(tester);
    await shot(tester, 'mac-text-page');
    final slider = find.byType(Slider), before = tester.getRect(slider);
    await tester.tapAt(before.centerLeft + const Offset(20, 0));
    await settle(tester);
    expect((state.textSize, tester.getRect(slider)), (.85, before), reason: 'what is dragged does not move');
    await shot(tester, 'mac-text-smallest');
    final store = state.store as MemoryStore;
    expect(jsonDecode(store.values['plexus']!)['textSize'], .85);
    phone.onMenu!('standard');
    await settle(tester);
    expect(state.textSize, 1);
    expect(find.text('标准'), findsWidgets);
    await end(tester, state);
  }, variant: mac);

  testWidgets('what only decorates rests behind another app and while power is saved', (tester) async {
    final (state, _, phone) = await desk(tester);
    final beats = Beat.dots.count;
    await tester.pump(const Duration(seconds: 1));
    expect(Beat.dots.count, greaterThan(beats));
    for (final (rest, wake) in [
      (() => tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive), () => tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed)),
      (() => phone.onCalm!(true), () => phone.onCalm!(false)),
    ]) {
      rest();
      final still = Beat.dots.count;
      await tester.pump(const Duration(seconds: 2));
      expect(Beat.dots.count, still);
      wake();
      await tester.pump(const Duration(seconds: 1));
      expect(Beat.dots.count, greaterThan(still));
    }
    await end(tester, state);
  }, variant: mac);

  testWidgets('a small window keeps both sides usable', (tester) async {
    TestWidgetsFlutterBinding.instance.platformDispatcher.views.first.physicalSize = const Size(720 * 2, 480 * 2);
    final (state, _, _) = await desk(tester);
    await choose(tester, 'main');
    await shot(tester, 'mac-small');
    expect(tester.takeException(), isNull);
    expect(tester.getSize(find.byType(DeskShell)), const Size(720, 480));
    await end(tester, state);
  }, variant: mac);
}

class _Shut extends MemoryStore {
  bool open = false;
  int written = 0;
  @override
  Future<String?> read(String key) async => open ? super.read(key) : throw PlatformException(code: '-25293');
  @override
  Future<void> write(String key, String? value) {
    written++;
    return super.write(key, value);
  }
}
