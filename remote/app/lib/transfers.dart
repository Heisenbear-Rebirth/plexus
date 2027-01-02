import 'dart:async';
import 'dart:collection';
import 'dart:convert' show ByteConversionSink;
import 'dart:io';
import 'dart:math' as math;

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';

import 'file_bridge.dart';
import 'link/computer_link.dart';
import 'session_model.dart';
import 'ui/theme.dart' show onMac;

enum TransferStage { waiting, moving, checking, done, failed, cancelled }

/// One file, or one folder with what is in it, on its way.
class Transfer {
  Transfer._(this.name, {required this.up, this.size = 0});
  final String name;

  /// To the computer.
  final bool up;
  int size, moved = 0;
  TransferStage stage = TransferStage.waiting;
  String? error;

  /// Where it is now: on this device, or on the computer.
  String? where;
  final Completer<void> _over = Completer();

  /// Done, failed or cancelled; fails with the reason if it did not get there.
  Future<void> get over => _over.future;
  bool get active => stage.index < TransferStage.done.index;
  double? get progress => stage == TransferStage.waiting ? null : size == 0 ? 1 : moved / size;
}

class _Cancelled implements Exception {
  const _Cancelled();
}

/// Brings files to the computer and fetches them, one after the other, over the
/// encrypted connection. After a lost connection each goes on where it was.
/// What arrives is compared as a whole with what was sent.
class Transfers extends ChangeNotifier {
  Transfers(this.bridge, {this.patience = const Duration(minutes: 10)});
  final FileBridge bridge;

  /// How long to wait for the connection to come back.
  final Duration patience;
  final List<Transfer> all = [];
  final Queue<(Transfer, Future<void> Function())> _queue = Queue();
  bool _running = false, _disposed = false;

  /// As the computer hands them out, and how many are on their way at a time:
  /// enough for a far server, and less than it keeps for a slow phone.
  static const int part = 64000, _ahead = 6;
  DateTime _told = DateTime(0);

  List<Transfer> get active => [for (final t in all) if (t.active) t];

  void _say({bool now = true}) {
    if (_disposed) return;
    final time = DateTime.now();
    if (!now && time.difference(_told) < const Duration(milliseconds: 100)) return;
    _told = time;
    notifyListeners();
  }

  void cancel(Transfer t) {
    if (!t.active) return;
    final waiting = t.stage == TransferStage.waiting;
    t.stage = TransferStage.cancelled;
    if (waiting && !t._over.isCompleted) t._over.completeError(const LinkException('已取消。'));
    _say();
  }

  /// Takes what is over off the list.
  void tidy() {
    all.removeWhere((t) => !t.active);
    _say();
  }

  Transfer _add(Transfer t, Future<void> Function() work) {
    t._over.future.ignore();
    // One that is over makes room for the new ones.
    if (active.isEmpty) all.clear();
    all.add(t);
    _queue.add((t, work));
    _say();
    unawaited(_run());
    return t;
  }

  Future<void> _run() async {
    if (_running) return;
    _running = true;
    while (_queue.isNotEmpty && !_disposed) {
      final (t, work) = _queue.removeFirst();
      if (!t.active) continue;
      t.stage = TransferStage.moving;
      _say();
      try {
        await work();
        _still(t);
        t.stage = TransferStage.done;
        t._over.complete();
      } catch (e) {
        if (t.stage != TransferStage.cancelled) {
          if (e is! LinkException) debugPrint('Plexus: a transfer failed: $e');
          t.stage = TransferStage.failed;
          t.error = switch (e) {
            LinkException(:final message) || FileBridgeException(:final message) => message,
            FileSystemException(osError: final OSError os) when os.errorCode == 28 => '$_here的存储空间不足。',
            FileSystemException() => '$_here上不能读写这个文件。',
            _ => '没有传完，请重试。',
          };
        }
        t._over.completeError(LinkException(t.error ?? '已取消。'));
      }
      _say();
    }
    _running = false;
  }

  String get _here => onMac ? '这台 Mac' : '手机';
  void _still(Transfer t) {
    if (t.stage == TransferStage.cancelled || _disposed) throw const _Cancelled();
  }

  /// Runs this, and once more whenever the connection was lost in between.
  Future<T> _steady<T>(ComputerLink link, Transfer t, Future<T> Function(bool again) work) async {
    for (var again = false; ; again = true) {
      _still(t);
      try {
        return await work(again);
      } on LinkException {
        if (link.state == LinkState.online || link.state == LinkState.closed) rethrow;
      }
      final back = Completer<void>();
      void look() {
        if (!back.isCompleted && (link.state == LinkState.online || link.state == LinkState.closed || !t.active)) back.complete();
      }

      link.addListener(look);
      addListener(look);
      try {
        look();
        await back.future.timeout(patience, onTimeout: () => throw const LinkException('连接断开太久，没有传完。'));
      } finally {
        link.removeListener(look);
        removeListener(look);
      }
      if (link.state == LinkState.closed) throw const LinkException('连接已关闭，没有传完。');
    }
  }

