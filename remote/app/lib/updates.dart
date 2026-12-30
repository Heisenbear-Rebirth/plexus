import 'dart:async';
import 'dart:collection';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';

import 'link/computer_link.dart';
import 'phone.dart';
import 'session_model.dart';

enum UpdateStage { none, available, downloading, ready, installing }

/// Keeps this app up to date with the one that came with the computer's
/// Plexus. It travels over the encrypted connection, like everything else.
class Updates extends ChangeNotifier {
  Updates(this.phone);
  final Phone phone;

  /// Download it without being asked, and install it while the app is not used.
  bool auto = true;

  /// The offer that the user put off.
  String? later;

  Installed? own;
  Json? offer;
  UpdateStage stage = UpdateStage.none;
  int percent = 0;
  String? error;

  /// The computer has answered; null while unknown, false if its Plexus is too old for this.
  bool? supported;
  ComputerLink? _link;
  String? _declined;
  bool _checking = false, _afterPermission = false, _installNext = false, _disposed = false;

  String? get version => offer?['version'] as String?;
  String get size => '${((offer?['size'] as int? ?? 0) / 1048576).toStringAsFixed(1)} MB';
  bool get busy => stage == UpdateStage.downloading || stage == UpdateStage.installing;

  /// It installs by itself while the app is away, so the user has nothing to do.
  /// Not one that the user has just turned down.
  bool get _quiet => auto && own!.allowed && own!.asks != offer?['sha256'] && _declined != offer?['sha256'];
  bool get waits => own != null && offer != null && later != offer!['sha256'] && switch (stage) {
    UpdateStage.none => false,
    UpdateStage.available => error != null || !auto || own!.metered,
    UpdateStage.ready => error != null || !_quiet || !runsAway,
    _ => _installNext,
  };

  /// Whether the app goes on running when it is not on screen.
  bool runsAway = false;

  File get _file => File('${own!.folder}/${offer!['sha256']}.gz');
  void _say([UpdateStage? next]) {
    if (_disposed) return;
    stage = next ?? stage;
    notifyListeners();
  }

  /// Asks the computer for its version, and downloads it if nothing speaks against that.
  Future<void> check(ComputerLink link) async {
    _link = link;
    if (_checking || busy) return;
    _checking = true;
    try {
      own = await phone.installed() ?? own;
      if (own == null) return;
      final Json next;
      try {
        next = await link.ask('update');
        supported = true;
      } on LinkException {
        if (link.state == LinkState.online) supported = false;
        return;
      }
      if (busy || _disposed) return;
      final newer = (next['code'] as int? ?? 0) > own!.code;
      if (offer?['sha256'] != next['sha256']) error = null;
      offer = newer ? next : null;
      await _tidy();
      if (!newer) return _say(UpdateStage.none);
      _say(await _have() >= (next['size'] as int) ? UpdateStage.ready : UpdateStage.available);
    } finally {
      _checking = false;
      if (!_disposed) notifyListeners();
    }
    if (stage == UpdateStage.available && auto && !own!.metered) await download();
  }

  Future<int> _have() async => await _file.exists() ? await _file.length() : 0;

  /// Nothing stays but what is still wanted.
  Future<void> _tidy() async {
    final folder = Directory(own!.folder), wanted = offer == null ? null : '${offer!['sha256']}.gz';
    if (!await folder.exists()) return;
    await for (final entry in folder.list()) {
      if (entry is File && entry.uri.pathSegments.last != wanted) await entry.delete();
    }
  }

  /// Goes on where an earlier download ended.
  Future<void> download() async {
    final link = _link, release = offer;
    if (link == null || release == null || busy) return;
    error = null;
    final size = release['size'] as int, part = release['part'] as int, coming = Queue<Future<Json>>();
    var done = await _have();
    percent = done * 100 ~/ size;
    _say(UpdateStage.downloading);
    RandomAccessFile? file;
    try {
      file = await _file.open(mode: FileMode.append);
      // Two at a time: quick enough, and the screen stays smooth.
      for (var next = done; done < size;) {
        for (; coming.length < 2 && next < size; next += part) {
          coming.add(link.ask('update-part', {'sha256': release['sha256'], 'offset': next})..ignore());
        }
        final data = base64Decode((await coming.removeFirst())['data'] as String);
        await file.writeFrom(data);
        done += data.length;
        final now = done * 100 ~/ size;
        if (now == percent) continue;
        percent = now;
        _say();
      }
      _say(UpdateStage.ready);
    } on LinkException catch (e) {
      // It goes on by itself with the next connection; only who waits for it is told.
      if (_installNext || link.state == LinkState.online) error = link.state == LinkState.online ? e.message : '连接中断，连上后可以接着下载。';
      _say(UpdateStage.available);
    } on FileSystemException {
      error = '存不下新版本，请检查手机的存储空间。';
      _say(UpdateStage.available);
    } finally {
      await file?.close();
    }
  }

  /// What the user's tap does, whatever is left to do.
  Future<void> now() async {
    if (busy) return;
    _installNext = true;
    try {
      if (stage == UpdateStage.available) await download();
      if (stage == UpdateStage.ready) await _install(quietly: false);
    } finally {
      _installNext = false;
      if (!_disposed) notifyListeners();
    }
  }

  /// While nobody uses the app.
  Future<void> whileAway() async {
    if (stage != UpdateStage.ready) return;
    own = await phone.installed() ?? own;
    if (_quiet) await _install(quietly: true);
  }

  Future<void> _install({required bool quietly}) async {
    if (!own!.allowed) {
      _afterPermission = true;
      return phone.openSettings('install');
    }
    error = null;
    _say(UpdateStage.installing);
    // If it succeeds, this app ends here and the new one begins.
    final outcome = await phone.install(path: _file.path, sha256: offer!['sha256'] as String, quietly: quietly);
    if (outcome == 'damaged') {
      await _file.delete();
      error = '下载的文件不完整，请重新下载。';
      return _say(UpdateStage.available);
    }
    if (outcome == 'cancelled') _declined = offer!['sha256'] as String;
    own = await phone.installed() ?? own;
    error = switch (outcome) {
      'storage' => '手机的存储空间不足，装不下新版本。',
      'conflict' => '新版本的签名和现在的应用不同，系统不允许覆盖。',
      'failed' => '安装没有成功，请再试一次。',
      _ => null,
    };
    _say(UpdateStage.ready);
  }

  /// Back on screen, perhaps from the system page that gives permission.
  Future<void> returned() async {
    final asked = _afterPermission;
    _afterPermission = false;
    if (own == null) return;
    own = await phone.installed() ?? own;
    if (_disposed) return;
    notifyListeners();
    if (asked && own!.allowed && stage == UpdateStage.ready) await now();
  }

  void changed() => _say();

  /// Another computer, or none.
  void leave() {
    _link = null;
    supported = null;
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
