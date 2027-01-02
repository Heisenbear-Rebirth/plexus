import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plexus_remote/app_state.dart';
import 'package:plexus_remote/link/computer_link.dart';
import 'package:plexus_remote/link/relay_client.dart';
import 'package:plexus_remote/main.dart';
import 'package:plexus_remote/notices.dart';
import 'package:plexus_remote/session_model.dart';
import 'package:plexus_remote/ui/widgets.dart' show PrimaryButton;

import 'fake_link.dart';
import 'pages_test.dart' show loadFonts, settle, shot;

Json row(String name, String state, {int? percent, String level = 'normal', String client = 'claude'}) => {'address': '$client:$name-id', 'name': name, 'client': client, 'state': state, 'percent': percent, 'level': level};
Json alert(int n, String kind, String name, {String client = 'claude', Json? to}) => {'n': n, 'at': '2026-12-30T12:00:00.000Z', 'kind': kind, 'address': '$client:$name-id', 'name': name, 'client': client, 'to': ?to};

class PasswordRelay extends RelayClient {
  PasswordRelay(super.baseUrl);
  static final List<(String, String, bool)> changes = [];
  @override
  Future<void> changePassword(String token, {required String current, required String next, required bool signOutOthers}) async {
    if (current != 'old password') throw const RelayException('当前密码不正确。', statusCode: 403);
    changes.add((token, next, signOutOthers));
  }
}

Future<(AppState, FakePhone, FakeLink)> signedIn(WidgetTester tester, {bool notify = true, bool lock = false, FakePhone? phone, FakeLink? link}) async {
  final store = MemoryStore(), device = phone ?? FakePhone(), fake = link ?? FakeLink();
  store.values['plexus'] = jsonEncode({'identity': base64Encode(List.filled(32, 1)), 'relay': 'https://relay.example.com', 'username': 'alice', 'token': 't', 'computers': [testComputer('DESK').toJson()], 'selected': 0, 'lock': lock, 'theme': 'dark', 'notify': notify, 'askedNotify': notify});
  final state = AppState(store: store, phone: device, clientFactory: PasswordRelay.new, makeLink: ({required relay, required token, required computer, required identity, open = openRelaySocket}) => fake);
  await state.load();
  await tester.pump();
  return (state, device, fake);
}

void lifecycle(WidgetTester tester, List<AppLifecycleState> states) => states.forEach(tester.binding.handleAppLifecycleStateChanged);
const leave = [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused], back = [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed];

