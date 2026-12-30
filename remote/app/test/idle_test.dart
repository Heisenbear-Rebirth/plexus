import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_link.dart';
import 'pages_test.dart' show openSession, settle;

/// Frames drawn in five seconds while nothing happens.
Future<int> frames(WidgetTester tester) async {
  var count = 0;
  for (var i = 0; i < 100; i++) {
    if (tester.binding.hasScheduledFrame) count++;
    await tester.pump(const Duration(milliseconds: 50));
  }
  return count;
}

void main() {
  testWidgets('a page where nothing happens draws nothing', (tester) async {
    final link = await openSession(tester);
    await settle(tester);
    expect(SchedulerBinding.instance.transientCallbackCount, 0, reason: 'no animation is running');
    expect(await frames(tester), lessThanOrEqualTo(1));
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a working session draws ten steps per loop of its dots, not every frame of the screen', (tester) async {
    final link = await openSession(tester, status: {'busy': true, 'turnStartedAt': DateTime.now().millisecondsSinceEpoch});
    await settle(tester);
    expect(await frames(tester), lessThan(50));
    link.dispose();
    await tester.pumpWidget(const SizedBox());
  });
}
