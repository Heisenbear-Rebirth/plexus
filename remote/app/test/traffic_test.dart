import 'dart:convert';
import 'dart:io';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plexus_remote/session_model.dart';
import 'package:plexus_remote/ui/theme.dart';
import 'package:plexus_remote/ui/traffic_page.dart';

import 'arrange_test.dart' show end;
import 'desk_test.dart' show choose, desk, labelled, mac;
import 'fake_link.dart';
import 'pages_test.dart' show frame, loadFonts, settle, shot;

final Json reports = jsonDecode(File('test/fixtures/traffic.json').readAsStringSync()) as Json;
Json answer(Json input) => reports[input['at'] == '2026-12-27' ? 'before' : input['period']] as Json;

void main() {
  setUpAll(loadFonts);

  // test/traffic-pane.test.mjs holds the page on the computer to the same words and numbers.
  test('amounts, the height of the chart and names are those of the computer', () {
    expect([0, 1, 960, 1000, 9960, 99940, 99960, 999499, 999500, 1234567, 53.3e6, 999.4e6, 999.5e6, 1.234e9, 20e9, 123.4e9].map((n) => Traffic.bytes(n.toDouble())), ['0 KB', '0.1 KB', '1 KB', '1 KB', '10 KB', '99.9 KB', '100 KB', '999 KB', '1 MB', '1.2 MB', '53.3 MB', '999 MB', '1 GB', '1.23 GB', '20 GB', '123 GB']);
    expect([0.0, 1000.0, 2001.0, 220e6, 300e6, 301e6, 900e6, 1.9e9].map(Traffic.top), [1000, 1000, 3000, 300e6, 300e6, 400e6, 1000e6, 2e9].map((n) => closeTo(n, 1)));
    Traffic of(String period, String from, String to, [String today = '2027-01-01']) => Traffic({'period': period, 'from': from, 'to': to, 'today': today, 'first': null, 'days': 0, 'bars': <dynamic>[], 'totals': (reports['day'] as Json)['totals']});
    final day = of('day', '2026-12-31', '2026-12-31'), week = of('week', '2026-12-28', '2027-01-03'), month = of('month', '2026-12-01', '2026-12-31');
    expect([day, of('day', '2026-12-31', '2026-12-31', '2026-12-31'), of('day', '2026-12-31', '2026-12-31', '2027-01-05'), week, of('week', '2026-12-28', '2027-01-03', '2027-01-04'), month].map((t) => t.title), ['昨天 · 12月31日 周四', '今天 · 12月31日 周四', '12月31日 周四', '本周 · 12月28日 – 1月3日', '12月28日 – 1月3日', '2026年12月']);
    expect([day.barName(9), week.barName(4), month.barName(30)], ['9:00 – 10:00', '1月1日 周五', '12月31日 周四']);
    expect([[0, 5, 18].map(day.tick).join(','), [0, 1, 2, 3, 4, 5, 6].map(week.tick).join(), [0, 1, 7, 28].map(month.tick).join(',')], ['0时,,18时', '一二三四五六日', '1,,8,29']);
    expect([week.before, week.after], ['2026-12-27', '2027-01-04']);
  });

  testWidgets('a phone shows the week, one bar at a tap, other ranges, and goes back in time', (tester) async {
    tester.view
      ..physicalSize = const Size(412 * 2, 892 * 2)
      ..devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    for (final brightness in Brightness.values) {
      final link = FakeLink()..traffic = answer;
      await tester.pumpWidget(frame(TrafficPage(link: link), brightness: brightness));
      await settle(tester);
      final week = Traffic(reports['week'] as Json), total = Traffic.bytes(Traffic.sum(week.all));
      for (final text in [week.title, total, '日均 ${Traffic.bytes(week.mean!)}', '接收 ${Traffic.bytes(week.received(2))} · 发送 ${Traffic.bytes(week.sent(2))}']) {
        expect(find.text(text), findsOneWidget, reason: text);
      }
      await shot(tester, 'traffic-week-${brightness.name}');

      final chart = find.bySemanticsLabel('流量图'), left = tester.getTopLeft(chart), slot = (tester.getSize(chart).width - 58) / 7;
      await tester.tapAt(left + Offset(slot * 3.5, 60));
      await settle(tester);
      expect(find.text('12月31日 周四'), findsOneWidget);
      expect(find.text(Traffic.bytes(Traffic.sum(week.bars[3]))), findsOneWidget);
      await shot(tester, 'traffic-chosen-${brightness.name}');
      await tester.tapAt(left + Offset(slot * 3.5, 60));
      await settle(tester);
      expect(find.text(week.title), findsOneWidget, reason: 'the same again shows all');
      await tester.tapAt(left + Offset(slot * 6.5, 60));
      await settle(tester);
      expect(find.text(week.title), findsOneWidget, reason: 'nothing has happened on Sunday yet');

      await tester.tap(labelled('往后'), warnIfMissed: false);
      await settle(tester);
      expect(link.calls, hasLength(1), reason: 'not into the future');
      await tester.tap(labelled('往前'));
      await settle(tester);
      expect(find.text('12月21日 – 12月27日'), findsOneWidget);
      await tester.tap(find.text('月'));
      await settle(tester);
      expect(link.calls.last.$2, {'period': 'month', 'at': '2026-12-21'}, reason: 'the month around the week that was on screen');
      await shot(tester, 'traffic-month-${brightness.name}');
      link.dispose();
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('a computer that does not count yet says so', (tester) async {
    final link = FakeLink();
    await tester.pumpWidget(frame(TrafficPage(link: link)));
    await settle(tester);
    expect(find.text('这个应用的版本较新，请先更新电脑上的 Plexus。'), findsOneWidget);
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a Mac opens it from the settings, and the pointer shows a bar', (tester) async {
    tester.view
      ..physicalSize = const Size(1120 * 2, 760 * 2)
      ..devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    for (final theme in ['light', 'dark']) {
      final (state, link, _) = await desk(tester, theme: theme);
      link.traffic = answer;
      await tester.tap(labelled('设置'));
      await settle(tester);
      await tester.scrollUntilVisible(find.text('流量统计'), 200, scrollable: find.byType(Scrollable).last);
      await choose(tester, '流量统计');
      await tester.tap(find.text('天').last);
      await settle(tester);
      final chart = find.bySemanticsLabel('流量图'), slot = (tester.getSize(chart).width - 58) / 24, mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await shot(tester, 'mac-traffic-$theme');
      await mouse.addPointer(location: Offset.zero);
      await mouse.moveTo(tester.getTopLeft(chart) + Offset(slot * 12.5, 80));
      await settle(tester);
      expect(find.text('12:00 – 13:00'), findsOneWidget);
      await mouse.moveTo(Offset.zero);
      await settle(tester);
      expect(find.text('今天 · 1月1日 周五'), findsOneWidget);
      await mouse.removePointer();
      await end(tester, state);
    }
    expect(onMac, isTrue);
  }, variant: mac);
}
