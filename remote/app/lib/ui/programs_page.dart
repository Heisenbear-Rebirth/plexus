import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../link/computer_link.dart';
import '../session_model.dart' show Json;
import 'desk.dart';
import 'icons.dart';
import 'motion.dart';
import 'theme.dart';
import 'widgets.dart';

/// The pictures of programs, kept as long as the app runs, so that each one
/// comes from the computer once.
final Map<String, Uint8List> _pictures = {};

Future<Json> readPrograms(ComputerLink link) async {
  final found = await link.ask('programs', {'known': [..._pictures.keys]});
  (found['icons'] as Map?)?.forEach((key, data) => _pictures[key as String] = base64Decode(data as String));
  return found;
}

/// A window's title without the program's name, which stands next to it anyway.
String windowTitle(Json window) {
  final title = window['title'] as String, name = window['name'] as String, end = ' - $name';
  return title.endsWith(end) ? title.substring(0, title.length - end.length) : title;
}

String _names(Iterable<Json> sessions) => sessions.map((s) => '“${s['name']}”').join('、');

/// Closes windows once the user has agreed to what ends with them. What did
/// not close, in words; empty if all did, null if the user changed their mind.
Future<String?> closeWindows(BuildContext context, ComputerLink link, List<Json> chosen) async {
  final sessions = [for (final w in chosen) ...((w['sessions'] as List?) ?? const []).cast<Json>()], busy = sessions.where((s) => s['busy'] == true);
  if (sessions.isNotEmpty) {
    final detail = busy.isEmpty ? '${_names(sessions)}会一起关闭，之后可以再从这里打开。' : '${_names(busy)}还没有结束，关闭会中断${busy.length == 1 ? '它' : '它们'}。';
    if (!await confirm(context, title: chosen.length == 1 ? '关闭这个窗口？' : '关闭 ${chosen.length} 个窗口？', detail: detail, action: busy.isEmpty ? '关闭' : '仍然关闭', danger: true)) return null;
  }
  final results = ((await link.ask('programs-close', {'ids': [for (final w in chosen) w['id']], 'despite': busy.isNotEmpty}))['results'] as List).cast<Json>();
  return leftOpen(results);
}

String leftOpen(List<Json> results) {
  String named(String state) => results.where((r) => r['state'] == state).map((r) => '“${r['name']}”').join('、');
  final open = named('open'), system = named('system');
  return [if (open.isNotEmpty) '$open没有关闭，可能在等你保存或确认。', if (system.isNotEmpty) '$system以管理员身份运行，只能在电脑上关闭。'].join();
}

/// What is open on the computer, to close some of it at any time, and what is in its tray.
class ProgramsPage extends StatefulWidget {
  const ProgramsPage({super.key, required this.link});
  final ComputerLink link;
  @override
  State<ProgramsPage> createState() => _ProgramsPageState();
}

class _ProgramsPageState extends State<ProgramsPage> {
  Json? _found;
  String? _error, _left;
  bool _busy = false;
  final Set<String> _chosen = {};

  List<Json> _list(String key) => ((_found?[key] as List?) ?? const []).cast<Json>();

  @override
  void initState() {
    super.initState();
    unawaited(_read());
  }

