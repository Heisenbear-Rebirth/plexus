import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plexus_remote/link/computer_link.dart';
import 'package:plexus_remote/ui/thresholds.dart';

import 'fake_link.dart';
import 'pages_test.dart' show loadFonts, openSession, settle, shot;

void main() {
  setUpAll(loadFonts);
  setUp(() {
    final view = TestWidgetsFlutterBinding.instance.platformDispatcher.views.first;
    view.physicalSize = const Size(412 * 2, 892 * 2);
    view.devicePixelRatio = 2;
  });

  Future<FakeLink> opened(WidgetTester tester, {Map<String, dynamic>? status, Brightness brightness = Brightness.dark}) async {
    final link = await openSession(tester, status: {'thresholds': {'soft': 50, 'hard': 80, 'revision': 3}, ...?status}, brightness: brightness);
    await tester.tap(find.byTooltip('Plexus'));
    await tester.pump(const Duration(milliseconds: 900));
    await settle(tester);
    return link;
  }

  Finder knob(String label) => find.byWidgetPredicate((w) => w is Semantics && w.properties.slider == true && w.properties.label == label);
  Future<void> open(WidgetTester tester) async {
    await tester.tap(find.text('整理阈值'));
    await settle(tester);
    await tester.ensureVisible(find.byType(ThresholdTrack));
    await settle(tester);
  }

  testWidgets('a threshold follows the finger, stops before the other one, and is saved on release', (tester) async {
    final link = await opened(tester);
    expect(find.text('空闲 50% · 优先 80%'), findsOneWidget);
    await open(tester);
    expect(find.text('现在 59%'), findsOneWidget);
    expect(find.text('现在已超过“空闲时整理”，手上的工作结束后就会整理。'), findsOneWidget);
    await shot(tester, 'thresholds');
    final width = tester.getSize(find.byType(ThresholdTrack)).width, begin = tester.getCenter(knob('空闲时整理'));
    // Taken a little beside the knob: it keeps that distance instead of jumping to the finger.
    final finger = await tester.startGesture(begin + const Offset(9, 4));
    await finger.moveBy(const Offset(20, 0));
    await tester.pump();
    final held = tester.getCenter(knob('空闲时整理')).dx;
    expect(held, moreOrLessEquals(begin.dx, epsilon: 1), reason: 'recognised, not moved');
    await finger.moveBy(Offset(width * .15, 0));
    await tester.pump();
    expect(tester.getCenter(knob('空闲时整理')).dx - held, moreOrLessEquals(width * .15, epsilon: .5));
    expect(link.asked, isNot(contains('thresholds')), reason: 'nothing is sent while it is held');
    expect(find.text('松手后自动保存。'), findsOneWidget);
    await shot(tester, 'thresholds-held');
    await finger.moveBy(Offset(width * .5, 0));
    await tester.pump();
    expect(tester.getCenter(knob('空闲时整理')).dx, lessThan(begin.dx + width * .29 + 24), reason: 'it resists at the other threshold');
    await finger.up();
    await settle(tester);
    expect(link.calls.where((c) => c.$1 == 'thresholds').single.$2, {'session': sessionId, 'soft': 79, 'hard': 80, 'revision': 3});
    expect(tester.getCenter(knob('空闲时整理')).dx, moreOrLessEquals(begin.dx + width * .29, epsilon: 1));
    expect((find.text('已保存。').evaluate().length, find.text('空闲 79% · 优先 80%').evaluate().length), (1, 1));

    // Both are close now: the direction says which one is meant.
    final between = (tester.getCenter(knob('空闲时整理')) + tester.getCenter(knob('优先整理'))) / 2;
    await tester.dragFrom(between, Offset(width * .15, 0));
    await settle(tester);
    final last = link.calls.lastWhere((c) => c.$1 == 'thresholds').$2;
    expect((last['soft'], last['revision'], (last['hard'] as int) > 82), (79, 4, true));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a refused change goes back, and a change on the computer shows at once', (tester) async {
    final link = await opened(tester, brightness: Brightness.light, status: {'autoCompact': false});
    await open(tester);
    expect(find.text('打开自动管理后，才会按阈值整理。'), findsOneWidget);
    await shot(tester, 'thresholds-light');
    link.failure = const LinkException('电脑上刚改过这个设置，请看最新的数值再调。');
    await tester.drag(knob('优先整理'), const Offset(-60, 0));
    await settle(tester);
    expect((find.text('空闲 50% · 优先 80%').evaluate().length, find.text('电脑上刚改过这个设置，请看最新的数值再调。').evaluate().length), (1, 1));
    link.set({'thresholds': {'soft': 42.5, 'hard': 70, 'revision': 9}});
    await settle(tester);
    expect(find.text('空闲 42.5% · 优先 70%'), findsOneWidget);
    link.failure = null;
    final handle = tester.ensureSemantics();
    tester.semantics.increase(find.semantics.byLabel('优先整理'));
    await settle(tester);
    expect(link.calls.last.$2, {'session': sessionId, 'soft': 42.5, 'hard': 71, 'revision': 9});
    handle.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('an older Plexus has no thresholds to show', (tester) async {
    await opened(tester, status: {'thresholds': null});
    expect((find.text('整理阈值').evaluate().length, find.text('自动管理').evaluate().length), (0, 1));
    await tester.pumpWidget(const SizedBox());
  });
}
