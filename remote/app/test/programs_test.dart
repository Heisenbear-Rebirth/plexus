import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plexus_remote/link/computer_link.dart';
import 'package:plexus_remote/session_model.dart';
import 'package:plexus_remote/ui/programs_page.dart';
import 'package:plexus_remote/ui/widgets.dart';

import 'fake_link.dart';
import 'pages_test.dart' show frame, loadFonts, settle, shot;

Json window(String id, String title, String name, [List<Json> sessions = const []]) => {'id': id, 'program': name, 'name': name, 'title': title, 'icon': 'k$name', 'sessions': sessions};
Json told() => {
  'windows': [
    window('w1', 'login.ts - api - Visual Studio Code', 'Visual Studio Code', [{'id': 'main', 'name': '登录限速', 'busy': true}, {'id': 'b', 'name': '评审', 'busy': false}]),
    window('w2', 'site - Visual Studio Code', 'Visual Studio Code', [{'id': 'c', 'name': '首页', 'busy': false}]),
    window('w3', '年度总结.docx', 'Word'),
  ],
  'tray': [{'id': 't1', 'name': '安全软件托盘程序', 'icon': null, 'first': false}, {'id': 't2', 'name': '网盘', 'icon': null, 'first': true, 'open': true}],
  'icons': <String, dynamic>{},
};

void main() {
  setUpAll(loadFonts);
  setUp(() => TestWidgetsFlutterBinding.instance.platformDispatcher.views.first
    ..physicalSize = const Size(412 * 2, 892 * 2)
    ..devicePixelRatio = 2);

  Future<FakeLink> open(WidgetTester tester, {Brightness brightness = Brightness.light}) async {
    final link = FakeLink()..programs = told();
    await tester.pumpWidget(frame(ProgramsPage(link: link), brightness: brightness));
    await settle(tester);
    return link;
  }

  Iterable<Json> closed(FakeLink link) => link.calls.where((c) => c.$1 == 'programs-close').map((c) => c.$2);

  testWidgets('windows are chosen and closed, and work in them is never stopped unasked', (tester) async {
    final link = await open(tester);
    expect(find.text('login.ts - api'), findsOneWidget);
    expect(find.text('Visual Studio Code · 1 个会话还没有结束'), findsOneWidget);
    expect(find.byType(PrimaryButton), findsNothing);
    await shot(tester, 'programs');
    await tester.tap(find.text('年度总结.docx'));
    await settle(tester);
    link.closing = [{'id': 'w3', 'name': '年度总结.docx', 'state': 'open'}];
    await tester.tap(find.text('关闭 1 个窗口'));
    await settle(tester);
    expect(closed(link).single, {'ids': ['w3'], 'despite': false});
    expect(find.text('“年度总结.docx”没有关闭，可能在等你保存或确认。'), findsOneWidget);
    await tester.tap(find.text('login.ts - api'));
    await settle(tester);
    await shot(tester, 'programs-chosen');
    await tester.tap(find.text('关闭 2 个窗口'));
    await settle(tester);
    expect(find.textContaining('“登录限速”还没有结束，关闭会中断它。'), findsOneWidget);
    await shot(tester, 'programs-confirm');
    await tester.tap(find.text('取消'));
    await settle(tester);
    expect(closed(link).length, 1, reason: 'the user changed their mind');
    link
      ..closing = [{'id': 'w1', 'name': 'x', 'state': 'closed'}, {'id': 'w3', 'name': 'y', 'state': 'closed'}]
      ..programs = (told()..['windows'] = [told()['windows'][1]]);
    await tester.tap(find.text('关闭 2 个窗口'));
    await settle(tester);
    await tester.tap(find.text('仍然关闭'));
    await settle(tester);
    expect(closed(link).last, {'ids': ['w1', 'w3'], 'despite': true});
    expect((find.text('年度总结.docx').evaluate().length, find.byType(PrimaryButton).evaluate().length, find.textContaining('没有关闭').evaluate().length), (0, 0, 0));
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a tray program is left alone, ends first, or ends now', (tester) async {
    final link = await open(tester, brightness: Brightness.dark);
    await tester.tap(find.text('安全软件托盘程序'));
    await settle(tester);
    expect(find.text('关机时不去动它，由 Windows 处理。'), findsOneWidget);
    await shot(tester, 'programs-tray');
    await tester.tap(find.byType(Toggle));
    await settle(tester);
    expect(link.calls.last.$1, 'programs-first');
    expect((link.calls.last.$1, link.calls.last.$2.toString()), ('programs-first', {'program': 't1', 'on': true}.toString()));
    expect(find.text('关机前会先请它自己退出。'), findsOneWidget);
    link.closing = [{'id': 't1', 'name': '安全软件托盘程序', 'state': 'open'}];
    await tester.tap(find.text('现在退出'));
    await settle(tester);
    expect(find.textContaining('没有退出。有些程序不允许这样退出'), findsOneWidget);
    await tester.tap(find.text('网盘')); // It has a window open as well.
    await settle(tester);
    expect(find.text('窗口开着，会一起关闭'), findsOneWidget);
    await shot(tester, 'programs-tray-open');
    link.closing = [{'id': 't2', 'name': '网盘', 'state': 'closed'}];
    await tester.tap(find.text('现在退出'));
    await settle(tester);
    link.failure = const LinkException('没能读取电脑上的程序。');
    await tester.tap(find.byTooltip('刷新'));
    await settle(tester);
    expect(find.text('没能读取电脑上的程序。'), findsOneWidget);
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });
}
