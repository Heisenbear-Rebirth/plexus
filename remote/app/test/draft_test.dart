import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plexus_remote/draft.dart';
import 'package:plexus_remote/link/computer_link.dart';
import 'package:plexus_remote/ui/session_page.dart';

import 'fake_link.dart';
import 'pages_test.dart' show frame, loadFonts, settle;

void main() {
  setUpAll(loadFonts);
  setUp(DraftSync.forget);

  Future<FakeLink> open(WidgetTester tester, {String? text = '', FakeLink? again}) async {
    final link = again ?? FakeLink()
      ..draft ??= text == null ? null : {'text': text, 'revision': 1};
    await tester.pumpWidget(frame(SessionPage(key: UniqueKey(), link: link, session: session('main', 'idle'))));
    await settle(tester);
    return link;
  }

  TextEditingController box(WidgetTester tester) => tester.widget<TextField>(find.byType(TextField)).controller!;
  List<String> sent(FakeLink link) => [for (final (op, input) in link.calls) if (op == 'draft') input['text'] as String];

  testWidgets('what was written on the computer is there, and goes on both ways', (tester) async {
    final link = await open(tester, text: '在电脑上写的');
    expect(box(tester).text, '在电脑上写的');
    expect(sent(link), isEmpty, reason: 'it is the same already');
    await tester.enterText(find.byType(TextField), '在电脑上写的，手机接着写');
    expect(sent(link), isEmpty, reason: 'not with each letter');
    await settle(tester);
    expect(sent(link), ['在电脑上写的，手机接着写']);
    link.writes('全部改了');
    await settle(tester);
    expect(box(tester).text, '全部改了');
    link.writes('');
    await settle(tester);
    expect((box(tester).text, sent(link).length), ('', 1), reason: 'sent from the computer');
  });

  testWidgets('the caret stays where it was', (tester) async {
    final link = await open(tester, text: 'ab cd');
    box(tester).selection = const TextSelection.collapsed(offset: 2);
    link.writes('ab cd ef');
    await settle(tester);
    expect(box(tester).selection.extentOffset, 2);
    link.writes('x');
    await settle(tester);
    expect(box(tester).selection.extentOffset, 1);
  });

  testWidgets('what is being written here is never replaced', (tester) async {
    final link = await open(tester);
    await tester.enterText(find.byType(TextField), '手机');
    link.writes('电脑');
    await settle(tester);
    expect(box(tester).text, '电脑\n\n手机', reason: 'both are kept');
    expect(link.draft!['text'], '电脑\n\n手机');
    // An input method has not finished its word.
    box(tester).value = const TextEditingValue(text: '电脑\n\n手机', selection: TextSelection.collapsed(offset: 6), composing: TextRange(start: 4, end: 6));
    link.writes('别处的字');
    await settle(tester);
    expect(box(tester).text, '电脑\n\n手机');
    box(tester).value = const TextEditingValue(text: '电脑\n\n手机', selection: TextSelection.collapsed(offset: 6));
    await settle(tester);
    expect(box(tester).text, '别处的字', reason: 'it left everything as it was');
  });

  testWidgets('without a connection it waits, and is kept when the page closes', (tester) async {
    final link = await open(tester, text: '旧');
    link
      ..state = LinkState.connecting
      ..start();
    await tester.pump();
    box(tester).text = '旧，路上写的';
    await settle(tester);
    expect(sent(link), isEmpty);
    link
      ..state = LinkState.online
      ..start();
    await settle(tester);
    expect(sent(link), ['旧，路上写的']);
    await tester.enterText(find.byType(TextField), '马上关掉');
    await tester.pumpWidget(const SizedBox());
    await settle(tester);
    expect(sent(link).last, '马上关掉', reason: 'closing the page does not lose the last words');
    await open(tester, again: link);
    expect(box(tester).text, '马上关掉');
  });

  testWidgets('sending empties it everywhere', (tester) async {
    final link = await open(tester, text: '发出去');
    await tester.tap(find.bySemanticsLabel('Send message'));
    await settle(tester);
    expect((box(tester).text, link.draft!['text'], link.lastAct()['text']), ('', '', '发出去'));
  });

  testWidgets('a computer that keeps no message boxes is not asked', (tester) async {
    final link = await open(tester, text: null);
    await tester.enterText(find.byType(TextField), '只在这里');
    await settle(tester);
    expect(sent(link), isEmpty);
    await tester.pumpWidget(const SizedBox());
    await open(tester, again: link);
    expect(box(tester).text, '只在这里');
  });
}
