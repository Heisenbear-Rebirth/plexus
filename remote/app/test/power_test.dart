import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plexus_remote/app_state.dart';
import 'package:plexus_remote/session_model.dart';

import 'arrange_test.dart' show asked, end, home, layoutOf;
import 'fake_link.dart';
import 'pages_test.dart' show loadFonts, settle, shot;

Json power({String phase = 'off', bool afterWork = false, bool available = true, num? left, Json? result, String title = '', String detail = ''}) => {
  'available': available, 'phase': phase, 'source': null, 'afterWork': afterWork, 'left': left, 'total': 60000, 'busy': <Json>[], 'quietLeft': null, 'apps': <Json>[], 'result': result, 'view': <String, dynamic>{'title': title, 'detail': detail},
};

void main() {
  setUpAll(loadFonts);
  setUp(() {
    final view = TestWidgetsFlutterBinding.instance.platformDispatcher.views.first;
    view.physicalSize = const Size(412 * 2, 892 * 2);
    view.devicePixelRatio = 2;
  });

  Future<(AppState, FakeLink)> page(WidgetTester tester, Json? now, {String theme = 'dark'}) async {
    final (state, link) = await home(tester, layout: layoutOf(), theme: theme);
    link.power = now;
    await state.refresh();
    await settle(tester);
    return (state, link);
  }

  testWidgets('the computer is turned off after a question, and the countdown can be stopped here', (tester) async {
    final (state, link) = await page(tester, power());
    await tester.tap(find.byTooltip('关机'));
    await settle(tester);
    await shot(tester, 'power');
    await tester.tap(find.text('现在关机'));
    await settle(tester);
    expect(link.calls.last.$2, isEmpty, reason: 'asked first');
    expect(find.textContaining('还没有完成工作，关机会中断它们'), findsOneWidget);
    await shot(tester, 'power-confirm');
    link.power = power(phase: 'asking', left: 60000, title: '电脑即将关机', detail: '手机发来了关机请求。');
    await tester.tap(find.widgetWithText(FilledButton, '关机'));
    await settle(tester);
    asked(link, 'shutdown', {'action': 'now'});
    expect((find.text('现在关机').evaluate().length, find.textContaining('秒后关机').evaluate().length), (0, 1), reason: 'the sheet has gone, the card says how long');
    await shot(tester, 'power-countdown');
    link.power = power();
    await tester.tap(find.text('不关机'));
    await settle(tester);
    asked(link, 'shutdown', {'action': 'cancel'});
    expect(find.textContaining('秒后关机'), findsNothing);
    await end(tester, state);
  });

  testWidgets('the switch is the computer’s own, and a failure is told', (tester) async {
    final (state, link) = await page(tester, power(), theme: 'light');
    await tester.tap(find.byTooltip('关机'));
    await settle(tester);
    link.power = power(afterWork: true, title: '任务结束后关机', detail: '“数据清洗”等你处理。');
    await tester.tap(find.text('任务全部结束后关机'));
    await settle(tester);
    asked(link, 'shutdown', {'action': 'after-work', 'enabled': true});
    await shot(tester, 'power-armed');
    await tester.tapAt(const Offset(200, 60));
    await settle(tester);
    expect(find.text('任务结束后关机'), findsOneWidget);
    await shot(tester, 'power-waiting');
    final phone = state.phone as FakePhone, failed = power(result: {'at': '2026-12-30T12:00:00Z', 'text': 'VS Code 没有退出。'}, title: '电脑没有关机', detail: 'VS Code 没有退出。');
    link.deliver({'ev': 'shutdown', 'shutdown': failed});
    await settle(tester);
    expect((find.text('电脑没有关机').evaluate().length, phone.alerts.length), (1, 0), reason: 'on screen no notification is needed');
    state
      ..notify = true
      ..background();
    link.deliver({'ev': 'shutdown', 'shutdown': failed});
    link.deliver({'ev': 'shutdown', 'shutdown': {...failed, 'result': {'at': '2026-12-30T13:00:00Z', 'text': 'Grok Build 没有退出。'}}});
    await tester.pump();
    expect((phone.alerts.length, phone.alerts.single['text']), (1, 'Grok Build 没有退出。'), reason: 'each failure once');
    state.foreground();
    await end(tester, state);
  });

  testWidgets('without the desktop app, or with an older Plexus, nothing is offered', (tester) async {
    final (state, link) = await page(tester, power(available: false));
    await tester.tap(find.byTooltip('关机'));
    await settle(tester);
    await tester.tap(find.text('现在关机'));
    await settle(tester);
    expect((link.calls.last.$2.isEmpty, find.textContaining('桌面应用没有运行').evaluate().length), (true, 1));
    await end(tester, state);
    final (older, _) = await page(tester, null);
    expect(find.byTooltip('关机'), findsNothing);
    await end(tester, older);
  });
}
