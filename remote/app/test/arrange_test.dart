import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plexus_remote/app_state.dart';
import 'package:plexus_remote/link/computer_link.dart';
import 'package:plexus_remote/main.dart';
import 'package:plexus_remote/session_model.dart';
import 'package:plexus_remote/ui/motion.dart';
import 'package:plexus_remote/ui/text_size.dart';

import 'fake_link.dart';
import 'pages_test.dart' show loadFonts, openSession, settle, shot;

Json row(String name, String state, {String client = 'claude', String folder = 'api', num? percent, int minutes = 3}) => {...session(name, state, folder: folder, percent: percent, minutes: minutes), 'client': client, 'address': '$client:${name == 'main' ? sessionId : '$name-id'}'};
Json member(Json row) => {'address': row['address'], 'name': row['name'], 'client': row['client'], 'folder': row['folder']};
final List<Json> rows = [row('main', 'working', percent: 67), row('评审', 'idle', client: 'codex', percent: 23, minutes: 40), row('数据清洗', 'waiting', folder: 'etl', percent: 88, minutes: 1), row('旧会话', 'offline', minutes: 9000)];
Json layoutOf() => {
  'directories': [{'id': 'd1', 'name': 'api', 'members': [rows[0]['address'], rows[1]['address'], rows[3]['address']]}, {'id': 'd2', 'name': 'etl', 'members': [rows[2]['address']]}, {'id': 'd3', 'name': 'empty', 'members': <String>[]}],
  'groups': [{'id': 'g1', 'name': '发布', 'revision': 4, 'members': [member(rows[0]), member(rows[1])]}, {'id': 'g2', 'name': '论文', 'revision': 1, 'members': [{'address': 'claude:lost', 'name': '找不到的', 'client': 'claude', 'folder': 'x'}]}],
  'restart': <Json>[],
};

Future<(AppState, FakeLink)> home(WidgetTester tester, {Json? layout, String theme = 'dark'}) async {
  final store = MemoryStore(), link = FakeLink()..listed = rows..layout = layout, computer = testComputer();
  store.values['plexus'] = jsonEncode({'identity': base64Encode(List.filled(32, 1)), 'relay': 'https://relay.example.com', 'username': 'alice', 'token': 't', 'computers': [computer.toJson()], 'selected': 0, 'lock': false, 'theme': theme, 'askedNotify': true});
  final state = AppState(store: store, phone: FakePhone(), makeLink: ({required relay, required token, required computer, required identity, open = openRelaySocket}) => link);
  await tester.runAsync(state.load);
  await tester.pumpWidget(RepaintBoundary(key: const Key('shot'), child: PlexusApp(app: state, authenticate: (_) async => true)));
  state.foreground();
  await settle(tester);
  return (state, link);
}

void asked(FakeLink link, String op, Json input) {
  expect(link.calls.last.$1, op);
  expect(link.calls.last.$2, input);
}

Future<void> end(WidgetTester tester, AppState state) async {
  await tester.pumpWidget(const SizedBox());
  state.dispose();
}

