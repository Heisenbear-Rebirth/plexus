import 'dart:async';

import 'package:flutter/material.dart';

import '../app_state.dart';
import '../link/computer_link.dart';
import '../link/pairing.dart';
import '../session_model.dart';
import 'arrange.dart';
import 'desk.dart';
import 'files_page.dart';
import 'icons.dart';
import 'login_page.dart';
import 'mail_page.dart';
import 'maintenance.dart';
import 'motion.dart';
import 'power.dart';
import 'programs_page.dart';
import 'scan_page.dart';
import 'session_page.dart';
import 'settings_page.dart';
import 'theme.dart';
import 'update_card.dart';
import 'widgets.dart';

/// The sessions of one computer, those that need the user first.
class HomePage extends StatefulWidget {
  const HomePage({super.key, required this.app});
  final AppState app;
  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> {
  // Made before there was a computer, it is the way to the first one and stays
  // that while it makes room for the list.
  late final bool _first = app.computer == null;
  bool _pairing = false;
  String? _error;
  String _filter = '';
  final FocusNode _search = FocusNode();

  /// The session next to the list, in a window.
  String? _chosen;
  // Lists that show their closed sessions too.
  final Set<String> _all = {};

  AppState get app => widget.app;

  @override
  void initState() {
    super.initState();
    final code = app.pendingCode;
    if (code != null) WidgetsBinding.instance.addPostFrameCallback((_) => _pair(code));
    app.addListener(_requested);
    WidgetsBinding.instance.addPostFrameCallback((_) => _requested());
  }

  @override
  void dispose() {
    app.removeListener(_requested);
    _search.dispose();
    super.dispose();
  }

  /// A notification was tapped: its session goes on top of the list, whatever was open.
  void _requested() {
    final id = app.openRequest, link = app.link;
    if (id == null || link == null || !mounted) return;
    final known = app.sessions?.where((s) => s['id'] == id).firstOrNull;
    if (known == null && app.sessions == null && link.state != LinkState.computerOffline) return; // The list is on its way.
    app.openRequest = null;
    if (app.viewing == id && onMac) DeskShell.current?.back(); // Something else may lie over it.
    if (app.viewing == id || known == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      Navigator.of(context).popUntil((route) => route.isFirst);
      _open(known);
    });
  }

  void _open(Json session) {
    final id = session['id'] as String;
    if (onMac) {
      // Chosen again, it comes back to the front without starting over.
      if (id == _chosen && DeskShell.current != null) return DeskShell.current!.back();
      setState(() => _chosen = id);
    }
    unawaited(openPage<void>(context, SessionPage(key: ValueKey(id), link: app.link!, session: session, app: app), top: true));
  }

  void _openMail() => unawaited(openPage<void>(context, MailPage(link: app.link!), above: true));
  void _openSettings() => unawaited(openPage<void>(context, SettingsPage(app: app, onScan: _scan), above: true));

  Future<void> _scan() async {
    final code = await askForCode(context);
    if (code != null && mounted) await _pair(code);
  }

  /// What was chosen in the menu bar.
  void _command(String command) {
    switch (command) {
      case 'settings':
        _openSettings();
      case 'search':
        _search.requestFocus();
      case 'refresh':
        unawaited(app.refresh());
      case 'next' || 'previous':
        final rows = {for (final s in _inOrder.reversed) s['id']: s}.values.toList().reversed.toList(), at = rows.indexWhere((s) => s['id'] == _chosen), to = command == 'next' ? at + 1 : at < 0 ? rows.length - 1 : at - 1;
        if (to >= 0 && to < rows.length) _open(rows[to]);
    }
  }

  /// The sessions that open here, from the top of the list as it is shown.
  List<Json> _inOrder = [];

