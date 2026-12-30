import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plexus_remote/session_model.dart';
import 'package:plexus_remote/ui/mail_page.dart';

import 'fake_link.dart';
import 'pages_test.dart' show frame, loadFonts, settle, shot;

Json letter(int n, String text, {String from = '前端', String to = '接口', String status = 'submitted', String label = '已发送到会话', int minutes = 5, List<Json> choices = const [], String note = ''}) => {
  'id': 'm$n', 'at': DateTime.now().subtract(Duration(minutes: minutes)).toUtc().toIso8601String(), 'status': status, 'label': label, 'preview': text, 'text': '$text。', 'error': null, 'detail': null, 'note': note, 'choices': choices,
  'from': {'client': 'claude', 'name': from, 'address': from == '前端' ? 'claude:$sessionId' : 'codex:x'}, 'to': {'client': 'codex', 'name': to, 'address': to == '前端' ? 'claude:$sessionId' : 'codex:x'},
};

void main() {
  setUpAll(loadFonts);
  setUp(() {
    final view = TestWidgetsFlutterBinding.instance.platformDispatcher.views.first;
    view.physicalSize = const Size(412 * 2, 892 * 2);
    view.devicePixelRatio = 2;
  });

  Future<FakeLink> page(WidgetTester tester, List<Json> mail, {String? session, Brightness brightness = Brightness.dark}) async {
    final link = FakeLink()..mail = mail;
    await tester.pumpWidget(frame(MailPage(link: link, session: session, name: session == null ? null : '前端'), brightness: brightness));
    await settle(tester);
    return link;
  }

  const held = [{'action': 'send', 'label': '发送这条'}, {'action': 'discard', 'label': '忽略这条'}];

  testWidgets('messages are listed by day, can be narrowed down, and new ones unfold on top', (tester) async {
    final long = '登录接口改成了先校验令牌再查用户，返回值多了 expiresAt，前端请一起更新，并把旧字段的兼容代码删掉';
    final link = await page(tester, [letter(1, long), letter(2, '收到，今天改完', from: '接口', to: '前端', minutes: 9), letter(3, '等你确认后再发', status: 'held', label: '已保留，未发送', minutes: 12, choices: held), letter(4, '很久以前的', minutes: 60 * 24 * 400)]);
    expect(link.calls.first.$1, 'mail');
    expect(link.calls.first.$2, {'unsent': false, 'limit': 40});
    expect(find.text('已保留，未发送'), findsOneWidget);
    expect(find.text('已发送到会话'), findsNothing, reason: 'what arrived needs no word');
    await shot(tester, 'mail');
    final first = tester.getTopLeft(find.text(long)).dy;
    link.mail = [letter(5, '新来的一条', minutes: 0), ...link.mail];
    link.deliver({'ev': 'mail'});
    await tester.pump();
    await tester.pump();
    expect(tester.getTopLeft(find.text(long)).dy, moreOrLessEquals(first, epsilon: 2), reason: 'nothing jumps');
    await settle(tester);
    expect(tester.getTopLeft(find.text(long)).dy - first, greaterThan(40));

    await tester.tap(find.text('未送达'));
    await settle(tester);
    expect((find.text('等你确认后再发').evaluate().length, find.text(long).evaluate().length, link.calls.last.$2['unsent']), (1, 0, true));
    await tester.tap(find.text('全部'));
    await tester.enterText(find.byType(TextField), '今天改完');
    await settle(tester);
    await settle(tester);
    expect((find.text('收到，今天改完').evaluate().length, find.text('新来的一条').evaluate().length), (1, 0));
    await tester.enterText(find.byType(TextField), '没有这样的话');
    await settle(tester);
    await settle(tester);
    expect(find.text('没有匹配的通信。'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    expect(link.asked.last, 'mail-close');
  });

  testWidgets('a held message is read in full and decided about', (tester) async {
    final link = await page(tester, [letter(3, '等你确认后再发', status: 'held', label: '已保留，未发送', choices: held, note: '这条消息不会自动发送，等你决定。')], session: sessionId, brightness: Brightness.light);
    expect((link.calls.first.$2['session'], find.text('发给 ').evaluate().length), (sessionId, 1), reason: 'of one session, only the other side is named');
    await tester.tap(find.text('等你确认后再发'));
    await settle(tester);
    expect((find.text('等你确认后再发。').evaluate().length, find.text('发送方 · Claude').evaluate().length), (1, 1));
    await shot(tester, 'letter');
    await tester.tap(find.text('忽略这条'));
    await settle(tester);
    expect(link.asked, isNot(contains('mail-decide')), reason: 'asked first');
    await tester.tap(find.text('取消'));
    await settle(tester);
    await tester.tap(find.text('发送这条'));
    await settle(tester);
    expect(link.calls.last.$1, 'mail-decide');
    expect(link.calls.last.$2, {'message': 'm3', 'action': 'send'});
    expect((find.text('等待发送').evaluate().length, find.text('发送这条').evaluate().length), (1, 0));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('older messages come on request', (tester) async {
    final link = await page(tester, [for (var i = 0; i < 60; i++) letter(i, '第 $i 条', minutes: 60 * 24 * 3 + i)]);
    await tester.scrollUntilVisible(find.text('显示更早的通信'), 600, scrollable: find.byType(Scrollable).first);
    await tester.tap(find.text('显示更早的通信'));
    await settle(tester);
    expect(link.calls.last.$2['limit'], 80);
    await tester.scrollUntilVisible(find.text('第 59 条'), 600, scrollable: find.byType(Scrollable).first);
    await settle(tester);
    expect(find.text('显示更早的通信'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });
}
