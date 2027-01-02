import 'dart:async';
import 'dart:io' show FileSystemEntity, FileSystemEntityType;

import 'package:flutter/gestures.dart' show kDoubleTapTimeout;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../file_bridge.dart';
import '../link/computer_link.dart';
import '../session_model.dart' show Json;
import '../transfers.dart';
import 'desk.dart';
import 'icons.dart';
import 'motion.dart';
import 'theme.dart';
import 'widgets.dart';

String sizeText(num bytes) {
  if (bytes < 1000) return '${bytes.round()} 字节';
  for (final (unit, of) in const [('KB', 1 << 10), ('MB', 1 << 20), ('GB', 1 << 30)]) {
    final n = bytes / of;
    if (n < 999.5) return '${n < 9.95 ? n.toStringAsFixed(1) : n.round()} $unit';
  }
  return '${(bytes / (1 << 30) / 1024).toStringAsFixed(1)} TB';
}

String timeText(int at, [DateTime? now]) {
  final t = DateTime.fromMillisecondsSinceEpoch(at), today = now ?? DateTime.now(), clock = '${'${t.hour}'.padLeft(2, '0')}:${'${t.minute}'.padLeft(2, '0')}';
  if (t.year == today.year && t.month == today.month && t.day == today.day) return '今天 $clock';
  return t.year == today.year ? '${t.month}月${t.day}日 $clock' : '${t.year}年${t.month}月${t.day}日';
}

const List<(IconData, String)> _kinds = [
  (Icons.image_outlined, 'png jpg jpeg gif webp heic bmp svg ico tif tiff psd raw'),
  (Icons.movie_outlined, 'mp4 mov mkv avi webm m4v flv wmv'),
  (Icons.music_note_outlined, 'mp3 wav flac m4a aac ogg wma'),
  (Icons.description_outlined, 'pdf doc docx txt md rtf odt pages tex csv xls xlsx numbers ppt pptx key log'),
  (Icons.code_rounded, 'js mjs ts tsx jsx py java kt swift dart go rs c h cpp cs html css json yaml yml toml xml sh ps1 bat cmd sql ipynb'),
  (Icons.folder_zip_outlined, 'zip 7z rar gz tar xz bz2 iso dmg'),
  (Icons.apps_rounded, 'exe msi apk appx lnk'),
];

IconData iconOf(Json entry) {
  if (entry['dir'] == true) return Icons.folder_rounded;
  final name = (entry['name'] as String).toLowerCase(), end = name.contains('.') ? name.split('.').last : '';
  for (final (icon, ends) in _kinds) {
    if (ends.split(' ').contains(end)) return icon;
  }
  return Icons.insert_drive_file_outlined;
}

/// Where to begin on the computer: the user's own folders, those of the sessions, and the drives.
class FilesPage extends StatefulWidget {
  const FilesPage({super.key, required this.link, required this.transfers});
  final ComputerLink link;
  final Transfers transfers;
  @override
  State<FilesPage> createState() => _FilesPageState();
}

class _FilesPageState extends State<FilesPage> {
  Json? _found;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_read());
  }

  Future<void> _read() async {
    try {
      final found = await widget.link.ask('files');
      if (!mounted) return;
      setState(() {
        _found = found;
        _error = null;
      });
    } on LinkException catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  void _open(Json place) => unawaited(openPage<void>(context, FolderPage(link: widget.link, transfers: widget.transfers, path: place['path'] as String, name: place['name'] as String)));

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    List<Json> list(String key) => ((_found?[key] as List?) ?? const []).cast<Json>();
    Widget icon(IconData i) => Icon(i, size: onMac ? 18 : 22, color: c.plexus);
    const icons = {'桌面': Icons.desktop_windows_outlined, '下载': Icons.download_outlined, '文档': Icons.description_outlined, '图片': Icons.image_outlined, '视频': Icons.movie_outlined, '音乐': Icons.music_note_outlined};
    return Scaffold(
      appBar: const PageBar(title: Text('电脑上的文件')),
      body: Column(children: [
        Expanded(
          child: _found == null
              ? _Waiting(error: _error, onRetry: _read)
              : PageList(children: [
                  if (list('places').isNotEmpty) Group(title: '常用位置', children: [for (final p in list('places')) GroupRow(title: p['name'] as String, leading: icon(icons[p['name']] ?? Icons.folder_rounded), chevron: true, onTap: () => _open(p))]),
                  if (list('projects').isNotEmpty) Group(title: '会话的项目', children: [for (final p in list('projects')) GroupRow(title: p['name'] as String, detail: p['path'] as String, leading: icon(Icons.folder_rounded), chevron: true, onTap: () => _open(p))]),
                  Group(title: '磁盘', note: onMac ? '可以把文件拖进拖出。不会覆盖或删除电脑上已有的文件，传输全程加密。' : '不会覆盖或删除电脑上已有的文件，传输全程加密。', children: [for (final d in list('drives')) GroupRow(title: d['name'] as String, detail: '剩余 ${sizeText(d['free'] as num)}，共 ${sizeText(d['size'] as num)}', leading: icon(Icons.storage_rounded), chevron: true, onTap: () => _open(d))]),
                ]),
        ),
        TransferBar(transfers: widget.transfers),
      ]),
    );
  }
}