  Future<void> _pair(PairingCode code) async {
    setState(() {
      _pairing = true;
      _error = null;
    });
    try {
      await app.addComputer(code);
    } on LinkException catch (e) {
      app.pendingCode = null;
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _pairing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    if (_first || app.computer == null) return _welcome(c);
    final sessions = app.sessions, link = app.link!;
    if (onMac) return DeskShell(app: app, onCommand: _command, sidebar: _sidebar(c, sessions, link));
    return Scaffold(
      body: RefreshIndicator.adaptive(
        edgeOffset: 130,
        onRefresh: app.refresh,
        child: CustomScrollView(physics: const AlwaysScrollableScrollPhysics(), slivers: [
          SliverAppBar(
            pinned: true,
            expandedHeight: 112,
            backgroundColor: c.ground,
            actions: [IconButton(tooltip: '通信记录', icon: Icon(Icons.forum_outlined, color: c.quiet, size: 22), onPressed: _openMail), IconButton(tooltip: '设置', icon: Icon(Icons.settings_outlined, color: c.quiet, size: 22), onPressed: _openSettings), const SizedBox(width: 4)],
            flexibleSpace: FlexibleSpaceBar(expandedTitleScale: 1.7, titlePadding: const EdgeInsetsDirectional.only(start: 20, bottom: 14), title: Text('会话', style: c.body.copyWith(fontSize: pt(19), height: 1.2, fontWeight: FontWeight.w700, letterSpacing: -.3, color: c.strong))),
          ),
          SliverToBoxAdapter(child: _computer(c, link)),
          SliverToBoxAdapter(child: PowerCard(app: app)),
          SliverToBoxAdapter(child: UpdateCard(app: app)),
          ..._content(c, sessions, link),
        ]),
      ),
    );
  }

  List<Widget> _content(PanelColors c, List<Json>? sessions, ComputerLink link) => [
    // Asked once, when there is something to be told about.
    if (!app.notify && !app.askedNotify && !app.noticesUnsupported && link.state == LinkState.online && (sessions?.isNotEmpty ?? false)) SliverToBoxAdapter(child: _AskToNotify(app: app)),
    if (link.state == LinkState.rejected)
      SliverToBoxAdapter(child: _Notice(text: onMac ? '这台电脑已移除这台 Mac，需要重新配对。' : '这台电脑已移除本手机，需要重新扫码配对。', action: onMac ? '重新配对' : '扫码配对', onTap: _scan))
    else if (sessions == null)
      SliverFillRemaining(hasScrollBody: false, child: Center(child: link.state == LinkState.computerOffline ? Padding(padding: EdgeInsets.all(onMac ? 24 : 40), child: Text('电脑没有连上服务器。\n请确认电脑已开机、Plexus 正在运行，并打开了远程控制。', textAlign: TextAlign.center, style: c.body.copyWith(color: c.quiet, height: 1.6))) : WorkingDots(color: c.quiet, size: 24)))
    else
      ..._sessions(c, sessions, link),
    const SliverToBoxAdapter(child: SafeArea(top: false, child: SizedBox(height: 24))),
  ];

  /// The list in a window. What stays in place is above it: the computer, the search and the views.
  Widget _sidebar(PanelColors c, List<Json>? sessions, ComputerLink link) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
    SizedBox(
      height: DeskShell.bar,
      child: Stack(children: [
        const Positioned.fill(child: WindowHandle()),
        Positioned(right: 10, top: 0, bottom: 0, child: Row(children: [_tool(c, '通信记录', Icons.forum_outlined, _openMail), _tool(c, '设置', Icons.settings_outlined, _openSettings)])),
      ]),
    ),
    _computer(c, link),
    if (sessions != null && sessions.isNotEmpty)
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 6, 12, 2),
        child: TextField(
          focusNode: _search,
          onChanged: (v) => setState(() => _filter = v),
          autocorrect: false,
          style: c.body.copyWith(height: 1.25),
          decoration: InputDecoration(hintText: '搜索会话', isDense: true, filled: true, fillColor: c.fillControl, prefixIcon: Icon(Icons.search_rounded, size: 15, color: c.quiet), prefixIconConstraints: const BoxConstraints(minWidth: 28), contentPadding: const EdgeInsets.symmetric(vertical: 7), enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(7), borderSide: BorderSide.none), focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(7), borderSide: BorderSide(color: c.plexus, width: 1.5))),
        ),
      ),
    if (app.layout != null && sessions != null && sessions.isNotEmpty)
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 6, 12, 2),
        child: Container(padding: const EdgeInsets.all(2), decoration: BoxDecoration(color: c.fillControl, borderRadius: BorderRadius.circular(8)), child: Choice(options: _views, value: app.view, onChanged: app.setView)),
      ),
    Expanded(
      child: CustomScrollView(slivers: [SliverToBoxAdapter(child: PowerCard(app: app)), SliverToBoxAdapter(child: UpdateCard(app: app)), ..._content(c, sessions, link)]),
    ),
  ]);

  Widget _tool(PanelColors c, String label, IconData icon, VoidCallback onTap) => Pressable(label: label, radius: 7, scale: .92, onTap: onTap, child: SizedBox(width: 30, height: 28, child: Icon(icon, size: 17, color: c.quiet)));

  void _files(ComputerLink link) => unawaited(openPage<void>(context, FilesPage(link: link, transfers: app.transfers), above: true));
  void _programs(ComputerLink link) => unawaited(openPage<void>(context, ProgramsPage(link: link), above: true));

  Widget _computer(PanelColors c, ComputerLink link) {
    final (Color tone, String text) = switch (link.state) {
      LinkState.online => (c.success, '已连接'),
      LinkState.connecting => (c.warning, '正在连接…'),
      LinkState.computerOffline => (c.dotRest, app.sessions == null ? '不在线' : '不在线，以下是断开前的状态'),
      _ => (c.error, '已断开'),
    };
    return Padding(
      padding: onMac ? const EdgeInsets.fromLTRB(20, 0, 10, 2) : const EdgeInsets.fromLTRB(20, 0, 8, 4),
      child: Row(children: [
        AnimatedContainer(duration: const Duration(milliseconds: 240), width: 8, height: 8, decoration: BoxDecoration(color: tone, shape: BoxShape.circle)),
        const SizedBox(width: 8),
        Expanded(child: SoftText('${app.computer!.name} · $text', style: c.secondary)),
        if (app.computers.length > 1) Builder(builder: (at) => Pressable(label: '切换电脑', onTap: () => _switch(at), child: Padding(padding: onMac ? const EdgeInsets.symmetric(horizontal: 8, vertical: 4) : const EdgeInsets.symmetric(horizontal: 12, vertical: 13), child: Text('切换', style: c.body.copyWith(color: c.plexus))))),
        if (link.state == LinkState.online && app.files) onMac ? _tool(c, '电脑上的文件', Icons.folder_outlined, () => _files(link)) : IconButton(tooltip: '电脑上的文件', icon: Icon(Icons.folder_outlined, size: 20, color: c.quiet), onPressed: () => _files(link)),
        if (link.state == LinkState.online && app.power != null) onMac ? _tool(c, '电脑上的程序', Icons.web_asset_rounded, () => _programs(link)) : IconButton(tooltip: '电脑上的程序', icon: Icon(Icons.web_asset_rounded, size: 20, color: c.quiet), onPressed: () => _programs(link)),
        if (link.state == LinkState.online && app.power != null) if (onMac) Builder(builder: (at) => _tool(c, '关机', Icons.power_settings_new_rounded, () => showPanelSheet<void>(context, from: at, (_) => PowerSheet(app: app)))) else IconButton(tooltip: '关机', icon: Icon(Icons.power_settings_new_rounded, size: 20, color: c.quiet), onPressed: () => showPanelSheet<void>(context, (_) => PowerSheet(app: app))),
      ]),
    );
  }

  Future<void> _switch(BuildContext at) => showPanelSheet<void>(
    context,
    from: at,
    width: 260,
    (context) => ListView(shrinkWrap: true, padding: const EdgeInsets.only(bottom: 16), children: [
      Group(children: [for (final computer in app.computers) GroupRow(title: computer.name, trailing: computer.id == app.computer?.id ? PanelGlyph(PanelIcon.check, color: PanelColors.of(context).ink) : null, onTap: () { Navigator.pop(context); unawaited(app.select(computer)); })]),
    ]),
  );

  void _tap(Json session) => opensHere(session) ? _open(session) : notify(ScaffoldMessenger.of(context), session['missing'] == true ? '这个会话在电脑上没有找到' : '${clientName(session['client'])} 会话只能在电脑上操作');

  List<Widget> _sessions(PanelColors c, List<Json> sessions, ComputerLink link) {
    final live = link.state == LinkState.online || link.state == LinkState.connecting, view = app.layout == null ? 'state' : app.view;
    final q = _filter.trim().toLowerCase(), found = sessions.where((s) => q.isEmpty || '${s['name']} ${s['folder']} ${s['client'] ?? ''}'.toLowerCase().contains(q)).toList();
    if (sessions.isEmpty) return [SliverFillRemaining(hasScrollBody: false, child: Center(child: Text('还没有会话。', style: c.body.copyWith(color: c.quiet))))];
    // Which way the views lie next to each other, for the way they come in.
    final at = _views.keys.toList().indexOf(view), from = Offset(at > _shownAt ? 24 : at < _shownAt ? -24 : 0, 0);
    _shownAt = at;
    _inOrder = [];
    SessionRow row(Json session, {bool folder = true}) {
      if (opensHere(session)) _inOrder.add(session);
      return SessionRow(key: ValueKey(session['id']), session: session, live: live, folder: folder, chosen: onMac && session['id'] == _chosen, onTap: () => _tap(session));
    }

    final waiting = found.where((s) => s['state'] == 'waiting').toList(), nothing = Padding(key: const ValueKey('nothing'), padding: const EdgeInsets.all(40), child: Text('没有匹配的会话。', textAlign: TextAlign.center, style: c.body.copyWith(color: c.quiet)));
    final attention = waiting.isEmpty ? null : SessionSection(key: const ValueKey('waiting'), title: '等你处理', count: waiting.length, tone: c.attention, rows: [for (final s in waiting) row(s)]);
    final List<Widget> content;
    if (view == 'groups') {
      final byAddress = {for (final s in sessions) addressOf(s): s}, groups = q.isEmpty ? app.groups : [for (final g in app.groups) if ('${g['name']}'.toLowerCase().contains(q) || (g['members'] as List).any((m) => found.contains(byAddress[(m as Map)['address']]))) g];
      content = [
        SliverToBoxAdapter(child: LiveColumn(children: [?attention, if (groups.isEmpty) q.isNotEmpty ? nothing : Padding(key: const ValueKey('none'), padding: const EdgeInsets.fromLTRB(40, 48, 40, 8), child: Text('为同一个目标，把几个会话放在一起。', textAlign: TextAlign.center, style: c.body.copyWith(color: c.quiet)))])),
        GroupsSliver(app: app, groups: groups, sessions: byAddress, live: live, movable: q.isEmpty && link.state == LinkState.online, chosen: _chosen, onOpen: _tap),
        if (q.isEmpty && onMac)
          SliverToBoxAdapter(child: Padding(padding: const EdgeInsets.fromLTRB(10, 12, 10, 0), child: _add(c, '新建分组', () => openPage<void>(context, GroupPage(app: app), above: true))))
        else if (q.isEmpty)
          SliverToBoxAdapter(child: Padding(padding: const EdgeInsets.fromLTRB(gutter, 20, gutter, 0), child: Group(margin: EdgeInsets.zero, note: app.groups.length > 1 ? '长按分组或会话可以调整顺序。' : null, children: [GroupRow(title: '新建分组', color: c.plexus, onTap: () => openPage<void>(context, GroupPage(app: app)))]))),
      ];
      for (final group in groups) {
        if (!app.folded.contains('group:${group['id']}')) _inOrder.addAll([for (final member in (group['members'] as List).cast<Json>()) ?byAddress[member['address']]].where(opensHere));
      }
    } else {
      final sections = view == 'directories' ? _directories(found, q, row) : _states(found, q, row);
      content = [SliverToBoxAdapter(child: Appear(key: ValueKey(view), from: from, child: LiveColumn(children: [?attention, ...sections, if (waiting.isEmpty && sections.isEmpty) nothing])))];
    }
    return [
      if (app.layout != null && !onMac)
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(gutter, 10, gutter, 0),
            child: Container(padding: const EdgeInsets.all(4), decoration: BoxDecoration(color: c.fillControl, borderRadius: BorderRadius.circular(15)), child: Choice(options: _views, value: view, onChanged: app.setView)),
          ),
        ),
      if (sessions.length > 8 && !onMac)
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
            child: TextField(onChanged: (v) => setState(() => _filter = v), autocorrect: false, style: c.body.copyWith(fontSize: pt(16), height: 1.25), decoration: InputDecoration(hintText: '搜索会话', isDense: true, filled: true, fillColor: c.fillControl, prefixIcon: Icon(Icons.search_rounded, size: 20, color: c.quiet), prefixIconConstraints: const BoxConstraints(minWidth: 40), contentPadding: const EdgeInsets.symmetric(vertical: 11), enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide.none))),
          ),
        ),
      SliverToBoxAdapter(child: Presence(child: app.restarts.isEmpty ? null : _restarts(c))),
      ...content,
    ];
  }

  static const Map<String, String> _views = {'state': '状态', 'directories': '目录', 'groups': '分组'};
  int _shownAt = 0;

  List<Widget> _states(List<Json> found, String q, SessionRow Function(Json) row) {
    List<Json> of(String state) => found.where((s) => s['state'] == state).toList();
    // Closed sessions of other programs are of no use here; their directory still lists them.
    final offline = of('offline').where(opensHere).toList(), shown = _all.contains('') || q.isNotEmpty ? offline : offline.take(5).toList();
    return [
      for (final (state, title) in const [('working', '工作中'), ('idle', '空闲'), ('limited', '等待额度恢复')])
        if (of(state) case final rows when rows.isNotEmpty) SessionSection(key: ValueKey(state), title: title, count: rows.length, rows: [for (final s in rows) row(s)]),
      if (shown.isNotEmpty) SessionSection(key: const ValueKey('offline'), title: '没有打开', rows: [for (final s in shown) row(s), if (shown.length < offline.length) _more('', offline.length)]),
    ];
  }

  List<Widget> _directories(List<Json> found, String q, SessionRow Function(Json, {bool folder}) row) => [
    for (final directory in app.directories)
      if ((directory['members'] as List).toSet() case final members)
        if (found.where((s) => members.contains(addressOf(s))).toList() case final rows when rows.isNotEmpty || q.isEmpty)
          _directory(directory, rows, q, row),
  ];

  Widget _directory(Json directory, List<Json> rows, String q, SessionRow Function(Json, {bool folder}) row) {
    final id = directory['id'] as String, key = 'directory:$id', folded = q.isEmpty && app.folded.contains(key), open = rows.where((s) => s['state'] != 'offline').toList(), closed = rows.where((s) => s['state'] == 'offline').toList();
    final shown = [...open, ..._all.contains(id) || q.isNotEmpty ? closed : closed.take(3)];
    return SessionSection(
      key: ValueKey(key),
      title: directory['name'] as String,
      count: rows.isEmpty ? null : rows.length,
      folded: folded,
      onFold: () => app.fold(key, !folded),
      empty: '最近 30 天没有会话。',
      rows: folded ? const [] : [for (final s in shown) row(s, folder: s['folder'] != directory['name']), if (shown.length < rows.length) _more(id, rows.length)],
    );
  }

  Widget _more(String key, int count) {
    final c = PanelColors.of(context), title = '显示全部 $count 个';
    void show() => setState(() => _all.add(key));
    return onMac ? _add(c, title, show, key: ValueKey('more:$key')) : GroupRow(key: ValueKey('more:$key'), title: title, color: c.plexus, onTap: show);
  }

  /// A row of the list in a window that is not a session.
  Widget _add(PanelColors c, String title, VoidCallback onTap, {Key? key}) => Pressable(key: key, onTap: onTap, scale: 1, radius: 7, child: Padding(padding: const EdgeInsets.fromLTRB(32, 6, 10, 6), child: Text(title, style: c.body.copyWith(height: 1.35, color: c.plexus))));

  Widget _restarts(PanelColors c) => SessionSection(
    title: 'Plexus 重启后等你确认接续',
    tone: c.attention,
    rows: [
      for (final item in app.restarts) GroupRow(key: ValueKey(item['id']), title: item['name'] as String, detail: '${item['work']}${item['connected'] == true ? '' : ' · 会话还没有打开'}', chevron: true, onTap: () => askToContinue(context, app, [item])),
      if (app.restarts.length > 1) GroupRow(key: const ValueKey('all'), title: '一起处理这 ${app.restarts.length} 个', color: c.plexus, onTap: () => askToContinue(context, app, app.restarts)),
    ],
  );

  Widget _welcome(PanelColors c) => onMac ? _welcomeDesk(c) : Scaffold(
    appBar: AppBar(backgroundColor: Colors.transparent, actions: [TextButton(onPressed: _pairing ? null : app.logout, child: Text('退出登录', style: c.body.copyWith(color: c.quiet))), const SizedBox(width: 8)]),
    body: SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(24, 0, 24, 24),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Spacer(),
          const Align(alignment: Alignment.centerLeft, child: PlexusMark(size: 56)),
          const SizedBox(height: 24),
          Text(_pairing ? '正在配对…' : '连接你的电脑', style: c.body.copyWith(fontSize: pt(32), height: 1.2, fontWeight: FontWeight.w700, letterSpacing: -.6, color: c.strong)),
          const SizedBox(height: 16),
          for (final (index, step) in const ['在电脑上打开 Plexus 的“设置 → 远程控制”。', '打开开关，登录同一个服务器和账号。', '点“配对新手机”，然后在这里扫码。'].indexed)
            Padding(padding: const EdgeInsets.only(bottom: 10), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [SizedBox(width: 26, child: Text('${index + 1}', style: c.body.copyWith(fontSize: pt(16), fontWeight: FontWeight.w600, color: c.plexus))), Expanded(child: Text(step, style: c.body.copyWith(fontSize: pt(16))))])),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(_error!, style: c.body.copyWith(color: c.errorText))),
          const Spacer(flex: 2),
          PrimaryButton('扫码配对', icon: Icons.qr_code_scanner_rounded, busy: _pairing, onTap: _scan),
        ]),
      ),
    ),
  );

  Widget _welcomeDesk(PanelColors c) => Scaffold(
    appBar: PageBar(title: const SizedBox(), actions: [TextButton(onPressed: _pairing ? null : app.logout, child: Text('退出登录', style: c.body.copyWith(color: c.quiet)))]),
    body: Padding(
      padding: const EdgeInsets.only(bottom: DeskShell.bar),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 340),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            const Align(alignment: Alignment.centerLeft, child: PlexusMark(size: 52)),
            const SizedBox(height: 20),
            Text(_pairing ? '正在配对…' : '连接你的电脑', style: c.body.copyWith(fontSize: pt(32), height: 1.2, fontWeight: FontWeight.w700, letterSpacing: -.5, color: c.strong)),
            const SizedBox(height: 14),
            for (final (index, step) in pairingSteps.indexed)
              Padding(padding: const EdgeInsets.only(bottom: 6), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [SizedBox(width: 20, child: Text('${index + 1}', style: c.body.copyWith(fontWeight: FontWeight.w600, color: c.plexus))), Expanded(child: Text(step, style: c.body))])),
            if (_error != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(_error!, style: c.body.copyWith(color: c.errorText))),
            const SizedBox(height: 20),
            PrimaryButton('输入配对码', busy: _pairing, onTap: _scan),
          ]),
        ),
      ),
    ),
  );
}

