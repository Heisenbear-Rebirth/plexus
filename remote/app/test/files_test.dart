import 'dart:io';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plexus_remote/link/computer_link.dart';
import 'package:plexus_remote/link/noise.dart';
import 'package:plexus_remote/transfers.dart';
import 'package:plexus_remote/ui/files_page.dart';

import 'fake_link.dart';
import 'pages_test.dart' show frame, loadFonts, settle, shot;

const String docs = r'C:\Users\me\Documents';
Uint8List noise(int length) => Uint8List.fromList(List.generate(length, (i) => Random(i ~/ 7 + length).nextInt(256)));

/// A connection that is lost at a part, and comes back after a while.
void loses(FakeLink link, int at) => link.files.onPart = (offset) {
  if (offset != at) return;
  link.files.onPart = null;
  link.state = LinkState.connecting;
  Future<void>.delayed(const Duration(milliseconds: 20), () {
    link.state = LinkState.online;
    link.start();
  });
  throw const LinkException('连接中断，请看会话里的实际结果。');
};

FakeLink computer() => FakeLink()
  ..files.all.addAll({
    '$docs\\合同': null,
    '$docs\\合同\\扫描': null,
    '$docs\\合同\\扫描\\第 1 页.png': noise(70000),
    '$docs\\合同\\说明.txt': noise(20),
    '$docs\\年度总结.docx': noise(200000),
    '$docs\\login.ts': noise(900),
    '$docs\\封面.png': noise(64000),
    '$docs\\演示.mp4': noise(128001),
  });