void main() {
  setUpAll(loadFonts);
  setUp(() {
    final view = TestWidgetsFlutterBinding.instance.platformDispatcher.views.first;
    view.physicalSize = const Size(412 * 2, 892 * 2);
    view.devicePixelRatio = 2;
  });

  test('the lasting notification says what the island shows, closed and open', () {
    Json live(List<Json> rows, [LinkState state = LinkState.online]) => liveNotice(state: state, computer: 'DESK', sessions: rows);
    expect(live([]), {'active': false, 'going': false, 'attention': false, 'title': '已连接“DESK”', 'text': '没有正在进行的会话'});
    final one = live([row('A', 'running', percent: 67, level: 'warm')]);
    expect([one['active'], one['title'], one['text'], one['chip'], one['rings'], (one['rows'] as List).length, one['session']], [true, 'A', 'Claude · 上下文 67% · 工作中', '1 个工作中', [{'percent': 67, 'level': 'warm', 'state': 'running'}], 1, 'A-id']);
    final many = live([row('A', 'running', percent: 67), {...row('C', 'attention', percent: 88, level: 'high'), 'detail': '等待权限确认'}, row('B', 'running', client: 'codex'), row('E', 'maintaining', percent: 60), row('D', 'idle', percent: 12), {...row('F', 'idle', percent: 9), 'at': DateTime(2026, 12, 30, 9, 5).toUtc().toIso8601String()}]);
    expect([many['attention'], many['title'], many['text'], many['chip'], many['session']], [true, '1 等你确认 · 3 工作中 · 2 空闲', 'C', '1 个等你确认', 'C-id']);
    expect([for (final r in many['rings'] as List) (r['percent'], r['level'], r['state'])], [(67, 'normal', 'running'), (88, 'high', 'attention'), (null, 'normal', 'running')], reason: 'who waits comes in first, three at most, in the order of the island');
    expect([for (final r in many['rows'] as List) (r['name'], r['about'], r['word'])], [
      ('A', 'Claude · 上下文 67%', '工作中'), ('C', 'Claude · 等待权限确认', '等你确认'), ('B', 'Codex · 正在回复', '工作中'), ('E', 'Claude · 上下文 60%', '整理上下文'), ('D', 'Claude · 上下文 12%', '空闲'), ('F', 'Claude · 09:05', '空闲'),
    ], reason: 'every row of the island, in its order');
    final two = live([row('A', 'running', percent: 67), row('B', 'running', client: 'codex')]);
    expect([two['title'], two['text'], two['chip'], two['session'], two['going']], ['2 工作中', 'A、B', '2 个工作中', null, true]);
    final idle = live([row('A', 'idle', percent: 9), row('B', 'idle')]);
    expect([idle['active'], idle['going'], idle['title'], idle['chip'], idle['rings']], [true, false, '2 空闲', '2 个空闲', <Object>[]], reason: 'the island stays, with the logo');
    expect(live([row('A', 'quota')])['chip'], 'Plexus');
    expect([live([row('A', 'running')], LinkState.computerOffline)['title'], live([row('A', 'running')], LinkState.connecting)['active']], ['“DESK”不在线', false], reason: 'nothing stale is shown as going on');
  });

  test('each moment has its own words, and only Claude sessions can be opened', () {
    expect([for (final k in ['attention', 'done', 'maintaining']) alertNotice(alert(1, k, 'A'), 'r:1')['text']], ['Claude · 等你确认或回答', 'Claude · 这一轮已完成', 'Claude · 开始整理上下文']);
    final done = alertNotice({...alert(1, 'done', 'A'), 'percent': 42, 'level': 'warm'}, 'r:1');
    expect([done['chip'], done['percent'], done['level']], ['✓ 完成', 42, 'warm']);
    expect(alertNotice({...alert(1, 'attention', 'A'), 'text': 'Claude · 等待权限确认'}, 'r:1')['text'], 'Claude · 等待权限确认', reason: 'the words of the computer, if it sends them');
    final message = alertNotice(alert(2, 'message', 'B', client: 'codex', to: {'name': 'A'}), 'r:2');
    expect([message['title'], message['text'], message['session'], message['mark']], ['B', 'Codex · 给“A”发了一条消息', null, 'r:2']);
  });

  testWidgets('alerts reach the phone, missed ones too, and go away when answered', (tester) async {
    final link = FakeLink()..alerts = {'mark': 'r:3', 'missed': [alert(3, 'attention', 'A')], 'island': [row('A', 'attention')]};
    final (state, phone, _) = await signedIn(tester, link: link, phone: FakePhone()..marked = 'r:1');
    expect(link.calls.firstWhere((c) => c.$1 == 'alerts').$2, {'on': true, 'mark': 'r:1'});
    expect([phone.running, phone.alerts.single['title'], phone.marked, phone.shown!['chip']], [true, 'A', 'r:3', '1 个等你确认']);
    link.deliver({'ev': 'alert', 'mark': 'r:4', 'alert': alert(4, 'maintaining', 'A')});
    link.deliver({'ev': 'alert-closed', 'address': 'claude:A-id', 'n': 3});
    await tester.pump();
    expect([phone.alerts.length, phone.cancelled], [2, <String?>[]], reason: 'a newer notification of the session is not taken back');
    link.deliver({'ev': 'alert', 'mark': 'r:5', 'alert': alert(5, 'attention', 'B')});
    link.deliver({'ev': 'alert-closed', 'address': 'claude:B-id', 'n': 5});
    await tester.pump();
    expect([phone.cancelled, phone.marked], [['claude:B-id'], 'r:5']);
    final before = phone.lives;
    link.deliver({'ev': 'island', 'sessions': [row('A', 'attention')]});
    await tester.pump();
    expect(phone.lives, before, reason: 'the same again is not shown again');
    await state.setNotify(false);
    expect([phone.running, phone.cancelled.last, link.calls.lastWhere((c) => c.$1 == 'alerts').$2], [false, null, {'on': false}]);
    state.dispose();
  });

  testWidgets('off screen the connection only waits for alerts; back on screen everything is there again', (tester) async {
    final link = FakeLink()..listed = [session('main', 'working')];
    final (state, phone, _) = await signedIn(tester, link: link);
    await tester.pumpWidget(PlexusApp(app: state, authenticate: (_) async => true));
    lifecycle(tester, back);
    await settle(tester);
    phone.tapped = sessionId;
    await phone.onOpen();
    await settle(tester);
    expect(state.viewing, sessionId, reason: 'a tapped notification opens its session');
    expect(phone.cancelled, ['claude:$sessionId']);
    link.deliver({'ev': 'alert', 'mark': 'r:1', 'alert': {...alert(1, 'done', 'main'), 'address': 'claude:$sessionId'}});
    await tester.pump();
    expect([phone.alerts, phone.marked], [<Json>[], 'r:1'], reason: 'what is on screen needs no notification');

    link.calls.clear();
    lifecycle(tester, leave);
    await tester.pump(const Duration(seconds: 10));
    expect(link.calls, isEmpty, reason: 'a short look at another app changes nothing');
    await tester.pump(const Duration(seconds: 11));
    expect([link.resting, link.asked], [true, ['close', 'rest']]);
    link.deliver({'ev': 'alert', 'mark': 'r:2', 'alert': {...alert(2, 'done', 'main'), 'address': 'claude:$sessionId'}});
    await tester.pump();
    expect(phone.alerts.single['session'], sessionId);
    await phone.check('moved');
    expect([link.calls.last.$1, link.calls.last.$2], ['verify', {'moved': true}]);

    link.calls.clear();
    lifecycle(tester, back);
    await settle(tester);
    expect((link.resting, link.asked.toSet().containsAll(['open', 'sessions'])), (false, true));
    await tester.pumpWidget(const SizedBox());
    state.dispose();
    await tester.pump(const Duration(seconds: 30));
  });

  testWidgets('the session list is kept up to date from its changes', (tester) async {
    final link = FakeLink()..listed = [session('a', 'working'), session('b', 'idle')];
    final (state, _, _) = await signedIn(tester, link: link);
    state.foreground();
    await tester.pump();
    List<String> shown() => [for (final row in state.sessions!) '${row['name']} ${row['state']}'];
    link.deliver({'ev': 'sessions', 'set': [session('a', 'waiting')]});
    await tester.pump();
    expect(shown(), ['a waiting', 'b idle']);
    link.deliver({'ev': 'sessions', 'set': [session('c', 'idle')], 'order': ['c-id', 'a-id']});
    await tester.pump();
    expect(shown(), ['c idle', 'a waiting']);
    state.dispose();
  });

  testWidgets('the settings say what keeps notifications from opening up, and let the user see one', (tester) async {
    final (state, phone, _) = await signedIn(tester, phone: FakePhone()..obstacle = 'quiet'..asksFirst = true);
    await tester.pumpWidget(RepaintBoundary(key: const Key('shot'), child: PlexusApp(app: state, authenticate: (_) async => true)));
    lifecycle(tester, back);
    await settle(tester);
    await tester.tap(find.byTooltip('设置'));
    await settle(tester);
    expect(find.textContaining('悬浮通知'), findsOneWidget);
    await tester.tap(find.text('勿扰模式开着'));
    await tester.tap(find.text('试一下弹出'));
    await settle(tester);
    expect([phone.pages, phone.tries], [['quiet'], 1]);
    await shot(tester, 'settings-pop');
    phone
      ..obstacle = 'off'
      ..asksFirst = false;
    await state.refreshPhone();
    await settle(tester);
    expect((find.text('状态变化时不会弹出').evaluate().length, find.text('勿扰模式开着').evaluate().length, find.textContaining('悬浮通知').evaluate().length), (1, 0, 0));
    await tester.pumpWidget(const SizedBox());
    state.dispose();
    await tester.pump(const Duration(seconds: 30));
  });

  testWidgets('the open island can be switched off, and says what it still needs', (tester) async {
    final (state, phone, _) = await signedIn(tester, phone: FakePhone()..asksFirst = true..island = true..opens = false);
    await tester.pumpWidget(RepaintBoundary(key: const Key('shot'), child: PlexusApp(app: state, authenticate: (_) async => true)));
    lifecycle(tester, back);
    await settle(tester);
    await tester.tap(find.byTooltip('设置'));
    await settle(tester);
    (int, int, int) shown() => (find.text('还不能展开').evaluate().length, find.text('点会话时打不开应用').evaluate().length, find.textContaining('悬浮通知').evaluate().length);
    expect(shown(), (1, 0, 1));
    await tester.tap(find.text('还不能展开'));
    phone.overlay = true;
    await state.refreshPhone();
    await settle(tester);
    expect(shown(), (0, 1, 0), reason: 'one step after the other');
    await shot(tester, 'settings-island');
    await tester.tap(find.text('点会话时打不开应用'));
    await tester.tap(find.text('展开的灵动岛'));
    await settle(tester);
    expect([phone.pages, phone.island, shown()], [['overlay', 'background'], false, (0, 0, 1)]);
    await tester.pumpWidget(const SizedBox());
    state.dispose();
    await tester.pump(const Duration(seconds: 30));
  });

  testWidgets('without notifications the connection ends when the app is left', (tester) async {
    final (state, phone, link) = await signedIn(tester, notify: false);
    expect([phone.running, link.calls.firstWhere((c) => c.$1 == 'alerts').$2], [false, {'on': false}]);
    state.foreground();
    state.background();
    await tester.pump(const Duration(seconds: 21));
    expect((link.resting, link.asked.contains('rest')), (false, false));
    state.dispose();
  });

  testWidgets('the app asks once, in place, and an older Plexus is named as the reason', (tester) async {
    final link = FakeLink()..listed = [session('main', 'working', percent: 67)];
    final (state, phone, _) = await signedIn(tester, notify: false, link: link, phone: FakePhone(allow: false));
    await tester.pumpWidget(RepaintBoundary(key: const Key('shot'), child: PlexusApp(app: state, authenticate: (_) async => true)));
    lifecycle(tester, back);
    await settle(tester);
    await shot(tester, 'ask-notify');
    await tester.tap(find.text('开启通知'));
    await settle(tester);
    expect((state.notify, phone.running, find.text('开启通知').evaluate().length), (false, false, 0), reason: 'the system said no; it is not asked again here');
    phone.allow = true;
    link.alerts = null;
    await tester.tap(find.byTooltip('设置'));
    await settle(tester);
    await tester.tap(find.byType(Switch).first);
    await settle(tester);
    expect((state.notify, state.noticesUnsupported), (true, true));
    expect(find.textContaining('版本较旧'), findsOneWidget);
    await shot(tester, 'settings');
    await tester.pumpWidget(const SizedBox());
    state.dispose();
    await tester.pump(const Duration(seconds: 30));
  });

  testWidgets('the password is changed with the current one, mistakes are shown at their field', (tester) async {
    final (state, _, _) = await signedIn(tester);
    await tester.pumpWidget(RepaintBoundary(key: const Key('shot'), child: PlexusApp(app: state, authenticate: (_) async => true)));
    lifecycle(tester, back);
    await settle(tester);
    await tester.tap(find.byTooltip('设置'));
    await settle(tester);
    await tester.scrollUntilVisible(find.text('修改密码'), 200, scrollable: find.byType(Scrollable).last);
    await settle(tester);
    await tester.tap(find.text('修改密码'));
    await settle(tester);
    Future<void> submit(String current, String next, String again) async {
      for (final (key, text) in [('current', current), ('next', next), ('again', again)]) {
        await tester.enterText(find.byKey(Key(key)), text);
      }
      await tester.tap(find.byType(PrimaryButton));
      await settle(tester);
    }

    await submit('old password', 'seven77', 'seven77');
    expect(tester.widget<TextField>(find.byKey(const Key('next'))).decoration!.errorText, '至少 8 位');
    await submit('old password', 'new password', 'new passwort');
    expect(find.text('两次输入不一致'), findsOneWidget);
    await submit('wrong', 'new password', 'new password');
    expect(find.text('当前密码不正确。'), findsOneWidget);
    await shot(tester, 'password');
    expect(PasswordRelay.changes, isEmpty);
    await tester.tap(find.text('让其他设备重新登录'));
    await settle(tester);
    expect(find.textContaining('电脑也会退出'), findsOneWidget, reason: 'the consequence is said before it happens');
    await tester.tap(find.text('让其他设备重新登录'));
    await submit('old password', 'new password', 'new password');
    expect(PasswordRelay.changes, [('t', 'new password', false)]);
    expect(find.text('密码已修改'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    state.dispose();
    await tester.pump(const Duration(seconds: 30));
  });
}