class _Waiting extends StatelessWidget {
  const _Waiting({required this.error, required this.onRetry});
  final String? error;
  final Future<void> Function() onRetry;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    return Center(
      child: error == null
          ? WorkingDots(color: c.quiet, size: 22)
          : Padding(padding: const EdgeInsets.all(32), child: Column(mainAxisSize: MainAxisSize.min, children: [Text(error!, textAlign: TextAlign.center, style: c.body.copyWith(color: c.quiet)), const SizedBox(height: 8), TextButton(onPressed: onRetry, child: Text('重试', style: TextStyle(color: c.plexus)))])),
    );
  }
}

/// One folder of the computer: to look into, to fetch from, and to bring something to.
class FolderPage extends StatefulWidget {
  const FolderPage({super.key, required this.link, required this.transfers, required this.path, required this.name});
  final ComputerLink link;
  final Transfers transfers;
  final String path, name;
  @override
  State<FolderPage> createState() => _FolderPageState();
}

class _FolderPageState extends State<FolderPage> {
  final List<Json> _rows = [];
  int? _total;
  String? _error;
  bool _reading = false, _picking = false;
  final Set<String> _chosen = {};

  // A pointer: the last press, to tell a double click, and where a drag begins.
  Duration? _last;
  String? _lastRow;
  Offset? _down;

  @override
  void initState() {
    super.initState();
    widget.transfers.take(_drop);
    unawaited(_read());
  }

  @override
  void dispose() {
    widget.transfers.leave(_drop);
    super.dispose();
  }

  Future<void> _read({bool more = false}) async {
    if (_reading || more && _rows.length >= (_total ?? 0)) return;
    _reading = true;
    try {
      final found = await widget.link.ask('files', {'path': widget.path, if (more) 'from': _rows.length});
      if (!mounted) return;
      setState(() {
        if (!more) _rows.clear();
        _rows.addAll((found['entries'] as List).cast<Json>());
        _total = found['total'] as int;
        _error = null;
        _chosen.retainAll([for (final r in _rows) r['name'] as String]);
      });
    } on LinkException catch (e) {
      if (mounted && !more) setState(() => _error = e.message);
    } finally {
      _reading = false;
    }
  }