void main() {
  group('on the way', () {
    test('a file is brought and fetched whole, also over a connection that breaks', () async {
      final link = computer(), bridge = FakeBridge(), transfers = Transfers(bridge), photo = noise(64000 * 9 + 5), source = MemorySource('照片.jpg', photo);
      loses(link, 64000 * 4);
      final up = transfers.bring(link, source, docs);
      await up.over;
      expect(link.files.all['$docs\\照片.jpg'], photo);
      expect((up.stage, up.moved, up.where, source.closed), (TransferStage.done, photo.length, '$docs\\照片.jpg', true));
      expect(link.asked.where((op) => op == 'file-state').length, 1, reason: 'it goes on, and does not begin again');
      final again = transfers.bring(link, MemorySource('照片.jpg', noise(5)), docs);
      await again.over;
      expect(again.where, '$docs\\照片.jpg (2)');
      expect(link.files.all['$docs\\照片.jpg'], photo, reason: 'nothing is replaced');
      loses(link, 64000 * 2);
      final down = transfers.fetch(link, '$docs\\照片.jpg', {'name': '照片.jpg', 'size': photo.length}, (_) => bridge.download('照片.jpg'));
      await down.over;
      expect(bridge.kept['照片.jpg'], photo);
      expect(down.moved, photo.length);
      await transfers.bring(link, MemorySource('空.txt', Uint8List(0)), docs).over;
      expect(link.files.all['$docs\\空.txt'], isEmpty);
    });

    test('never more on the way than a far server holds, and one file after the other', () async {
      final link = computer(), transfers = Transfers(FakeBridge());
      final all = [for (final n in ['a', 'b']) transfers.bring(link, MemorySource(n, noise(64000 * 20)), docs)];
      expect([for (final t in all) t.stage], [TransferStage.moving, TransferStage.waiting]);
      await Future.wait([for (final t in all) t.over]);
      final writes = [for (final (op, input) in link.calls) if (op == 'file-write') input['upload']];
      expect(writes, [...List.filled(20, 'u1'), ...List.filled(20, 'u2')]);
    });

    test('what does not arrive whole is given up, and so is what the user cancels', () async {
      final link = computer(), bridge = FakeBridge(), transfers = Transfers(bridge);
      link.files.onPart = (offset) {
        if (offset == 64000) link.files.all['$docs\\演示.mp4'] = noise(128001)..[0] ^= 1;
      };
      final down = transfers.download(link, '$docs\\演示.mp4', {'name': '演示.mp4'});
      await expectLater(down.over, throwsA(isA<LinkException>()));
      expect((down.stage, down.error, bridge.kept.containsKey('演示.mp4'), bridge.kept['演示.mp4']), (TransferStage.failed, '收到的文件不完整，没有保存。请重新传。', true, null));
      late Transfer up;
      link.files.onPart = (offset) {
        if (offset == 64000 * 3) transfers.cancel(up);
      };
      up = transfers.bring(link, MemorySource('b', noise(64000 * 20)), docs);
      final next = transfers.bring(link, MemorySource('c', noise(3)), docs);
      await expectLater(up.over, throwsA(isA<LinkException>()));
      await next.over;
      expect((up.stage, link.files.uploads.isEmpty, link.files.all.containsKey('$docs\\b')), (TransferStage.cancelled, true, false));
      final waiting = Transfers(bridge, patience: const Duration(milliseconds: 30)), gone = computer();
      gone.files.onPart = (_) {
        gone.state = LinkState.computerOffline;
        throw const LinkException('连接中断，请看会话里的实际结果。');
      };
      final lost = waiting.bring(gone, MemorySource('d', noise(9)), docs);
      await expectLater(lost.over, throwsA(isA<LinkException>()));
      expect(lost.error, '连接断开太久，没有传完。');
    });

    test('a folder travels with all that is in it, both ways', () async {
      final link = computer(), bridge = FakeBridge(), transfers = Transfers(bridge), here = await Directory.systemTemp.createTemp('plexus-files-');
      addTearDown(() => here.delete(recursive: true));
      final down = transfers.download(link, '$docs\\合同', {'name': '合同', 'dir': true});
      await down.over;
      expect(bridge.kept.keys, unorderedEquals(['合同/扫描/第 1 页.png', '合同/说明.txt']));
      expect((down.size, down.moved), (70020, 70020));
      await Directory('${here.path}/项目/src').create(recursive: true);
      await File('${here.path}/项目/src/a.txt').writeAsString('a');
      await File('${here.path}/项目/读我.md').writeAsString('读我');
      final up = (await transfers.bringPaths(link, ['${here.path}/项目', '${here.path}/gone'], docs)).single;
      await up.over;
      expect({for (final MapEntry(:key, :value) in link.files.all.entries) if (key.startsWith('$docs\\项目')) key.substring(docs.length + 1): value?.length}, {'项目': null, r'项目\src': null, r'项目\src\a.txt': 1, r'项目\读我.md': 6});
    }, skip: !Platform.isWindows && !Platform.isMacOS);

    test('a part travels as it is, next to its message', () {
      final a = KeyPair.generate(), plain = <Uint8List>[];
      expect(a.public.length, 32);
      final keys = Established(send: CipherState(Uint8List(32)), receive: CipherState(Uint8List(32)), payload: Uint8List(0), hash: Uint8List(32)), channel = SecureChannel(keys, plain.add), data = noise(64000);
      channel.send({'id': 7, 'op': 'file-write', 'offset': 0}, data);
      final got = channel.receive(plain.single)!;
      expect((got['id'], got['op'], listEquals(got['data'] as Uint8List, data)), (7, 'file-write', true));
      expect(() => channel.send({'id': 1}, Uint8List(65535)), throwsA(isA<NoiseException>()));
    });
  });

  group('on screen', () {
    setUpAll(loadFonts);
    Future<(FakeLink, FakeBridge, Transfers)> open(WidgetTester tester, {Brightness brightness = Brightness.light, bool folder = true, Size size = const Size(412, 892)}) async {
      tester.view
        ..physicalSize = size * 2
        ..devicePixelRatio = 2;
      addTearDown(tester.view.reset);
      final link = computer(), bridge = FakeBridge(), transfers = Transfers(bridge)..listen();
      addTearDown(transfers.dispose);
      await tester.pumpWidget(frame(folder ? FolderPage(link: link, transfers: transfers, path: docs, name: '文档') : FilesPage(link: link, transfers: transfers), brightness: brightness));
      await settle(tester);
      return (link, bridge, transfers);
    }

    test('sizes and times are short', () {
      final now = DateTime(2027, 1, 2, 20);
      expect([for (final n in [0, 999, 1000, 1536, 10 << 10, 5 << 20, 3 << 30, 2 << 40]) sizeText(n)], ['0 字节', '999 字节', '1.0 KB', '1.5 KB', '10 KB', '5.0 MB', '3.0 GB', '2.0 TB']);
      expect([for (final t in [DateTime(2027, 1, 2, 9, 5), DateTime(2027, 1, 1, 9, 5), DateTime(2026, 12, 31)]) timeText(t.millisecondsSinceEpoch, now)], ['今天 09:05', '1月1日 09:05', '2026年12月31日']);
    });

    testWidgets('a phone looks into folders, keeps files, and brings its own', (tester) async {
      final (link, bridge, transfers) = await open(tester, folder: false);
      await shot(tester, 'files-places');
      await tester.tap(find.text('文档'));
      await settle(tester);
      expect(find.text('年度总结.docx'), findsOneWidget);
      await shot(tester, 'files-folder');
      await tester.tap(find.text('封面.png'));
      await settle(tester);
      await shot(tester, 'files-one');
      await tester.runAsync(() async {
        await tester.tap(find.text('存到手机的“下载”'));
        await Future<void>.delayed(const Duration(milliseconds: 60));
      });
      await settle(tester);
      expect(bridge.kept['封面.png']?.length, 64000);
      expect(find.text('已存到“下载”，并核对无误'), findsOneWidget);
      await shot(tester, 'files-kept');
      await tester.tap(find.text('打开'));
      expect(bridge.shown, ['content://kept']);
      await tester.longPress(find.text('login.ts'));
      await settle(tester);
      await tester.tap(find.text('合同'));
      await settle(tester);
      expect(find.text('已选 2 项'), findsOneWidget);
      await shot(tester, 'files-chosen');
      await tester.runAsync(() async {
        await tester.tap(find.text('存到手机 · 2 项'));
        await Future<void>.delayed(const Duration(milliseconds: 80));
      });
      await settle(tester);
      expect(bridge.kept.keys, containsAll(['login.ts', '合同/扫描/第 1 页.png', '合同/说明.txt']));
      bridge.picks = [MemorySource('IMG_0001.jpg', noise(70000))];
      await tester.runAsync(() async {
        await tester.tap(find.byTooltip('从手机存入'));
        await Future<void>.delayed(const Duration(milliseconds: 60));
      });
      await settle(tester);
      expect(link.files.all.containsKey('$docs\\IMG_0001.jpg'), true);
      expect(find.text('IMG_0001.jpg'), findsNWidgets(2), reason: 'in the folder, and at the bottom as what was brought');
      expect(transfers.active, isEmpty);
      await tester.tap(find.bySemanticsLabel('收起'));
      await settle(tester);
      expect(find.byType(LinearProgressIndicator), findsNothing);
    });

    testWidgets('a folder that cannot be read says why', (tester) async {
      final (link, _, _) = await open(tester, brightness: Brightness.dark);
      await shot(tester, 'files-dark');
      link.files.all.clear();
      await tester.tap(find.byTooltip('刷新'));
      await settle(tester);
      expect(find.text('这个文件夹是空的。'), findsOneWidget);
    });

    testWidgets('on a Mac rows are chosen, dragged out, and files dropped in', (tester) async {
      debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
      try {
        final (link, bridge, _) = await open(tester, size: const Size(900, 620));
        expect(bridge.accepts, [true]);
        // A press of the mouse, that much later than the start.
        Future<TestGesture> press(String name, int at) async {
          final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
          await mouse.down(tester.getCenter(find.text(name)), timeStamp: Duration(milliseconds: at));
          return mouse;
        }

        await (await press('login.ts', 0)).up();
        await tester.pump(const Duration(milliseconds: 400));
        await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
        await (await press('合同', 1000)).up();
        await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
        await settle(tester);
        await shot(tester, 'files-mac');
        final drag = await press('合同', 2000);
        await drag.moveBy(const Offset(3, 0));
        expect(bridge.dragged, isEmpty);
        await drag.moveBy(const Offset(30, 10));
        await drag.up();
        expect(bridge.dragged, [(name: '合同', folder: true), (name: 'login.ts', folder: false)]);
        await tester.runAsync(() => bridge.promise(1, '/Users/me/Desktop/login.ts'));
        expect(bridge.kept['/Users/me/Desktop/login.ts']?.length, 900);
        bridge.hover(true);
        await settle(tester);
        expect(find.text('存到“文档”'), findsOneWidget);
        await shot(tester, 'files-mac-drop');
        await tester.runAsync(() async {
          final here = await File('${Directory.systemTemp.path}/plexus-drop.txt').writeAsString('hi');
          bridge.drop([here.path]);
          await Future<void>.delayed(const Duration(milliseconds: 120));
          await here.delete();
        });
        await settle(tester);
        expect(link.files.all['$docs\\plexus-drop.txt'], [104, 105]);
        await tester.pump(const Duration(seconds: 1));
        for (var i = 0; i < 2; i++) {
          await (await press('合同', 5000 + i * 120)).up();
          await tester.pump(const Duration(milliseconds: 40));
        }
        await settle(tester);
        expect(find.text('说明.txt'), findsOneWidget, reason: 'a double click opens a folder');
        await tester.pumpWidget(const SizedBox());
        expect(bridge.accepts.last, false, reason: 'nothing is taken where there is no folder');
      } finally {
        debugDefaultTargetPlatformOverride = null;
      }
    });
  });
}