void main() {
  setUpAll(loadFonts);
  setUp(() {
    final view = TestWidgetsFlutterBinding.instance.platformDispatcher.views.first;
    view.physicalSize = const Size(412 * 2, 892 * 2);
    view.devicePixelRatio = 2;
  });

  testWidgets('the largest text breaks no page of a phone', (tester) async {
    final (state, _) = await home(tester, layout: layoutOf(), theme: 'light');
    await state.setTextSize(1.5);
    await settle(tester);
    await shot(tester, 'phone-text-home');
    await tester.tap(find.text('main').first);
    await settle(tester);
    await shot(tester, 'phone-text-session');
    final pages = tester.state<NavigatorState>(find.byType(Navigator).first)..popUntil((route) => route.isFirst);
    await settle(tester);
    unawaited(pages.push(MaterialPageRoute<void>(builder: (_) => TextSizePage(app: state))));
    await settle(tester);
    await shot(tester, 'phone-text-page');
    final slider = tester.getRect(find.byType(Slider));
    await tester.dragFrom(slider.centerRight - const Offset(24, 0), Offset(-slider.width / 2 + 24, 0));
    await settle(tester);
    expect(state.textSize, 1.1);
    await end(tester, state);
  });

  testWidgets('the list can be arranged by state, directory and group, and remembers which', (tester) async {
    final (state, link) = await home(tester, layout: layoutOf());
    expect(link.calls.firstWhere((c) => c.$1 == 'sessions').$2, {'differences': true, 'all': true});
    expect(find.text('工作中'), findsOneWidget);
    expect(find.textContaining('Codex · api'), findsOneWidget, reason: 'sessions of other programs are named');
    await shot(tester, 'home-state');
    await tester.tap(find.text('目录'));
    await settle(tester);
    expect((state.view, find.text('等你处理').evaluate().length, find.text('最近 30 天没有会话。').evaluate().length), ('directories', 1, 1));
    expect(tester.getTopLeft(find.text('api')).dy, lessThan(tester.getTopLeft(find.text('empty')).dy));
    await shot(tester, 'home-directories');
    await tester.tap(find.text('api'));
    await settle(tester);
    await settle(tester);
    expect(find.text('旧会话'), findsNothing, reason: 'folded away');
    // Dragged, not tapped: the mark follows and goes on in the direction of the throw.
    await tester.fling(find.text('目录'), const Offset(90, 0), 900);
    await settle(tester);
    expect(state.view, 'groups');
    expect(find.text('找不到的'), findsOneWidget);
    expect(find.text('api · 电脑上没有找到'), findsNothing);
    await shot(tester, 'home-groups');
    await tester.tap(find.text('评审'));
    await settle(tester);
    expect(find.text('Codex 会话只能在电脑上操作'), findsOneWidget);
    final saved = jsonDecode((state.store as MemoryStore).values['plexus']!) as Json;
    expect(saved['view'], 'groups');
    expect(saved['folded'], ['directory:d1']);
    await end(tester, state);
  });

  testWidgets('an older Plexus shows the list as before', (tester) async {
    final (state, _) = await home(tester);
    expect(find.text('分组'), findsNothing);
    expect(find.text('数据清洗'), findsOneWidget);
    await end(tester, state);
  });

  testWidgets('a group is made, changed, put in order and deleted', (tester) async {
    final (state, link) = await home(tester, layout: layoutOf());
    await tester.tap(find.text('分组'));
    await settle(tester);
    await tester.tap(find.text('新建分组'));
    await settle(tester);
    expect(tester.widget<TextButton>(find.widgetWithText(TextButton, '保存')).onPressed, isNull, reason: 'it needs a name');
    await tester.enterText(find.byKey(const Key('group-name')), ' 新的 ');
    await tester.tap(find.text('数据清洗'));
    await tester.tap(find.text('评审'));
    await settle(tester);
    await shot(tester, 'group-new');
    await tester.tap(find.text('保存'));
    await settle(tester);
    asked(link, 'group-save', {'group': null, 'revision': 0, 'name': '新的', 'members': ['claude:数据清洗-id', 'codex:评审-id']});
    expect(find.text('新建分组'), findsOneWidget, reason: 'back on the list');

    await tester.tap(find.bySemanticsLabel('编辑分组 发布'));
    await settle(tester);
    await tester.tap(find.text('main'));
    await tester.pump();
    await tester.tap(find.text('保存'));
    await settle(tester);
    asked(link, 'group-save', {'group': 'g1', 'revision': 4, 'name': '发布', 'members': ['codex:评审-id']});

    // A long press on a row lifts it within its group, on a heading the whole group.
    var finger = await tester.startGesture(tester.getCenter(find.text('评审')));
    await tester.pump(const Duration(milliseconds: 700));
    await finger.moveBy(const Offset(0, -40));
    await tester.pump(const Duration(milliseconds: 100));
    await finger.moveBy(const Offset(0, -40));
    await settle(tester);
    await shot(tester, 'group-lifted');
    await finger.up();
    await settle(tester);
    expect(link.calls.last.$2['members'], ['codex:评审-id', 'claude:$sessionId']);
    finger = await tester.startGesture(tester.getCenter(find.text('发布')));
    await tester.pump(const Duration(milliseconds: 700));
    for (var i = 0; i < 6; i++) {
      await finger.moveBy(const Offset(0, 40));
      await tester.pump(const Duration(milliseconds: 60));
    }
    await finger.up();
    await settle(tester);
    asked(link, 'group-order', {'ids': ['g2', 'g1']});

    await tester.tap(find.bySemanticsLabel('编辑分组 论文'));
    await settle(tester);
    await tester.scrollUntilVisible(find.text('删除分组'), 200, scrollable: find.byType(Scrollable).first);
    await tester.tap(find.text('删除分组'));
    await settle(tester);
    await tester.tap(find.widgetWithText(FilledButton, '删除'));
    await settle(tester);
    asked(link, 'group-remove', {'group': 'g2', 'revision': 1});
    await end(tester, state);
  });

  testWidgets('what waits after a restart is asked on the phone too', (tester) async {
    final layout = layoutOf()..['restart'] = [{'id': 'r1', 'revision': 2, 'bootId': 'b', 'address': 'claude:$sessionId', 'client': 'claude', 'name': 'main', 'work': '接续上下文维护', 'connected': true, 'later': false}];
    final (state, link) = await home(tester, layout: layout);
    await shot(tester, 'home-restart');
    await tester.tap(find.text('接续上下文维护'));
    await settle(tester);
    await shot(tester, 'restart');
    link.layout = layoutOf();
    await tester.tap(find.text('接续'));
    await settle(tester);
    asked(link, 'restart', {'bootId': 'b', 'action': 'approve', 'items': [{'id': 'r1', 'revision': 2}]});
    expect(find.text('Plexus 重启后等你确认接续'), findsNothing);
    await end(tester, state);
  });

  testWidgets('a maintenance that stopped is handled where the session is', (tester) async {
    final cycle = {'id': 'c1', 'state': 'needs_attention', 'title': '维护需要确认', 'description': '尚未确认这一步是否完成。已有文档可以保留，检查后继续，无需从头开始。', 'hint': null, 'stages': ['保存进度', '整理上下文', '恢复任务'], 'index': 2, 'waits': true, 'primary': {'action': 'retry', 'label': '继续恢复任务'}, 'more': [{'action': 'cancel-release', 'label': '结束维护并发送待处理消息'}, {'action': 'cancel-hold', 'label': '结束维护，待处理消息先不发'}]};
    final link = await openSession(tester, status: {'cycle': cycle, 'waitingMessages': 3});
    expect(find.text('整理上下文需要你处理'), findsOneWidget);
    await shot(tester, 'maintenance-banner');
    await tester.tap(find.text('处理'));
    await tester.pump(const Duration(milliseconds: 900));
    await settle(tester);
    await shot(tester, 'maintenance');
    await tester.tap(find.text('继续恢复任务'));
    await settle(tester);
    asked(link, 'maintenance', {'session': sessionId, 'cycle': 'c1', 'action': 'retry'});
    await tester.tap(find.text('结束维护，待处理消息先不发'));
    await settle(tester);
    expect(link.calls.last.$2['action'], 'retry', reason: 'ending it is asked first');
    await tester.tap(find.widgetWithText(FilledButton, '结束维护'));
    await settle(tester);
    expect(link.calls.last.$2['action'], 'cancel-hold');
    link.set({'cycle': null, 'waitingMessages': 3, 'heldMessages': 3});
    await settle(tester);
    await shot(tester, 'held');
    await tester.tap(find.text('全部忽略'));
    await settle(tester);
    await tester.tap(find.widgetWithText(FilledButton, '全部忽略'));
    await settle(tester);
    asked(link, 'held', {'session': sessionId, 'action': 'discard', 'count': 3});
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  test('a spring arrives without overshooting unless it may bounce, and keeps its speed', () {
    final calm = Spring()..offset = 100, lively = Spring(bounce: .3)..offset = 100;
    var lowest = 0.0;
    for (var i = 0; i < 120; i++) {
      calm.step(1 / 60);
      lively.step(1 / 60);
      expect(calm.offset, greaterThanOrEqualTo(0));
      lowest = lively.offset < lowest ? lively.offset : lowest;
    }
    expect((calm.still, lively.still, lowest < -1), (true, true, true));
    final one = Spring()..offset = 100, many = Spring()..offset = 100;
    one.step(.2);
    for (var i = 0; i < 20; i++) {
      many.step(.01);
    }
    expect((one.offset - many.offset).abs(), lessThan(.001), reason: 'the same at any frame rate');
  });
}