  String _path(Json row) => widget.path.endsWith(r'\') ? '${widget.path}${row['name']}' : '${widget.path}\\${row['name']}';
  List<Json> get _taken => [for (final r in _rows) if (_chosen.contains(r['name'])) r];

  void _opens(Json row) => unawaited(openPage<void>(context, FolderPage(link: widget.link, transfers: widget.transfers, path: _path(row), name: row['name'] as String)));
  void _toggle(Json row) => setState(() => _chosen.contains(row['name']) ? _chosen.remove(row['name']) : _chosen.add(row['name'] as String));

  /// Shown again once what was brought here is there.
  void _watch(List<Transfer> brought) {
    for (final t in brought) {
      t.over.then((_) {
        if (mounted) unawaited(_read());
      }, onError: (_) {});
    }
  }

  Future<void> _drop(List<String> paths) async => _watch(await widget.transfers.bringPaths(widget.link, paths, widget.path));

  Future<void> _bring() async {
    if (_picking) return;
    _picking = true;
    final messenger = ScaffoldMessenger.of(context), t = widget.transfers;
    try {
      _watch(t.bridge.picksPaths ? await t.bringPaths(widget.link, await t.bridge.pickPaths(), widget.path) : [for (final f in await t.bridge.pick()) t.bring(widget.link, f, widget.path)]);
    } on FileBridgeException catch (e) {
      notify(messenger, e.message);
    } finally {
      _picking = false;
    }
  }

  Future<void> _keep(List<Json> rows) async {
    final messenger = ScaffoldMessenger.of(context), t = widget.transfers;
    try {
      if (!onMac) {
        for (final row in rows) {
          t.download(widget.link, _path(row), row);
        }
      } else if (rows.length == 1 && rows.single['dir'] != true) {
        final to = await t.bridge.ask(name: rows.single['name'] as String);
        if (to != null) t.keep(widget.link, _path(rows.single), rows.single, to);
      } else {
        final into = await t.bridge.ask();
        if (into == null) return;
        for (final row in rows) {
          t.keep(widget.link, _path(row), row, await _free(into, row['name'] as String));
        }
      }
      if (mounted) setState(_chosen.clear);
    } on FileBridgeException catch (e) {
      notify(messenger, e.message);
    }
  }

  /// A name that is not taken there yet.
  static Future<String> _free(String folder, String name) async {
    final cut = name.lastIndexOf('.'), stem = cut > 0 ? name.substring(0, cut) : name, end = cut > 0 ? name.substring(cut) : '';
    for (var n = 1; ; n++) {
      final path = '$folder/${n == 1 ? name : '$stem $n$end'}';
      if (await FileSystemEntity.type(path) == FileSystemEntityType.notFound) return path;
    }
  }

  void _tap(BuildContext at, Json row) {
    if (_chosen.isNotEmpty) return _toggle(row);
    if (row['dir'] == true) return _opens(row);
    unawaited(showPanelSheet<void>(context, from: at, (sheet) {
      final c = PanelColors.of(sheet);
      return ListView(shrinkWrap: true, padding: const EdgeInsets.only(bottom: 16), children: [
        Padding(padding: const EdgeInsets.fromLTRB(24, 0, 24, 4), child: Text(row['name'] as String, style: c.body.copyWith(fontSize: pt(19), height: 1.35, fontWeight: FontWeight.w600, color: c.strong))),
        Padding(padding: const EdgeInsets.fromLTRB(24, 0, 24, 16), child: Text(_detail(row), style: c.secondary)),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: gutter),
          child: PrimaryButton('存到手机的“下载”', icon: Icons.download_rounded, onTap: () {
            Navigator.pop(sheet);
            unawaited(_keep([row]));
          }),
        ),
      ]);
    }));
  }

  /// A press under a pointer: it takes the row, a second one opens it, and with ⌘ it is added to the others.
  void _press(PointerDownEvent event, Json row) {
    final name = row['name'] as String, again = _last != null && _lastRow == name && event.timeStamp - _last! < kDoubleTapTimeout, add = HardwareKeyboard.instance.isMetaPressed;
    _last = again ? null : event.timeStamp;
    _lastRow = name;
    _down = event.position;
    if (add) return _toggle(row);
    if (again) return row['dir'] == true ? _opens(row) : unawaited(_keep([row]));
    // One of several stays with them, so that all can be dragged.
    if (!_chosen.contains(name)) {
      setState(() => _chosen
        ..clear()
        ..add(name));
    }
  }

  void _move(PointerMoveEvent event) {
    if (_down == null || (event.position - _down!).distance < 6) return;
    _down = null;
    _last = null;
    final rows = _taken;
    if (rows.isNotEmpty) widget.transfers.drag(widget.link, [for (final r in rows) (_path(r), r)]);
  }

  String _detail(Json row) => [if (row['dir'] != true && row['size'] != null) sizeText(row['size'] as int), if (row['at'] != null) timeText(row['at'] as int), if (row['shut'] == true) '不能读取'].join(' · ');

  Widget _row(PanelColors c, Json row) {
    final name = row['name'] as String, chosen = _chosen.contains(name), dir = row['dir'] == true, detail = _detail(row);
    final content = Padding(
      padding: EdgeInsets.symmetric(horizontal: onMac ? 12 : 20, vertical: onMac ? 6 : 11),
      child: Row(children: [
        Icon(iconOf(row), size: onMac ? 18 : 26, color: dir ? c.plexus : c.quiet),
        SizedBox(width: onMac ? 10 : 16),
        if (onMac) ...[
          Expanded(child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: c.body.copyWith(height: 1.35, color: c.strong))),
          const SizedBox(width: 12),
          Text(detail, style: c.secondary),
        ] else ...[
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(name, maxLines: 2, overflow: TextOverflow.ellipsis, style: c.body.copyWith(fontSize: pt(15.5), height: 1.35, color: c.strong)), if (detail.isNotEmpty) Text(detail, style: c.secondary)])),
          if (_chosen.isNotEmpty) Padding(padding: const EdgeInsets.only(left: 12), child: _Mark(chosen)) else if (dir) PanelGlyph(PanelIcon.caretRight, size: 14, color: c.quiet),
        ],
      ]),
    );
    if (!onMac) return Builder(builder: (at) => Semantics(selected: chosen, child: GestureDetector(onLongPress: () { unawaited(HapticFeedback.selectionClick()); _toggle(row); }, child: Pressable(scale: 1, radius: 0, onTap: () => _tap(at, row), child: content))));
    return Semantics(
      button: true,
      selected: chosen,
      child: Listener(
        behavior: HitTestBehavior.opaque,
        onPointerDown: (e) => _press(e, row),
        onPointerMove: _move,
        onPointerUp: (_) => _down = null,
        // A click on a row is not one next to it, which would let go of what is chosen.
        child: GestureDetector(behavior: HitTestBehavior.opaque, onTap: () {}, child: Container(margin: const EdgeInsets.symmetric(horizontal: 8), decoration: BoxDecoration(color: chosen ? c.plexus.withValues(alpha: .16) : null, borderRadius: BorderRadius.circular(6)), child: content)),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), taken = _taken;
    Widget action(String label, IconData icon, VoidCallback? onTap) => IconButton(tooltip: label, iconSize: onMac ? 18 : 22, color: c.quiet, onPressed: onTap, icon: Icon(icon));
    return Scaffold(
      appBar: PageBar(
        title: Text(_chosen.isNotEmpty && !onMac ? '已选 ${_chosen.length} 项' : widget.name),
        actions: [
          if (_chosen.isNotEmpty && !onMac) action('取消选择', Icons.close_rounded, () => setState(_chosen.clear)) else action(onMac ? '从这台 Mac 存入' : '从手机存入', Icons.upload_rounded, _bring),
          if (onMac) action('存到这台 Mac', Icons.download_rounded, taken.isEmpty ? null : () => _keep(taken)),
          action('刷新', Icons.refresh_rounded, _read),
        ],
      ),
      body: Column(children: [
        Expanded(
          child: ValueListenableBuilder(
            valueListenable: widget.transfers.hover,
            builder: (context, over, child) => Stack(children: [
              Positioned.fill(child: child!),
              Positioned.fill(child: IgnorePointer(child: AnimatedOpacity(opacity: over ? 1 : 0, duration: const Duration(milliseconds: 120), child: Container(margin: const EdgeInsets.all(8), alignment: Alignment.center, decoration: BoxDecoration(color: c.ground.withValues(alpha: .82), borderRadius: BorderRadius.circular(12), border: Border.all(color: c.plexus, width: 2)), child: Text('存到“${widget.name}”', style: c.body.copyWith(fontSize: pt(19), fontWeight: FontWeight.w600, color: c.plexus)))))),
            ]),
            child: _total == null
                ? _Waiting(error: _error, onRetry: _read)
                : GestureDetector(
                    behavior: HitTestBehavior.translucent,
                    onTap: onMac && _chosen.isNotEmpty ? () => setState(_chosen.clear) : null,
                    child: _total == 0
                        ? Center(child: Text(onMac ? '这个文件夹是空的。可以把文件拖进来。' : '这个文件夹是空的。', style: c.body.copyWith(color: c.quiet)))
                        : RefreshIndicator.adaptive(
                            onRefresh: _read,
                            child: ListView.builder(
                              physics: const AlwaysScrollableScrollPhysics(),
                              padding: EdgeInsets.only(top: 4, bottom: 16 + MediaQuery.paddingOf(context).bottom),
                              itemCount: _rows.length + (_rows.length < _total! ? 1 : 0),
                              itemBuilder: (context, i) {
                                if (i < _rows.length) return _row(c, _rows[i]);
                                unawaited(_read(more: true));
                                return Padding(padding: const EdgeInsets.all(20), child: Center(child: WorkingDots(color: c.quiet, size: 18)));
                              },
                            ),
                          ),
                  ),
          ),
        ),
        if (!onMac) Presence(child: taken.isEmpty ? null : Padding(padding: const EdgeInsets.fromLTRB(gutter, 8, gutter, 12), child: PrimaryButton('存到手机 · ${taken.length} 项', onTap: () => _keep(taken)))),
        TransferBar(transfers: widget.transfers),
      ]),
    );
  }
}

