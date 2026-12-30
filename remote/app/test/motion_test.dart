import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plexus_remote/link/computer_link.dart';
import 'package:plexus_remote/session_model.dart';
import 'package:plexus_remote/ui/motion.dart';
import 'package:plexus_remote/ui/widgets.dart';
import 'package:plexus_remote/ui/working_line.dart';

import 'fake_link.dart';
import 'pages_test.dart' show frame, loadFonts, openSession, settle, shot;

/// Where something is in every frame of the next second.
Future<List<double>> path(WidgetTester tester, double Function() where) async {
  final places = <double>[];
  for (var i = 0; i < 60; i++) {
    await tester.pump(const Duration(milliseconds: 16));
    places.add(where());
  }
  return places;
}

double widest(List<double> places, double start) => [for (var i = 0; i < places.length; i++) (places[i] - (i == 0 ? start : places[i - 1])).abs()].reduce(math.max);

void main() {
  setUpAll(loadFonts);
  setUp(() {
    final view = TestWidgetsFlutterBinding.instance.platformDispatcher.views.first;
    view.physicalSize = const Size(412 * 2, 892 * 2);
    view.devicePixelRatio = 2;
  });

  final Json command = {'k': 'c1', 't': 'tool', 'name': 'Bash', 'subject': 'Run the checks', 'state': 'running', 'sign': r'$', 'in': ['node look.mjs']};
  List<String> keysOf(FakeLink link) => [for (final i in link.items) (i as Json)['k'] as String];

  testWidgets('a new step pushes the rest up while the working line stands still', (tester) async {
    final link = await openSession(tester, status: {'busy': true, 'turnStartedAt': DateTime.now().millisecondsSinceEpoch});
    await settle(tester);
    final last = find.text('Compacted · auto · from 156k tokens'), line = find.byType(WorkingLine), before = tester.getTopLeft(line).dy, start = tester.getTopLeft(last, warnIfMissed: false).dy;
    link.patch({'set': [command], 'order': [...keysOf(link), 'c1']});
    await tester.pump();
    expect(tester.getTopLeft(line).dy, moreOrLessEquals(before, epsilon: .6), reason: 'nothing jumps in the first frame');
    final lines = <double>[], places = await path(tester, () {
      lines.add(tester.getTopLeft(line).dy);
      return tester.getTopLeft(last, warnIfMissed: false).dy;
    });
    expect(lines.every((y) => (y - before).abs() < .6), true, reason: 'the working line does not move: $lines');
    expect(start - places.last, greaterThan(60));
    expect([for (var i = 1; i < places.length; i++) places[i] <= places[i - 1] + .01].every((up) => up), true, reason: 'one way only');
    expect(widest(places, start), lessThan((start - places.last) * .2), reason: 'spread over many frames');

    // The same row grows when its output comes, and its dot changes; again no jump.
    final top = tester.getTopLeft(last).dy;
    link.patch({'set': [{...command, 'state': 'done', 'status': '6 lines', 'out': ['a\nb\nc\nd\ne\nf']}]});
    final growing = await path(tester, () => tester.getTopLeft(last).dy);
    expect((top - growing.last > 60, widest(growing, top) < (top - growing.last) * .2, (tester.getTopLeft(line).dy - before).abs() < .6), (true, true, true));
    expect(tester.binding.transientCallbackCount, 0, reason: 'at rest again');
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a call that is still being written shows as in the panel and turns into the call', (tester) async {
    final link = await openSession(tester, status: {'busy': true, 'turnStartedAt': DateTime.now().millisecondsSinceEpoch});
    link.patch({'set': [{'k': 'c1', 't': 'tool', 'name': 'Bash', 'subject': 'Writing the command…', 'state': 'writing', 'note': '12 lines so far'}], 'order': [...keysOf(link), 'c1']});
    await settle(tester);
    expect(find.textContaining('Writing the command…', findRichText: true), findsOneWidget);
    expect(find.text('12 lines so far'), findsOneWidget);
    await shot(tester, 'writing');
    final row = tester.element(find.text('12 lines so far')).findAncestorStateOfType<State<Unfold>>();
    link.patch({'set': [command]});
    await settle(tester);
    expect(find.text('12 lines so far'), findsNothing);
    expect(tester.element(find.text('node look.mjs')).findAncestorStateOfType<State<Unfold>>(), same(row), reason: 'one row from beginning to end');
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a row that is taken back folds away, and the ones after it keep theirs', (tester) async {
    final link = await openSession(tester), keys = keysOf(link);
    link.patch({'set': [command, {'k': 't2', 't': 'text', 'text': 'after it'}], 'order': [...keys, 'c1', 't2']});
    await settle(tester);
    final row = tester.element(find.text('after it', findRichText: true)).findAncestorStateOfType<State<Unfold>>();
    link.patch({'order': [...keys, 't2']});
    await tester.pump(const Duration(milliseconds: 32));
    expect(find.text('node look.mjs'), findsOneWidget, reason: 'on its way out');
    await settle(tester);
    await settle(tester);
    expect(find.text('node look.mjs'), findsNothing);
    expect(tester.element(find.text('after it', findRichText: true)).findAncestorStateOfType<State<Unfold>>(), same(row));
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a sent prompt is there at once and Claude’s record takes its place', (tester) async {
    final link = await openSession(tester), keys = keysOf(link);
    await tester.enterText(find.byType(TextField), 'go on');
    await tester.pump();
    await tester.tap(find.bySemanticsLabel('Send message'));
    await tester.pump();
    await settle(tester);
    final uuid = link.lastAct()['request'] as String, bubble = tester.element(find.text('go on')).findAncestorStateOfType<State<Unfold>>();
    link.patch({'set': [{'k': uuid, 't': 'user', 'text': 'go on', 'at': '2026-12-30T10:00:00Z'}], 'order': [...keys, uuid], 'status': link.status = {...link.status, 'busy': true}});
    await settle(tester);
    expect(find.text('go on'), findsOneWidget);
    expect(tester.element(find.text('go on')).findAncestorStateOfType<State<Unfold>>(), same(bubble), reason: 'the same bubble');

    // While Claude works it waits in the queue, first as one on its way.
    await tester.enterText(find.byType(TextField), 'and then this');
    await tester.pump();
    await tester.tap(find.bySemanticsLabel('Send message'));
    await settle(tester);
    expect(find.text('Sending…'), findsOneWidget);
    link.set({'queue': [{'uuid': link.lastAct()['request'], 'text': 'and then this', 'images': 0}]});
    await settle(tester);
    expect((find.text('and then this').evaluate().length, find.text('Sending…').evaluate().length), (1, 0));
    link.failure = const LinkException('没有收到 Claude 的确认，请看会话里的实际结果。');
    await tester.enterText(find.byType(TextField), 'lost');
    await tester.pump();
    await tester.tap(find.bySemanticsLabel('Send message'));
    await settle(tester);
    await settle(tester);
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, 'lost');
    expect(find.text('lost'), findsOneWidget, reason: 'only in the box again');
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('after an interruption what is known stays and what is new unfolds', (tester) async {
    final link = await openSession(tester), keys = keysOf(link), known = find.text('Compacted · auto · from 156k tokens');
    link.patch({'set': [command], 'order': [...keys, 'c1']});
    await settle(tester);
    await settle(tester);
    final row = tester.element(known).findAncestorStateOfType<State<Unfold>>(), place = tester.getTopLeft(known).dy;
    link.items = [...link.items, command, {'k': 't2', 't': 'text', 'text': 'while you were away'}];
    link
      ..state = LinkState.connecting
      ..start();
    await tester.pump();
    link
      ..state = LinkState.online
      ..start();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 16));
    expect((place - tester.getTopLeft(known).dy).abs(), lessThan(6), reason: 'no jump');
    await settle(tester);
    expect(tester.element(known).findAncestorStateOfType<State<Unfold>>(), same(row));
    expect((find.text('node look.mjs').evaluate().length, find.text('while you were away', findRichText: true).evaluate().length), (1, 1));
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('what is opened by hand stays under the finger', (tester) async {
    final link = await openSession(tester);
    link.patch({'set': [{...command, 'state': 'done', 'status': '30 lines', 'fold': true, 'out': [List.generate(20, (i) => 'out $i').join('\n')]}], 'order': [...keysOf(link), 'c1']});
    await settle(tester);
    await settle(tester);
    final row = find.textContaining('Run the checks', findRichText: true), place = tester.getTopLeft(row).dy;
    await tester.tap(row);
    final places = await path(tester, () => tester.getTopLeft(row).dy);
    expect(places.every((y) => (y - place).abs() < 1), true, reason: '$places');
    expect(find.textContaining('out 0', findRichText: true), findsOneWidget);
    await tester.tap(find.bySemanticsLabel('回到底部'));
    await settle(tester);
    await settle(tester);
    expect(tester.state<ScrollableState>(find.descendant(of: find.byType(CustomScrollView), matching: find.byType(Scrollable)).first).position.extentAfter, lessThan(1));
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a long request leaves its answers in view above the keyboard', (tester) async {
    final link = await openSession(tester);
    tester.view.viewInsets = const FakeViewPadding(bottom: 380 * 2);
    addTearDown(tester.view.resetViewInsets);
    link.set({'busy': true, 'permissions': [{'id': 'p', 'kind': 'tool', 'title': 'Allow write to a.txt?', 'no': 'No', 'always': null, 'path': 'a.txt', 'description': '', 'diff': [for (var i = 1; i < 90; i++) ['+', i, 'line $i']]}]});
    for (var i = 0; i < 30; i++) {
      await tester.pump(const Duration(milliseconds: 16));
      expect(tester.takeException(), isNull, reason: 'never more than fits');
    }
    await settle(tester);
    for (final answer in ['Yes', 'No']) {
      expect(tester.getBottomLeft(find.text(answer)).dy, lessThan(892 - 380), reason: answer);
    }
    expect(tester.getTopLeft(find.text('Allow write to a.txt?')).dy, greaterThan(56 + 64), reason: 'some of the conversation stays in view');
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a command runs when picked, unless it takes words', (tester) async {
    final link = await openSession(tester);
    Future<void> pick(String name) async {
      await tester.tap(find.bySemanticsLabel('Show command menu'));
      await settle(tester);
      if (name == '/usage') await shot(tester, 'commands');
      await tester.tap(find.textContaining(name, findRichText: true).last);
      await settle(tester);
    }

    await tester.enterText(find.byType(TextField), ''); // The draft of an earlier test is still there.
    await pick('/usage');
    expect((link.lastAct()['action'], link.lastAct()['text']), ('send', '/usage'));
    await pick('/compact');
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, '/compact ');
    await tester.enterText(find.byType(TextField), '');
    await pick('/model');
    expect(find.text('Effort'), findsOneWidget, reason: 'the phone has its own sheet for it');
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('rows that change places fold and unfold, and the rest only slide', (tester) async {
    Widget list(String order) => frame(Align(alignment: Alignment.topCenter, child: LiveColumn(children: [for (final name in order.split('')) SizedBox(key: ValueKey(name), height: 40, child: Text(name))])));
    await tester.pumpWidget(list('abcd'));
    final start = tester.getTopLeft(find.text('c')).dy;
    await tester.pumpWidget(list('bcda'));
    expect(tester.getTopLeft(find.text('c')).dy, start);
    expect(find.text('a'), findsNWidgets(2));
    final places = await path(tester, () => tester.getTopLeft(find.text('c')).dy);
    expect((places.last, widest(places, start) < 9), (40.0, true));
    expect(find.text('a'), findsOneWidget);
    await tester.pumpWidget(list('bd'));
    await settle(tester);
    await settle(tester);
    expect((tester.getTopLeft(find.text('d')).dy, find.text('a').evaluate().length), (40.0, 0));
  });

  testWidgets('with animations switched off things only fade', (tester) async {
    Widget box(bool there) => MaterialApp(home: MediaQuery(data: const MediaQueryData(disableAnimations: true), child: Align(alignment: Alignment.topCenter, child: Column(children: [Presence(child: there ? const SizedBox(height: 50, child: Text('x')) : null), const Text('below')]))));
    await tester.pumpWidget(box(false));
    await tester.pumpWidget(box(true));
    expect(tester.getTopLeft(find.text('below')).dy, 50);
    await settle(tester);
    var value = 'a';
    await tester.pumpWidget(frame(StatefulBuilder(builder: (context, set) => Center(child: SizedBox(width: 300, child: Choice(options: const {'a': 'A', 'b': 'B', 'c': 'C'}, value: value, onChanged: (v) => set(() => value = v)))))));
    final finger = await tester.startGesture(tester.getCenter(find.text('A')));
    for (var i = 0; i < 12; i++) {
      await finger.moveBy(const Offset(17, 0));
      await tester.pump(const Duration(milliseconds: 40));
    }
    expect(value, 'a', reason: 'not before the finger lets go');
    await tester.pump(const Duration(milliseconds: 300));
    await finger.up();
    await settle(tester);
    expect(value, 'c');
  });
}