  // ——— With a pointer ———
  /// Whoever takes what is dropped on the window, the page on top last; and whether files are held over it.
  final List<void Function(List<String> paths)> _takers = [];
  final ValueNotifier<bool> hover = ValueNotifier(false);
  List<Transfer Function(String path)> _dragged = [];

  void listen() => bridge.listen(
    hover: (on) => hover.value = on && _takers.isNotEmpty,
    drop: (paths) {
      hover.value = false;
      _takers.lastOrNull?.call(paths);
    },
    promise: (item, path) => _dragged[item](path).over,
  );

  void take(void Function(List<String> paths) taker) {
    _takers.add(taker);
    bridge.accept(true).ignore();
  }

  void leave(void Function(List<String> paths) taker) {
    _takers.remove(taker);
    if (_takers.isEmpty) bridge.accept(false).ignore();
  }

  /// Drags rows of a folder out of the window. They are fetched where they are let go.
  void drag(ComputerLink link, List<(String, Json)> rows) {
    _dragged = [for (final (from, entry) in rows) (path) => keep(link, from, entry, path)];
    bridge.drag([for (final (_, entry) in rows) (name: entry['name'] as String, folder: entry['dir'] == true)]).ignore();
  }

  /// Fetches a row of a folder to this path of a Mac, a folder with all that is in it.
  Transfer keep(ComputerLink link, String from, Json entry, String path) => entry['dir'] == true
      ? fetchFolder(link, from, entry['name'] as String, folder: (f) => Directory(f.isEmpty ? path : '$path/$f').create(recursive: true), target: (f, at) async => bridge.target('$path/$f', at: at), where: path)
      : fetch(link, from, entry, (at) async => bridge.target(path, at: at));

  /// The same into the downloads of a phone.
  Transfer download(ComputerLink link, String from, Json entry) {
    final name = entry['name'] as String;
    if (entry['dir'] != true) return fetch(link, from, entry, (_) => bridge.download(name));
    return fetchFolder(link, from, name, folder: (_) async {}, target: (f, _) {
      final cut = f.lastIndexOf('/');
      return bridge.download(f.substring(cut + 1), folder: cut < 0 ? name : '$name/${f.substring(0, cut)}');
    });
  }

  // ——— To the computer ———
  Transfer bring(ComputerLink link, LocalSource source, String folder) {
    final t = Transfer._(source.name, up: true, size: source.size);
    return _add(t, () async => t.where = await _bring(link, t, source, folder));
  }

  Future<String> _bring(ComputerLink link, Transfer t, LocalSource source, String folder) async {
    final before = t.moved;
    String? upload;
    final digest = _Sum();
    var hashed = 0;
    try {
      // A beginning whose answer was lost leaves nothing but an empty part, which the computer clears away.
      upload = await _steady(link, t, (_) async => (await link.ask('file-new', {'path': folder, 'name': source.name, 'size': source.size, 'at': ?source.at}))['upload'] as String);
      await _steady(link, t, (again) async {
        var next = again ? (await link.ask('file-state', {'upload': upload}))['done'] as int : 0;
        t.moved = before + next;
        await source.seek(next);
        final coming = Queue<(Future<Json>, int)>();
        try {
          while (next < source.size || coming.isNotEmpty) {
            _still(t);
            for (; coming.length < _ahead && next < source.size;) {
              final data = await source.read(math.min(part, source.size - next));
              if (data.isEmpty) throw const LinkException('文件在传的时候有了变化，请重新传。');
              if (next + data.length > hashed) digest.add(Uint8List.sublistView(data, math.max(0, hashed - next)));
              hashed = math.max(hashed, next + data.length);
              coming.add((link.ask('file-write', {'upload': upload, 'offset': next, 'data': data})..ignore(), data.length));
              next += data.length;
            }
            final (answer, length) = coming.removeFirst();
            await answer;
            t.moved += length;
            _say(now: false);
          }
        } finally {
          for (final (answer, _) in coming) {
            answer.ignore();
          }
        }
      });
      // If only the answer to this is lost, the file is there; asking again says so.
      final sum = digest.close();
      return await _steady(link, t, (again) async {
        try {
          return (await link.ask('file-done', {'upload': upload, 'sha256': sum}))['path'] as String;
        } on LinkException {
          if (again && link.state == LinkState.online) return folder;
          rethrow;
        }
      });
    } catch (_) {
      if (upload != null && link.state == LinkState.online) link.ask('file-cancel', {'upload': upload}).ignore();
      rethrow;
    } finally {
      await source.close();
    }
  }