  Future<void> _read() async {
    try {
      final found = await readPrograms(widget.link);
      if (!mounted) return;
      setState(() {
        _found = found;
        _error = null;
        _chosen.retainAll([for (final w in _list('windows')) w['id'] as String]);
      });
    } on LinkException catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  Future<void> _run(Future<String?> Function() work) async {
    setState(() => _busy = true);
    try {
      final left = await work();
      if (left != null) {
        _left = left;
        await _read();
      }
    } on LinkException catch (e) {
      _left = e.message;
      await _read();
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _close() => _run(() => closeWindows(context, widget.link, [for (final w in _list('windows')) if (_chosen.contains(w['id'])) w]));

  Future<void> _quit(Json program) => _run(() async {
    final results = ((await widget.link.ask('programs-close', {'ids': [program['id']]}))['results'] as List).cast<Json>();
    return results.first['state'] == 'closed' ? '' : '“${program['name']}”没有退出。有些程序不允许这样退出，比如安全软件。';
  });

  Future<void> _first(Json program, bool on) async {
    setState(() => program['first'] = on);
    try {
      await widget.link.ask('programs-first', {'program': program['id'], 'on': on});
    } on LinkException catch (e) {
      if (!mounted) return;
      _left = e.message;
      await _read();
    }
  }

  void _tray(BuildContext at, Json program) => showPanelSheet<void>(
    context,
    from: at,
    (sheet) => StatefulBuilder(
      builder: (_, change) {
        final c = PanelColors.of(sheet), first = program['first'] == true, open = program['open'] == true;
        void set(bool on) {
          unawaited(_first(program, on));
          change(() {});
        }

        return ListView(shrinkWrap: true, padding: const EdgeInsets.only(bottom: 16), children: [
          Padding(padding: const EdgeInsets.fromLTRB(24, 0, 24, 16), child: Text(program['name'] as String, style: c.body.copyWith(fontSize: pt(19), height: 1.35, fontWeight: FontWeight.w600, color: c.strong))),
          Group(note: first ? '关机前会先请它自己退出。' : '关机时不去动它，由 Windows 处理。', children: [
            GroupRow(title: '关机前先退出', onTap: () => set(!first), trailing: Toggle(value: first, onChanged: set)),
            GroupRow(
              title: '现在退出',
              detail: open ? '窗口开着，会一起关闭' : null,
              color: c.errorText,
              onTap: () {
                Navigator.of(sheet).pop();
                unawaited(_quit(program));
              },
            ),
          ]),
        ]);
      },
    ),
  );

  Widget _picture(PanelColors c, Json program) {
    final data = _pictures[program['icon']];
    return SizedBox.square(dimension: onMac ? 24 : 28, child: data == null ? DecoratedBox(decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(7))) : Image.memory(data, gaplessPlayback: true, filterQuality: FilterQuality.medium, excludeFromSemantics: true));
  }

  Widget _window(PanelColors c, Json window) {
    final id = window['id'] as String, chosen = _chosen.contains(id), busy = ((window['sessions'] as List?) ?? const []).cast<Json>().where((s) => s['busy'] == true).length, title = windowTitle(window), name = window['name'] as String;
    return Semantics(
      selected: chosen,
      child: GroupRow(
        title: title,
        detail: [if (title != name) name, if (busy > 0) '$busy 个会话还没有结束'].join(' · '),
        leading: _picture(c, window),
        trailing: AnimatedContainer(
          duration: const Duration(milliseconds: 140),
          width: 22,
          height: 22,
          alignment: Alignment.center,
          decoration: BoxDecoration(shape: BoxShape.circle, color: chosen ? c.plexus : Colors.transparent, border: Border.all(color: chosen ? c.plexus : c.controlBorder, width: 1.4)),
          child: chosen ? PanelGlyph(PanelIcon.check, size: 13, color: c.onPlexus, stroke: 2) : null,
        ),
        onTap: _busy ? null : () => setState(() => chosen ? _chosen.remove(id) : _chosen.add(id)),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), windows = _list('windows'), tray = _list('tray'), left = _error ?? _left;
    return Scaffold(
      appBar: PageBar(title: const Text('电脑上的程序'), actions: [IconButton(tooltip: '刷新', iconSize: onMac ? 18 : 22, color: c.quiet, onPressed: _busy ? null : _read, icon: const Icon(Icons.refresh_rounded))]),
      body: Column(children: [
        Expanded(
          child: _found == null
              ? Center(child: _error == null ? WorkingDots(color: c.quiet, size: 22) : Padding(padding: const EdgeInsets.all(32), child: Text(_error!, textAlign: TextAlign.center, style: c.secondary)))
              : PageList(children: [
                  if (left != null && left.isNotEmpty) Padding(padding: const EdgeInsets.fromLTRB(30, 16, 30, 0), child: Text(left, style: c.secondary.copyWith(color: c.errorText))),
                  Group(title: '打开的窗口', note: windows.isEmpty ? null : '和点窗口的关闭按钮一样，不会强制结束。', children: windows.isEmpty ? [GroupRow(title: '没有打开的窗口', color: c.quiet)] : [for (final w in windows) _window(c, w)]),
                  if (tray.isNotEmpty)
                    Group(title: '托盘', note: '关机时由 Windows 处理，除非你让它先退出。', children: [
                      for (final program in tray) Builder(builder: (at) => GroupRow(title: program['name'] as String, detail: program['first'] == true ? '关机前先退出' : null, leading: _picture(c, program), chevron: true, onTap: _busy ? null : () => _tray(at, program))),
                    ]),
                ]),
        ),
        Presence(
          child: _chosen.isEmpty
              ? null
              : LayoutBuilder(
                  builder: (context, box) => Padding(
                    padding: EdgeInsets.fromLTRB(gutter + sideOf(box.maxWidth), 8, gutter + sideOf(box.maxWidth), 14 + MediaQuery.paddingOf(context).bottom),
                    child: PrimaryButton('关闭 ${_chosen.length} 个窗口', busy: _busy, onTap: _close),
                  ),
                ),
        ),
      ]),
    );
  }
}
