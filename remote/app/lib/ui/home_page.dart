import 'dart:async';

import 'package:flutter/material.dart';

import '../app_state.dart';
import '../link/computer_link.dart';
import '../link/pairing.dart';
import '../session_model.dart';
import 'icons.dart';
import 'login_page.dart';
import 'scan_page.dart';
import 'session_page.dart';
import 'settings_page.dart';
import 'theme.dart';
import 'widgets.dart';

/// The sessions of one computer, those that need the user first.
class HomePage extends StatefulWidget {
  const HomePage({super.key, required this.app});
  final AppState app;
  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> {
  bool _pairing = false;
  String? _error;
  String _filter = '';
  bool _all = false;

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
    super.dispose();
  }

  /// A notification was tapped: its session goes on top of the list, whatever was open.
  void _requested() {
    final id = app.openRequest, link = app.link;
    if (id == null || link == null || !mounted) return;
    final known = app.sessions?.where((s) => s['id'] == id).firstOrNull;
    if (known == null && app.sessions == null && link.state != LinkState.computerOffline) return; // The list is on its way.
    app.openRequest = null;
    if (app.viewing == id || known == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      Navigator.of(context).popUntil((route) => route.isFirst);
      _open(known);
    });
  }

  void _open(Json session) => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => SessionPage(link: app.link!, session: session, app: app)));

  Future<void> _scan() async {
    final code = await Navigator.of(context).push(MaterialPageRoute<PairingCode>(builder: (_) => const ScanPage()));
    if (code != null && mounted) await _pair(code);
  }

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
    if (app.computer == null) return _welcome(c);
    final sessions = app.sessions, link = app.link!;
    return Scaffold(
      body: RefreshIndicator.adaptive(
        edgeOffset: 130,
        onRefresh: app.refresh,
        child: CustomScrollView(physics: const AlwaysScrollableScrollPhysics(), slivers: [
          SliverAppBar(
            pinned: true,
            expandedHeight: 112,
            backgroundColor: c.ground,
            actions: [IconButton(tooltip: '设置', icon: Icon(Icons.settings_outlined, color: c.quiet, size: 22), onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => SettingsPage(app: app, onScan: _scan)))), const SizedBox(width: 4)],
            flexibleSpace: FlexibleSpaceBar(expandedTitleScale: 1.7, titlePadding: const EdgeInsetsDirectional.only(start: 20, bottom: 14), title: Text('会话', style: c.body.copyWith(fontSize: 19, height: 1.2, fontWeight: FontWeight.w700, letterSpacing: -.3, color: c.strong))),
          ),
          SliverToBoxAdapter(child: _computer(c, link)),
          // Asked once, when there is something to be told about.
          if (!app.notify && !app.askedNotify && !app.noticesUnsupported && link.state == LinkState.online && (sessions?.isNotEmpty ?? false)) SliverToBoxAdapter(child: _AskToNotify(app: app)),
          if (link.state == LinkState.rejected)
            SliverToBoxAdapter(child: _Notice(text: '这台电脑已移除本手机，需要重新扫码配对。', action: '扫码配对', onTap: _scan))
          else if (sessions == null)
            SliverFillRemaining(hasScrollBody: false, child: Center(child: link.state == LinkState.computerOffline ? Padding(padding: const EdgeInsets.all(40), child: Text('电脑没有连上服务器。\n请确认电脑已开机、Plexus 正在运行，并打开了远程控制。', textAlign: TextAlign.center, style: c.body.copyWith(color: c.quiet, height: 1.6))) : WorkingDots(color: c.quiet, size: 24)))
          else
            ..._sessions(c, sessions, link),
          const SliverToBoxAdapter(child: SafeArea(top: false, child: SizedBox(height: 24))),
        ]),
      ),
    );
  }

  Widget _computer(PanelColors c, ComputerLink link) {
    final (Color tone, String text) = switch (link.state) {
      LinkState.online => (c.success, '已连接'),
      LinkState.connecting => (c.warning, '正在连接…'),
      LinkState.computerOffline => (c.dotRest, app.sessions == null ? '不在线' : '不在线，以下是断开前的状态'),
      _ => (c.error, '已断开'),
    };
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 0, 20, 4),
      child: Row(children: [
        AnimatedContainer(duration: const Duration(milliseconds: 240), width: 8, height: 8, decoration: BoxDecoration(color: tone, shape: BoxShape.circle)),
        const SizedBox(width: 8),
        Flexible(child: Text('${app.computer!.name} · $text', style: c.secondary, overflow: TextOverflow.ellipsis)),
        if (app.computers.length > 1) Pressable(label: '切换电脑', onTap: _switch, child: Padding(padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 13), child: Text('切换', style: c.body.copyWith(color: c.plexus)))),
      ]),
    );
  }

  Future<void> _switch() => showPanelSheet<void>(
    context,
    (context) => ListView(shrinkWrap: true, padding: const EdgeInsets.only(bottom: 16), children: [
      Group(children: [for (final computer in app.computers) GroupRow(title: computer.name, trailing: computer.id == app.computer?.id ? PanelGlyph(PanelIcon.check, color: PanelColors.of(context).ink) : null, onTap: () { Navigator.pop(context); unawaited(app.select(computer)); })]),
    ]),
  );

  List<Widget> _sessions(PanelColors c, List<Json> sessions, ComputerLink link) {
    final q = _filter.trim().toLowerCase(), found = sessions.where((s) => q.isEmpty || '${s['name']} ${s['folder']}'.toLowerCase().contains(q)).toList();
    List<Json> of(Set<String> states) => found.where((s) => states.contains(s['state'])).toList();
    final offline = of({'offline'}), shown = _all || q.isNotEmpty ? offline : offline.take(5).toList();
    final groups = [('等你处理', of({'waiting'})), ('工作中', of({'working'})), ('空闲', of({'idle'})), ('等待额度恢复', of({'limited'})), ('没有打开', shown)].where((g) => g.$2.isNotEmpty);
    if (sessions.isEmpty) return [SliverFillRemaining(hasScrollBody: false, child: Center(child: Text('还没有 Claude 会话。', style: c.body.copyWith(color: c.quiet))))];
    return [
      if (sessions.length > 8)
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
            child: TextField(onChanged: (v) => setState(() => _filter = v), autocorrect: false, style: c.body.copyWith(fontSize: 16, height: 1.25), decoration: InputDecoration(hintText: '搜索会话', isDense: true, filled: true, fillColor: c.fillControl, prefixIcon: Icon(Icons.search_rounded, size: 20, color: c.quiet), prefixIconConstraints: const BoxConstraints(minWidth: 40), contentPadding: const EdgeInsets.symmetric(vertical: 11), enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide.none))),
          ),
        ),
      if (groups.isEmpty) SliverToBoxAdapter(child: Padding(padding: const EdgeInsets.all(40), child: Text('没有匹配的会话。', textAlign: TextAlign.center, style: c.body.copyWith(color: c.quiet)))),
      for (final (title, list) in groups)
        SliverToBoxAdapter(
          child: Group(title: title, children: [
            for (final session in list) SessionRow(key: ValueKey(session['id']), session: session, live: link.state == LinkState.online || link.state == LinkState.connecting, onTap: () => _open(session)),
            if (title == '没有打开' && shown.length < offline.length) GroupRow(title: '显示全部 ${offline.length} 个', color: c.plexus, onTap: () => setState(() => _all = true)),
          ]),
        ),
    ];
  }

  Widget _welcome(PanelColors c) => Scaffold(
    appBar: AppBar(backgroundColor: Colors.transparent, actions: [TextButton(onPressed: _pairing ? null : app.logout, child: Text('退出登录', style: c.body.copyWith(color: c.quiet))), const SizedBox(width: 8)]),
    body: SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(24, 0, 24, 24),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Spacer(),
          const Align(alignment: Alignment.centerLeft, child: PlexusMark(size: 56)),
          const SizedBox(height: 24),
          Text(_pairing ? '正在配对…' : '连接你的电脑', style: c.body.copyWith(fontSize: 32, height: 1.2, fontWeight: FontWeight.w700, letterSpacing: -.6, color: c.strong)),
          const SizedBox(height: 16),
          for (final (index, step) in const ['在电脑上打开 Plexus 的“设置 → 远程控制”。', '打开开关，登录同一个服务器和账号。', '点“配对新手机”，然后在这里扫码。'].indexed)
            Padding(padding: const EdgeInsets.only(bottom: 10), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [SizedBox(width: 26, child: Text('${index + 1}', style: c.body.copyWith(fontSize: 16, fontWeight: FontWeight.w600, color: c.plexus))), Expanded(child: Text(step, style: c.body.copyWith(fontSize: 16)))])),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(_error!, style: c.body.copyWith(color: c.errorText))),
          const Spacer(flex: 2),
          PrimaryButton('扫码配对', icon: Icons.qr_code_scanner_rounded, busy: _pairing, onTap: _scan),
        ]),
      ),
    ),
  );
}