  /// Files and folders of a Mac, as they were dropped or picked.
  Future<List<Transfer>> bringPaths(ComputerLink link, List<String> paths, String folder) async => [
    for (final path in paths)
      if (await FileSystemEntity.isDirectory(path)) _bringFolder(link, Directory(path), folder) else if (await FileSystemEntity.isFile(path)) bring(link, await bridge.source(path), folder),
  ];

  Transfer _bringFolder(ComputerLink link, Directory from, String folder) {
    final t = Transfer._(from.uri.pathSegments.lastWhere((s) => s.isNotEmpty), up: true);
    return _add(t, () async {
      // Links stay behind: they may lead anywhere, or in a circle.
      final inside = [await for (final e in from.list(recursive: true, followLinks: false)) if (e is! Link && !e.path.endsWith('/.DS_Store')) e]..sort((a, b) => a.path.compareTo(b.path));
      for (final e in inside) {
        if (e is File) t.size += await e.length();
      }
      final top = await _steady(link, t, (_) async => (await link.ask('file-folder', {'path': folder, 'name': t.name}))['path'] as String), places = {from.path: top};
      for (final e in inside) {
        final into = places[e.parent.path]!;
        if (e is Directory) {
          places[e.path] = await _steady(link, t, (_) async => (await link.ask('file-folder', {'path': into, 'name': e.uri.pathSegments.lastWhere((s) => s.isNotEmpty), 'shared': true}))['path'] as String);
        } else {
          await _bring(link, t, await bridge.source(e.path), into);
        }
      }
      t.where = top;
    });
  }

  // ——— From the computer ———
  /// `entry` is a row of a folder on the computer; `target` makes the file on this device.
  Transfer fetch(ComputerLink link, String path, Json entry, Future<LocalTarget> Function(int? at) target) {
    final t = Transfer._(entry['name'] as String, up: false, size: entry['size'] as int? ?? 0);
    return _add(t, () async => t.where = await _fetch(link, t, path, target, whole: true));
  }

  Future<String?> _fetch(ComputerLink link, Transfer t, String path, Future<LocalTarget> Function(int? at) target, {bool whole = false}) async {
    final info = await _steady(link, t, (_) => link.ask('file-info', {'path': path})), size = info['size'] as int, at = info['at'] as int, digest = _Sum();
    if (whole) t.size = size;
    final to = await target(at);
    try {
      var done = 0;
      await _steady(link, t, (_) async {
        var next = done;
        final coming = Queue<Future<Json>>();
        while (done < size) {
          _still(t);
          for (; coming.length < _ahead && next < size; next += part) {
            coming.add(link.ask('file-read', {'path': path, 'offset': next, 'size': size, 'at': at})..ignore());
          }
          final data = (await coming.removeFirst())['data'] as Uint8List;
          digest.add(data);
          await to.write(data);
          done += data.length;
          t.moved += data.length;
          _say(now: false);
        }
      });
      if (whole) {
        t.stage = TransferStage.checking;
        _say();
      }
      final sum = (await _steady(link, t, (_) => link.ask('file-sum', {'path': path, 'size': size, 'at': at})))['sha256'];
      if (sum != digest.close()) throw const LinkException('收到的文件不完整，没有保存。请重新传。');
      return await to.finish();
    } catch (_) {
      await to.discard();
      rethrow;
    }
  }

  /// A folder of the computer with all that is in it. `folder` makes one on this device, and `target` a file in it, both by the way from the top.
  Transfer fetchFolder(ComputerLink link, String path, String name, {required Future<void> Function(String folder) folder, required Future<LocalTarget> Function(String file, int? at) target, String? where}) {
    final t = Transfer._(name, up: false);
    return _add(t, () async {
      final tree = await _steady(link, t, (_) => link.ask('file-tree', {'path': path}));
      t.size = tree['size'] as int;
      await folder('');
      for (final f in (tree['folders'] as List).cast<String>()) {
        await folder(f);
      }
      for (final f in (tree['files'] as List).cast<Json>()) {
        final inside = f['name'] as String;
        await _fetch(link, t, '$path\\${inside.replaceAll('/', r'\')}', (at) => target(inside, at));
      }
      t.where = where;
    });
  }

  @override
  void dispose() {
    _disposed = true;
    hover.dispose();
    super.dispose();
  }
}

/// A SHA-256 that grows with each part.
class _Sum {
  final _Last _last = _Last();
  late final ByteConversionSink _sink = sha256.startChunkedConversion(_last);
  void add(Uint8List data) => _sink.add(data);
  String close() {
    _sink.close();
    return _last.value.toString();
  }
}

class _Last implements Sink<Digest> {
  late Digest value;
  @override
  void add(Digest data) => value = data;
  @override
  void close() {}
}