class _AskToNotify extends StatelessWidget {
  const _AskToNotify({required this.app});
  final AppState app;

  Future<void> _allow(BuildContext context) async {
    final messenger = ScaffoldMessenger.of(context);
    notify(messenger, await hinted(messenger, app.setNotify(true)) ? '已开启通知' : '系统没有允许通知，可以在“设置 → 通知”里再打开');
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), quiet = TextButton.styleFrom(minimumSize: Size(onMac ? 52 : 64, hit(48)), foregroundColor: c.quiet);
    return Padding(
      padding: onMac ? const EdgeInsets.fromLTRB(12, 10, 12, 0) : const EdgeInsets.fromLTRB(gutter, 16, gutter, 0),
      child: Container(
        padding: onMac ? const EdgeInsets.fromLTRB(12, 10, 6, 4) : const EdgeInsets.fromLTRB(18, 16, 10, 6),
        decoration: BoxDecoration(color: c.plexus.withValues(alpha: .1), borderRadius: BorderRadius.circular(onMac ? 10 : 16)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('离开应用时也知道进展', style: c.body.copyWith(fontSize: pt(16), fontWeight: FontWeight.w600, color: c.strong)),
          const SizedBox(height: 2),
          Padding(padding: const EdgeInsets.only(right: 8), child: Text('会话等你处理或完成一轮时通知你。${onMac ? '关掉窗口后也会收到，应用会留在程序坞。' : '工作期间，状态会留在通知栏。'}', style: c.body.copyWith(color: c.ink))),
          Row(mainAxisAlignment: MainAxisAlignment.end, children: [
            TextButton(style: quiet, onPressed: app.skipNotify, child: const Text('暂不')),
            TextButton(style: quiet.copyWith(foregroundColor: WidgetStatePropertyAll(c.plexus)), onPressed: () => _allow(context), child: const Text('开启通知', style: TextStyle(fontWeight: FontWeight.w600))),
          ]),
        ]),
      ),
    );
  }
}

class _Notice extends StatelessWidget {
  const _Notice({required this.text, required this.action, required this.onTap});
  final String text, action;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    return Padding(padding: const EdgeInsets.fromLTRB(16, 20, 16, 0), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [Text(text, style: c.body), const SizedBox(height: 16), PrimaryButton(action, onTap: onTap)]));
  }
}
