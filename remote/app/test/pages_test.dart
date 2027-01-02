import 'dart:convert';
import 'dart:io';
import 'dart:ui' show ImageByteFormat;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plexus_remote/app_state.dart';
import 'package:plexus_remote/link/computer_link.dart';
import 'package:plexus_remote/link/relay_client.dart';
import 'package:plexus_remote/main.dart';
import 'package:plexus_remote/session_model.dart';
import 'package:plexus_remote/ui/composer.dart';
import 'package:plexus_remote/ui/markdown_view.dart';
import 'package:plexus_remote/ui/plexus_sheet.dart';
import 'package:plexus_remote/ui/session_page.dart';
import 'package:plexus_remote/ui/theme.dart';
import 'package:plexus_remote/ui/wake_card.dart';
import 'package:plexus_remote/ui/working_line.dart';

import 'fake_link.dart';

/// With PLEXUS_SHOTS set, pages are also written there as pictures.
final String? shots = Platform.environment['PLEXUS_SHOTS'];
Future<void> shot(WidgetTester tester, String name) async {
  if (shots == null) return;
  debugDisableShadows = false;
  await reassembled(tester);
  await tester.runAsync(() async {
    final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(const Key('shot'))), image = await boundary.toImage(pixelRatio: 2);
    final bytes = await image.toByteData(format: ImageByteFormat.png);
    File('$shots/$name.png')..createSync(recursive: true)..writeAsBytesSync(bytes!.buffer.asUint8List());
  });
  debugDisableShadows = true;
}

/// Everything is painted again, with its shadows.
Future<void> reassembled(WidgetTester tester) async {
  void paint(RenderObject object) {
    object.markNeedsPaint();
    object.visitChildren(paint);
  }

  paint(tester.renderObject(find.byKey(const Key('shot'))));
  await tester.pump();
}

Widget frame(Widget child, {Brightness brightness = Brightness.dark}) => RepaintBoundary(key: const Key('shot'), child: MaterialApp(debugShowCheckedModeBanner: false, theme: panelTheme(brightness), home: child));
Future<void> settle(WidgetTester tester) async {
  for (var i = 0; i < 8; i++) {
    await tester.pump(const Duration(milliseconds: 80));
  }
}

Future<FakeLink> openSession(WidgetTester tester, {Json? status, Brightness brightness = Brightness.dark}) async {
  final link = FakeLink(status: status);
  await tester.pumpWidget(frame(SessionPage(link: link, session: session('main', 'working')), brightness: brightness));
  await settle(tester);
  return link;
}

class FakeRelay extends RelayClient {
  FakeRelay(super.baseUrl, this.password);
  final String password;
  @override
  Future<LoginResult> login(String username, String given) async => given == password ? LoginResult(token: 'token', username: username, expiresAt: DateTime(2027)) : throw const RelayException('用户名或密码错误。', statusCode: 401);
  @override
  Future<void> logout(String token) async {}
}

AppState app(MemoryStore store) => AppState(store: store, clientFactory: (uri) => FakeRelay(uri, 'right password'), open: (_, _, _) => Future.error(const SocketException('offline')));

Future<void> loadFonts() async {
  if (shots == null) return;
  Future<void> font(String family, List<String> files) async {
    final loader = FontLoader(family);
    for (final file in files) {
      if (File(file).existsSync()) loader.addFont(Future.value(ByteData.sublistView(File(file).readAsBytesSync())));
    }
    await loader.load();
  }

  await font('Roboto', ['C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/msyhbd.ttc']);
  // Stand-ins for the fonts of a Mac.
  await font('.AppleSystemUIFont', ['C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/msyhbd.ttc']);
  await font('Menlo', ['C:/Windows/Fonts/consola.ttf', 'C:/Windows/Fonts/consolab.ttf']);
  await font('monospace', ['C:/Windows/Fonts/consola.ttf', 'C:/Windows/Fonts/consolab.ttf']);
  await font('MaterialIcons', ['${Platform.environment['FLUTTER_ROOT']}/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf']);
}