class _Mark extends StatelessWidget {
  const _Mark(this.on);
  final bool on;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    return AnimatedContainer(
      duration: const Duration(milliseconds: 140),
      width: 22,
      height: 22,
      alignment: Alignment.center,
      decoration: BoxDecoration(shape: BoxShape.circle, color: on ? c.plexus : Colors.transparent, border: Border.all(color: on ? c.plexus : c.controlBorder, width: 1.4)),
      child: on ? PanelGlyph(PanelIcon.check, size: 13, color: c.onPlexus, stroke: 2) : null,
    );
  }
}

/// What is on its way, at the bottom of the pages about files. Afterwards it
/// says what came of it, until it is put away.
class TransferBar extends StatelessWidget {
  const TransferBar({super.key, required this.transfers});
  final Transfers transfers;

  static String _what(Transfer t) => switch (t.stage) {
    TransferStage.waiting => '排队中',
    TransferStage.moving => t.size == 0 ? (t.up ? '正在存到电脑' : '正在接收') : '${t.up ? '正在存到电脑' : '正在接收'} · ${sizeText(t.moved)} / ${sizeText(t.size)}',
    TransferStage.checking => '正在核对',
    TransferStage.done => t.up ? '已存到电脑，并核对无误' : onMac ? '已存好，并核对无误' : '已存到“下载”，并核对无误',
    TransferStage.failed => t.error!,
    TransferStage.cancelled => '已取消',
  };

