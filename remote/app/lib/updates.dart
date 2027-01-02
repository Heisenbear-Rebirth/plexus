import 'dart:async';
import 'dart:collection';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';

import 'link/computer_link.dart';
import 'phone.dart';
import 'session_model.dart';
import 'ui/theme.dart' show onMac;

enum UpdateStage { none, available, downloading, ready, installing }

/// Keeps this app up to date with the one that came with the computer's
/// Plexus. It travels over the encrypted connection, like everything else.
/// On a Mac nothing is fetched or installed before the user asks for it.
class Updates extends ChangeNotifier {
  Updates(this.phone);
  final Phone phone;

  /// Download it without being asked, and install it while the app is not used.
  bool auto = true;
  bool get _auto => auto && !onMac;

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
  bool _checking = false, _afterPermission = false, _installNext = false, _refused = false, _disposed = false;

  String? get version => offer?['version'] as String?;
  String? get id => offer?['sha256'] as String? ?? version;

  /// A Mac's new version that only its page has: the computer came without the
  /// package, or this Mac did not let it be installed.
  bool get byHand => offer != null && (_refused || offer!['sha256'] == null);
  String get size => '${((offer?['size'] as int? ?? 0) / 1048576).toStringAsFixed(1)} MB';
  bool get busy => stage == UpdateStage.downloading || stage == UpdateStage.installing;

  /// It installs by itself while the app is away, so the user has nothing to do.
  /// Not one that the user has just turned down.
  bool get _quiet => _auto && own!.allowed && own!.asks != offer?['sha256'] && _declined != offer?['sha256'];
  bool get waits => own != null && offer != null && later != id && switch (stage) {
    UpdateStage.none => false,
    UpdateStage.available => error != null || !_auto || own!.metered,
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
        final answer = onMac ? await link.ask('update', {'platform': 'mac'}) : await link.ask('update');
        // A computer that does not know Macs answers with the phone's app.
        next = onMac && answer['platform'] != 'mac' ? {} : answer;
        supported = true;
      } on LinkException {
        if (link.state == LinkState.online) supported = false;
        return;
      }
      if (busy || _disposed) return;
      final newer = (next['code'] as int? ?? 0) > own!.code;
      if (offer?['sha256'] != next['sha256']) {
        error = null;
        _refused = false;
      }
      offer = newer ? next : null;
      await _tidy();
      if (!newer) return _say(UpdateStage.none);
      _say(!byHand && await _have() >= (next['size'] as int) ? UpdateStage.ready : UpdateStage.available);
    } finally {
      _checking = false;
      if (!_disposed) notifyListeners();
    }
    if (stage == UpdateStage.available && _auto && !own!.metered) await download();
  }

  Future<int> _have() async => await _file.exists() ? await _file.length() : 0;

  /// Nothing stays but what is still wanted.
  Future<void> _tidy() async {
    final folder = Directory(own!.folder), wanted = offer?['sha256'] == null ? null : '${offer!['sha256']}.gz';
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
      error = '存不下新版本，请检查存储空间。';
      _say(UpdateStage.available);
    } finally {
      await file?.close();
    }
  }

  /// What the user's tap does, whatever is left to do.
  Future<void> now() async {
    if (busy) return;
    if (byHand) return phone.openSettings('releases');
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
    final outcome = await phone.install(path: _file.path, sha256: offer!['sha256'] as String, quietly: quietly, signature: offer!['signature'] as String?);
    if (outcome == 'damaged') {
      await _file.delete();
      error = '下载的文件不完整，请重新下载。';
      return _say(UpdateStage.available);
    }
    if (outcome == 'cancelled') _declined = offer!['sha256'] as String;
    own = await phone.installed() ?? own;
    error = switch (outcome) {
      'place' => 'Plexus 现在的位置不能更新。请把它拖到“应用程序”里，从那里打开。',
      'forbidden' => '这台 Mac 没有允许 Plexus 替换自己。请到下载页手动更新。',
      'failed' || 'older' when onMac => '没有装上。可以到下载页手动更新。',
      'storage' => '手机的存储空间不足，装不下新版本。',
      'conflict' => '新版本的签名和现在的应用不同，系统不允许覆盖。',
      'failed' => '安装没有成功，请再试一次。',
      _ => null,
    };
    _refused = onMac && error != null;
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