void main() {
  setUpAll(loadFonts);
  setUp(() {
    final view = TestWidgetsFlutterBinding.instance.platformDispatcher.views.first;
    view.physicalSize = const Size(412 * 2, 892 * 2);
    view.devicePixelRatio = 2;
  });

  testWidgets('a password is refused with the relay’s one message, and a login survives a restart', (tester) async {
    final store = MemoryStore(), state = app(store);
    await tester.runAsync(state.load);
    await tester.pumpWidget(RepaintBoundary(key: const Key('shot'), child: PlexusApp(app: state, authenticate: (_) async => true)));
    await settle(tester);
    await shot(tester, 'login');
    final key = base64Url.encode(List.filled(32, 7)).replaceAll('=', '');
    await tester.enterText(find.byKey(const Key('server')), 'plexus1:${base64Url.encode(utf8.encode(jsonEncode({'r': 'https://home.example.com', 'u': 'bob', 'k': key, 'p': 'x', 's': key})))}');
    await settle(tester);
    expect(find.text('登录并配对'), findsOneWidget);
    expect(find.text('home.example.com'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('server')), 'relay.example.com');
    await settle(tester);
    expect(state.pendingCode, isNull, reason: 'typing another server gives up the scanned code');
    await tester.enterText(find.byKey(const Key('name')), 'Alice');
    await tester.enterText(find.byKey(const Key('password')), 'wrong');
    await tester.tap(find.text('登录'));
    await settle(tester);
    expect(find.text('用户名或密码错误。'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('password')), 'right password');
    await tester.tap(find.text('登录'));
    await settle(tester);
    expect(find.text('连接你的电脑'), findsOneWidget);
    await shot(tester, 'welcome');
    expect(store.values['plexus'], isNot(contains('right password')), reason: 'the password is never stored');
    final again = app(store);
    await tester.runAsync(again.load);
    expect((again.signedIn, again.username, again.relay!.host), (true, 'alice', 'relay.example.com'));
  });

  test('a password is never sent over plain http to a remote host', () async {
    await expectLater(RelayClient(Uri.parse('http://relay.example.com')).login('alice', 'x'), throwsA(isA<RelayException>()));
  });

  testWidgets('sessions that need the user come first, and the lock hides everything', (tester) async {
    final store = MemoryStore(), computer = testComputer();
    store.values['plexus'] = jsonEncode({'identity': base64Encode(List.filled(32, 1)), 'relay': 'https://relay.example.com', 'username': 'alice', 'token': 't', 'computers': [computer.toJson()], 'selected': 0, 'lock': true, 'theme': 'dark'});
    final state = app(store);
    await tester.runAsync(state.load);
    var open = false;
    await tester.pumpWidget(RepaintBoundary(key: const Key('shot'), child: PlexusApp(app: state, authenticate: (_) async => open)));
    state.link = FakeLink();
    state.sessions = [session('main', 'working', percent: 67), session('论文审阅', 'idle', folder: 'paper', percent: 23, minutes: 40), session('数据清洗', 'waiting', folder: 'etl', percent: 88, minutes: 1), session('旧项目', 'offline', folder: 'legacy', minutes: 9000)];
    state.notifyListeners();
    await settle(tester);
    expect(find.text('Plexus 已锁定'), findsOneWidget);
    expect(find.text('数据清洗'), findsNothing);
    await shot(tester, 'locked');
    open = true;
    await tester.tap(find.text('解锁'));
    await settle(tester);
    final order = [for (final title in ['等你处理', '工作中', '空闲', '没有打开']) tester.getTopLeft(find.text(title)).dy];
    expect(order, [...order]..sort());
    await shot(tester, 'home');
    await state.setTheme(ThemeMode.light);
    await settle(tester);
    await shot(tester, 'home-light');
    state.link!.dispose();
    state.link = null;
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a session shows every kind of row, opened at its end, and new text keeps the end in view', (tester) async {
    final link = await openSession(tester, status: {'busy': true, 'turnStartedAt': DateTime.now().millisecondsSinceEpoch - 11000, 'thinking': {'tokens': 85}});
    await tester.pump(const Duration(seconds: 2));
    await settle(tester);
    expect(find.textContaining('thinking · 85 tokens'), findsOneWidget);
    expect(find.text('Compacted · auto · from 156k tokens'), findsOneWidget);
    expect(find.textContaining('Commit the change', findRichText: true), findsOneWidget);
    await shot(tester, 'session');
    final keys = [for (final i in link.items) (i as Json)['k']];
    // An item that never came leaves the others as they are.
    link.patch({'set': [{'k': 'new', 't': 'text', 'text': '已提交', 'live': true}], 'order': [...keys, 'never came', 'new']});
    await settle(tester);
    link.patch({'append': [['new', List.generate(40, (i) => '\n\n第 $i 段').join()]]});
    await settle(tester);
    expect(find.text('第 39 段', findRichText: true), findsOneWidget);
    await tester.drag(find.byType(CustomScrollView), const Offset(0, 900));
    await settle(tester);
    final position = tester.state<ScrollableState>(find.descendant(of: find.byType(CustomScrollView), matching: find.byType(Scrollable)).first).position, reading = position.pixels;
    link.patch({'append': [['new', '\n\n更多\n\n更多']]});
    await settle(tester);
    expect((position.pixels, position.extentAfter > 300), (reading, true), reason: 'reading further up is not disturbed');
    await tester.tap(find.bySemanticsLabel('回到底部'));
    await settle(tester);
    await tester.pump(const Duration(seconds: 1));
    expect(position.extentAfter, lessThan(1));
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('sending, queueing and stopping behave as in the panel', (tester) async {
    final link = await openSession(tester);
    await tester.enterText(find.byType(TextField), 'hello');
    await tester.pump();
    await tester.tap(find.bySemanticsLabel('Send message'));
    await settle(tester);
    expect((link.lastAct()['action'], link.lastAct()['text']), ('send', 'hello'));
    link.failure = const LinkException('连接中断，请看会话里的实际结果。');
    await tester.enterText(find.byType(TextField), 'keep me');
    await tester.pump();
    await tester.tap(find.bySemanticsLabel('Send message'));
    await settle(tester);
    expect(find.text('keep me'), findsOneWidget, reason: 'the text comes back when sending fails');
    link.failure = null;
    await tester.enterText(find.byType(TextField), '');
    link.set({'busy': true, 'queue': [{'uuid': 'a', 'text': 'first', 'images': 0}, {'uuid': 'b', 'text': 'second', 'images': 0}]});
    await settle(tester);
    expect(find.text('Queue another message…'), findsOneWidget);
    expect(find.bySemanticsLabel('Remove from queue'), findsNWidgets(2));
    await tester.pump(const Duration(seconds: 4));
    await settle(tester);
    await shot(tester, 'queue');
    await tester.tap(find.bySemanticsLabel('Send all now'));
    await settle(tester);
    expect((link.lastAct()['action'], link.lastAct()['uuid']), ('send-now', 'b'));
    await tester.tap(find.bySemanticsLabel('Edit').first);
    await settle(tester);
    expect(link.lastAct()['action'], 'take-back');
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, 'first');
    await tester.enterText(find.byType(TextField), '');
    await tester.pump(const Duration(seconds: 1));
    await settle(tester);
    await tester.tap(find.bySemanticsLabel('Stop'));
    await settle(tester);
    expect(link.lastAct()['action'], 'interrupt');
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a request shows what is approved and answers exactly what was tapped', (tester) async {
    final cards = (sample['permissions'] as Map).cast<String, dynamic>(), link = await openSession(tester, status: {'busy': true, 'permissions': [cards['command']]});
    expect(find.text('Allow this bash command?'), findsOneWidget);
    expect(find.text('Bash(git commit:*)'), findsOneWidget, reason: 'the exact rule is shown');
    await shot(tester, 'permission');
    await tester.tap(find.text('this project (just you)'));
    await settle(tester);
    await tester.tap(find.textContaining('Yes, allow'));
    await settle(tester);
    expect((link.lastAct()['permissionId'], link.lastAct()['always'], link.lastAct()['destination']), ('p1', true, 'userSettings'));
    link.set({'permissions': [cards['edit']]});
    await settle(tester);
    await shot(tester, 'permission-edit');
    await tester.enterText(find.byType(TextField), 'keep 60');
    await tester.pump();
    await tester.tap(find.bySemanticsLabel('Send'));
    await settle(tester);
    expect((link.lastAct()['behavior'], link.lastAct()['message']), ('deny', 'keep 60'));
    link.set({'permissions': [cards['questions']]});
    await settle(tester);
    await tester.tap(find.text('每次翻倍'));
    await settle(tester);
    await shot(tester, 'question');
    await tester.tap(find.text('Submit answer'));
    await settle(tester);
    expect(link.lastAct()['answers'], {'封禁时长用哪种？': '每次翻倍'});
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the panel’s menus and Plexus’s own actions', (tester) async {
    final link = await openSession(tester, status: {'limit': sample['limit']}, brightness: Brightness.light);
    await shot(tester, 'session-light');
    await tester.tap(find.bySemanticsLabel('Manual'));
    await settle(tester);
    expect(find.text('Bypass permissions'), findsNothing, reason: 'never offered on the phone');
    await shot(tester, 'mode');
    await tester.tap(find.text('Plan'));
    await settle(tester);
    expect(link.lastAct()['mode'], 'plan');
    await tester.tap(find.bySemanticsLabel(RegExp('Switch model')));
    await settle(tester);
    await shot(tester, 'model');
    await tester.tap(find.text('Sonnet 5.6'));
    await settle(tester);
    expect(link.lastAct()['model'], 'sonnet');
    Navigator.of(tester.element(find.byType(EffortSlider))).pop();
    await settle(tester);
    await tester.tap(find.bySemanticsLabel(RegExp('Context usage')));
    await tester.pump(const Duration(milliseconds: 900));
    await settle(tester);
    await shot(tester, 'plexus');
    expect(find.byType(PlexusSheet), findsOneWidget);
    await tester.tap(find.text('立即整理上下文'));
    await settle(tester);
    expect(link.calls.last.$1, 'compact');
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a panel from an older version can be read but not written to', (tester) async {
    final link = await openSession(tester, status: {'mode': 'outdated', 'canAct': false});
    expect(find.textContaining('重开'), findsWidgets);
    expect(tester.widget<TextField>(find.byType(TextField)).enabled, isFalse);
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the window of a session is closed from its menu, with all that is in it', (tester) async {
    final link = await openSession(tester, status: {'connected': true}), id = session('main', 'working')['id'];
    link
      ..programs = {'windows': [{'id': 'w', 'name': 'Visual Studio Code', 'title': 'api - Visual Studio Code', 'icon': null, 'sessions': [{'id': id, 'name': 'main', 'busy': false}, {'id': 'x', 'name': '评审', 'busy': false}]}], 'tray': <Json>[], 'icons': <String, dynamic>{}}
      ..closing = [{'id': 'w', 'name': 'api', 'state': 'closed'}];
    await tester.tap(find.byTooltip('Plexus'));
    await settle(tester);
    await tester.scrollUntilVisible(find.text('关闭它的 VS Code 窗口'), 200, scrollable: find.byType(Scrollable).last);
    await settle(tester);
    await tester.tap(find.text('关闭它的 VS Code 窗口'));
    await settle(tester);
    expect(find.text('“main”、“评审”会一起关闭，之后可以再从这里打开。'), findsOneWidget);
    await tester.tap(find.text('关闭'));
    await settle(tester);
    expect(link.calls.last.$2['ids'], ['w']);
    expect(find.text('关闭它的 VS Code 窗口'), findsNothing);
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a closed session is opened on the computer, and then written to', (tester) async {
    final link = await openSession(tester, status: {'mode': 'offline', 'canAct': false});
    expect((find.byType(TextField).evaluate().length, find.textContaining('没有在电脑上打开').evaluate().length), (0, 1));
    await shot(tester, 'closed');
    link.failure = const LinkException('VS Code 没有打开这个项目的窗口，可能在等电脑上的确认。');
    await tester.tap(find.text('在电脑上打开'));
    await settle(tester);
    expect(find.textContaining('可能在等电脑上的确认'), findsOneWidget);
    await shot(tester, 'closed-failed');
    link.failure = null;
    await tester.tap(find.text('再试一次'));
    await settle(tester);
    expect(link.calls.where((call) => call.$1 == 'wake').map((call) => call.$2), [for (var i = 0; i < 2; i++) {'session': session('main', 'working')['id']}]);
    expect(find.text('已经打开，正在接入…'), findsOneWidget);
    await shot(tester, 'closed-opening');
    // It never connects: the user hears of it instead of waiting for ever.
    await tester.pump(WakeCard.patience);
    await settle(tester);
    expect(find.textContaining('没有接入 Plexus'), findsOneWidget);
    await tester.tap(find.text('再试一次'));
    await settle(tester);
    link.patch({'status': {'mode': 'live', 'canAct': true}});
    await settle(tester);
    expect(tester.widget<TextField>(find.byType(TextField)).enabled, isTrue);
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  test('text rules match the panel', () {
    expect([elapsedText(const Duration(seconds: 45)), elapsedText(const Duration(seconds: 65)), elapsedText(const Duration(minutes: 62))], ['45s', '1m 5s', '1h 2m']);
    expect([tokensText(850), tokensText(1234)], ['850 tokens', '1.2k tokens']);
    expect(settled('done\n| half'), 'done\n');
    expect(settled('done\nplain text'), 'done\nplain text');
    expect(verbs.length, 82);
  });
}