  void _all(BuildContext context, BuildContext at) => unawaited(showPanelSheet<void>(context, from: at, (sheet) => ListenableBuilder(
    listenable: transfers,
    builder: (_, _) {
      final c = PanelColors.of(sheet);
      return ListView(shrinkWrap: true, padding: const EdgeInsets.only(bottom: 16), children: [
        Group(children: [
          for (final t in transfers.all)
            GroupRow(
              title: t.name,
              detail: _what(t),
              color: t.stage == TransferStage.failed ? c.errorText : null,
              onTap: t.stage == TransferStage.done && !t.up && t.where != null ? () => transfers.bridge.show(t.where!).ignore() : null,
              trailing: t.active ? GlyphButton(PanelIcon.close, label: '取消 ${t.name}', size: 14, extent: 32, onTap: () => transfers.cancel(t)) : null,
            ),
        ]),
      ]);
    },
  )));

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: transfers,
    builder: (context, _) {
      final c = PanelColors.of(context), all = transfers.all, active = transfers.active;
      if (all.isEmpty) return const Presence(child: null);
      final t = active.firstOrNull ?? all.last, failed = all.where((t) => t.stage == TransferStage.failed), total = all.fold(0, (sum, t) => sum + t.size), moved = all.fold(0, (sum, t) => sum + (t.active ? t.moved : t.size));
      final title = active.isEmpty && all.length > 1 ? '${all.length} 项' : t.name, kept = active.isEmpty && !all.last.up && all.last.stage == TransferStage.done ? all.last.where : null;
      final detail = active.isEmpty ? (failed.isNotEmpty ? failed.last.error! : _what(t)) : [_what(t), if (active.length > 1) '还有 ${active.length - 1} 项'].join(' · ');
      return Presence(
        child: Builder(
          builder: (at) => DecoratedBox(
            decoration: BoxDecoration(color: c.raised, border: Border(top: BorderSide(color: c.hairline))),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              SizedBox(height: 2, child: active.isEmpty ? null : LinearProgressIndicator(value: total == 0 ? null : moved / total, backgroundColor: Colors.transparent, color: c.plexus)),
              SafeArea(
                top: false,
                child: Pressable(
                  scale: 1,
                  radius: 0,
                  onTap: () => _all(context, at),
                  child: Padding(
                    padding: EdgeInsets.fromLTRB(onMac ? 16 : 20, onMac ? 7 : 10, 8, onMac ? 7 : 10),
                    child: Row(children: [
                      Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: c.body.copyWith(height: 1.35, color: c.strong)), Text(detail, maxLines: 2, overflow: TextOverflow.ellipsis, style: c.secondary.copyWith(color: active.isEmpty && failed.isNotEmpty ? c.errorText : null))])),
                      if (kept != null) TextButton(onPressed: () => transfers.bridge.show(kept).ignore(), child: Text(onMac ? '在访达中显示' : '打开', style: TextStyle(color: c.plexus))),
                      GlyphButton(PanelIcon.close, label: active.isEmpty ? '收起' : '取消', size: 15, extent: onMac ? 28 : 44, onTap: () => active.isEmpty ? transfers.tidy() : active.length == 1 ? transfers.cancel(t) : _all(context, at)),
                    ]),
                  ),
                ),
              ),
            ]),
          ),
        ),
      );
    },
  );
}