class SessionRow extends StatelessWidget {
  const SessionRow({super.key, required this.session, required this.onTap, this.live = true});
  final Json session;

  /// False when this is only what was last known.
  final bool live;
  final VoidCallback onTap;

  static String ago(String? at) {
    final time = DateTime.tryParse(at ?? '');
    if (time == null) return '';
    final d = DateTime.now().difference(time);
    return d.inMinutes < 1 ? '刚刚' : d.inHours < 1 ? '${d.inMinutes} 分钟前' : d.inDays < 1 ? '${d.inHours} 小时前' : '${d.inDays} 天前';
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), state = session['state'] as String, percent = (session['percent'] as num?)?.toDouble();
    final sign = switch (state) {
      'waiting' => Container(width: 10, height: 10, decoration: BoxDecoration(color: c.attention, shape: BoxShape.circle, boxShadow: [BoxShadow(color: c.attention.withValues(alpha: .3), spreadRadius: 3.5)])),
      'working' => WorkingDots(color: c.working, size: 18, still: !live),
      'limited' => PanelGlyph(PanelIcon.warning, size: 16, color: c.warning),
      _ => Container(width: 8, height: 8, decoration: BoxDecoration(shape: BoxShape.circle, color: state == 'idle' ? c.success : null, border: state == 'idle' ? null : Border.all(color: c.dotRest, width: 1.5))),
    };
    return Pressable(
      onTap: onTap,
      scale: 1,
      radius: 0,
      child: AnimatedOpacity(
        duration: const Duration(milliseconds: 200),
        opacity: live ? 1 : .5,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 14, 12),
          child: Row(children: [
            SizedBox(width: 30, child: Align(alignment: Alignment.centerLeft, child: sign)),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(session['name'] as String, maxLines: 1, overflow: TextOverflow.ellipsis, style: c.body.copyWith(fontSize: 16, height: 1.35, fontWeight: FontWeight.w500, color: c.strong)),
                const SizedBox(height: 1),
                Text([session['folder'], if (session['maintaining'] == true) '正在整理上下文' else if (session['stopped'] == true) '整理上下文没有完成' else if (state == 'waiting') '等你确认或回答' else ago(session['updatedAt'] as String?)].where((t) => '$t'.isNotEmpty).join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis, style: c.secondary),
              ]),
            ),
            if (percent != null) Padding(padding: const EdgeInsets.only(left: 10), child: Semantics(label: '上下文 ${percent.round()}%', child: ContextRing(percent: percent, size: 20, color: percent >= (session['threshold'] as num? ?? 80) ? c.attention : c.plexus, track: c.ink.withValues(alpha: .13)))),
            const SizedBox(width: 6),
            PanelGlyph(PanelIcon.caretRight, size: 14, color: c.quiet.withValues(alpha: .6)),
          ]),
        ),
      ),
    );
  }
}

class _AskToNotify extends StatelessWidget {
  const _AskToNotify({required this.app});
  final AppState app;

  Future<void> _allow(BuildContext context) async {
    final messenger = ScaffoldMessenger.of(context);
    notify(messenger, await app.setNotify(true) ? '已开启通知' : '系统没有允许通知，可以在“设置 → 通知”里再打开');
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), quiet = TextButton.styleFrom(minimumSize: const Size(64, 48), foregroundColor: c.quiet);
    return Padding(
      padding: const EdgeInsets.fromLTRB(gutter, 16, gutter, 0),
      child: Container(
        padding: const EdgeInsets.fromLTRB(18, 16, 10, 6),
        decoration: BoxDecoration(color: c.plexus.withValues(alpha: .1), borderRadius: BorderRadius.circular(16)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('离开应用时也知道进展', style: c.body.copyWith(fontSize: 16, fontWeight: FontWeight.w600, color: c.strong)),
          const SizedBox(height: 2),
          Padding(padding: const EdgeInsets.only(right: 8), child: Text('会话等你处理或完成一轮时通知你。工作期间，状态会留在通知栏。', style: c.body.copyWith(color: c.ink))),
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
