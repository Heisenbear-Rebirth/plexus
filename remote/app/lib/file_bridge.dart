import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';

import 'ui/theme.dart' show onMac;

/// A file of this device on its way to the computer.
abstract class LocalSource {
  String get name;
  int get size;

  /// When it was last changed, in milliseconds.
  int? get at;

  /// The next bytes, at most this many; fewer only at the end.
  Future<Uint8List> read(int length);
  Future<void> seek(int offset);
  Future<void> close();
}

/// Where a file of the computer goes on this device. It is only there under
/// its name once it is whole.
abstract class LocalTarget {
  Future<void> write(Uint8List data);

  /// Gives the file its name, and says where it is.
  Future<String?> finish();
  Future<void> discard();
}

class FileSource implements LocalSource {
  FileSource(this._file, this.size, this.at);
  final File _file;
  RandomAccessFile? _open;
  static Future<FileSource> of(String path) async {
    final file = File(path), s = await file.stat();
    return FileSource(file, s.size, s.modified.millisecondsSinceEpoch);
  }

  @override
  String get name => _file.uri.pathSegments.last;
  @override
  final int size;
  @override
  final int? at;
  @override
  Future<Uint8List> read(int length) async => (_open ??= await _file.open()).read(length);
  @override
  Future<void> seek(int offset) async => (_open ??= await _file.open()).setPosition(offset);
  @override
  Future<void> close() async {
    await _open?.close();
    _open = null;
  }
}

class FileTarget implements LocalTarget {
  FileTarget(this.path, {this.at});
  final String path;
  final int? at;
  RandomAccessFile? _open;
  @override
  Future<void> write(Uint8List data) async => (_open ??= await File(path).open(mode: FileMode.writeOnly)).writeFrom(data);
  @override
  Future<String?> finish() async {
    await (_open ??= await File(path).open(mode: FileMode.writeOnly)).close();
    if (at != null) await File(path).setLastModified(DateTime.fromMillisecondsSinceEpoch(at!)).catchError((_) {});
    return path;
  }

  @override
  Future<void> discard() async {
    await _open?.close().catchError((_) {});
    await File(path).delete().catchError((_) => File(path));
  }
}

/// A file that was picked on a phone. Only what was picked can be read.
class _PickedSource implements LocalSource {
  _PickedSource(this._bridge, this._uri, this.name, this.size, this.at);
  final FileBridge _bridge;
  final String _uri;
  @override
  final String name;
  @override
  final int size;
  @override
  final int? at;
  @override
  Future<Uint8List> read(int length) async => await _bridge._ask<Uint8List>('read', {'uri': _uri, 'length': length}) ?? Uint8List(0);
  @override
  Future<void> seek(int offset) => _bridge._ask<void>('seek', {'uri': _uri, 'offset': offset});
  @override
  Future<void> close() => _bridge._ask<void>('close', {'uri': _uri});
}

/// A file in a phone's downloads, which needs no permission.
class _DownloadTarget implements LocalTarget {
  _DownloadTarget(this._bridge, this._handle);
  final FileBridge _bridge;
  final String _handle;
  @override
  Future<void> write(Uint8List data) => _bridge._ask<void>('write', {'handle': _handle, 'data': data});
  @override
  Future<String?> finish() => _bridge._ask<String>('finish', {'handle': _handle});
  @override
  Future<void> discard() => _bridge._ask<void>('discard', {'handle': _handle});
}

class FileBridgeException implements Exception {
  const FileBridgeException(this.message);
  final String message;
}

/// The files of this device, as far as the user hands them to the app: picked,
/// dropped, or kept where the user said. Replaced in tests.
class FileBridge {
  static const MethodChannel _channel = MethodChannel('dev.plexus/files');

  Future<T?> _ask<T>(String method, [Object? arguments]) async {
    try {
      return await _channel.invokeMethod<T>(method, arguments);
    } on PlatformException catch (e) {
      throw FileBridgeException(e.message ?? '这台设备不能读写这个文件。');
    } on MissingPluginException {
      return null;
    }
  }

  /// `hover` tells whether files are held over the window, `drop` which were
  /// let go; `promise` is asked to bring the dragged item with this number to a path.
  void listen({required void Function(bool on) hover, required void Function(List<String> paths) drop, required Future<void> Function(int item, String path) promise}) => _channel.setMethodCallHandler((call) async {
    switch (call.method) {
      case 'hover':
        hover(call.arguments == true);
      case 'drop':
        drop((call.arguments as List).cast<String>());
      case 'promise':
        final map = call.arguments as Map;
        await promise(map['item'] as int, map['path'] as String);
    }
  });

  /// Whether files may be dropped on the window now.
  Future<void> accept(bool on) => _ask<void>('accept', on);

  /// What the user picks, on a Mac folders too: there as paths.
  Future<List<String>> pickPaths() async => (await _ask<List<Object?>>('pick'))?.cast<String>() ?? const [];
  Future<List<LocalSource>> pick() async => [
    for (final f in (await _ask<List<Object?>>('pick') ?? const []).cast<Map<Object?, Object?>>()) _PickedSource(this, f['uri'] as String, f['name'] as String, f['size'] as int, f['at'] as int?),
  ];

  /// Where to keep something on a Mac, as the user says: a file under this name, or a folder for several.
  Future<String?> ask({String? name}) => _ask<String>('save', name);

  /// A new file in the phone's downloads, in this folder of it.
  Future<LocalTarget> download(String name, {String folder = ''}) async => _DownloadTarget(this, (await _ask<String>('create', {'name': name, 'folder': folder}))!);

  /// Opens a kept file, or shows it in the Finder.
  Future<void> show(String where) => _ask<void>('show', where);

  /// Begins to drag these out of the window; each is asked for with `promise` once it is let go.
  Future<void> drag(List<({String name, bool folder})> items) => _ask<void>('drag', [for (final i in items) {'name': i.name, 'folder': i.folder}]);

  Future<LocalSource> source(String path) => FileSource.of(path);
  LocalTarget target(String path, {int? at}) => FileTarget(path, at: at);
  bool get picksPaths => onMac;
}
