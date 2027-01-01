import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../app_state.dart';
import '../link/computer_link.dart';
import '../session_model.dart';
import 'desk.dart';
import 'icons.dart';
import 'motion.dart';
import 'theme.dart';
import 'widgets.dart';

String addressOf(Json session) => session['address'] as String? ?? 'claude:${session['id']}';
bool opensHere(Json session) => (session['client'] ?? 'claude') == 'claude' && session['missing'] != true;
String clientName(Object? client) => switch (client) { 'codex' => 'Codex', 'opencode' => 'OpenCode', 'grok' => 'Grok Build', 'antigravity' => 'Antigravity', 'desktop' => 'Claude 桌面版', _ => 'Claude' };
Color cardColor(BuildContext context) => Flat.of(context) ? Colors.transparent : Theme.of(context).brightness == Brightness.dark ? PanelColors.of(context).raised : const Color(0xFFF6F5F3);

class SessionRow extends StatelessWidget {
  const SessionRow({super.key, required this.session, required this.onTap, this.live = true, this.folder = true, this.chosen = false});
  final Json session;

  /// Its page is the one next to the list.
  final bool chosen;

  /// False when this is only what was last known.
  final bool live;

  /// Whether to name its folder; under a directory's own heading it is known.
  final bool folder;
  final VoidCallback onTap;

  static String ago(String? at) {
    final time = DateTime.tryParse(at ?? '');
    if (time == null) return '';
    final d = DateTime.now().difference(time);
    return d.inMinutes < 1 ? '刚刚' : d.inHours < 1 ? '${d.inMinutes} 分钟前' : d.inDays < 1 ? '${d.inHours} 小时前' : '${d.inDays} 天前';
  }

  String _state() {
    if (session['missing'] == true) return '电脑上没有找到';
    if (session['maintaining'] == true) return '正在整理上下文';
    if (session['stopped'] == true) return '整理上下文需要你处理';
    return session['state'] == 'waiting' ? '等你确认或回答' : ago(session['updatedAt'] as String?);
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
    final details = [if (session['client'] != null && session['client'] != 'claude') clientName(session['client']), if (folder) session['folder'] as String? ?? '', _state()].where((t) => t.isNotEmpty).join(' · ');
    if (Flat.of(context)) return _flat(c, sign, details, percent);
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
            SizedBox(width: 30, child: AnimatedSwitcher(duration: const Duration(milliseconds: 200), layoutBuilder: (current, previous) => Stack(alignment: Alignment.centerLeft, children: [...previous, ?current]), child: KeyedSubtree(key: ValueKey(state), child: sign))),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(session['name'] as String, maxLines: 1, overflow: TextOverflow.ellipsis, style: c.body.copyWith(fontSize: pt(16), height: 1.35, fontWeight: FontWeight.w500, color: c.strong)),
                const SizedBox(height: 1),
                Text(details, maxLines: 1, overflow: TextOverflow.ellipsis, style: c.secondary),
              ]),
            ),
            if (percent != null)
              Padding(
                padding: const EdgeInsets.only(left: 10),
                child: Semantics(
                  label: '上下文 ${percent.round()}%',
                  child: LevelRing(percent: percent, color: _levelColor(c, percent), track: c.ink.withValues(alpha: .13)),
                ),
              ),
            const SizedBox(width: 6),
            Opacity(opacity: opensHere(session) ? 1 : 0, child: PanelGlyph(PanelIcon.caretRight, size: 14, color: c.quiet.withValues(alpha: .6))),
          ]),
        ),
      ),
    );
  }

  /// In the list of a window: denser, and the chosen one is marked.
  Widget _flat(PanelColors c, Widget sign, String details, double? percent) => Pressable(
    onTap: onTap,
    scale: 1,
    radius: 7,
    child: Container(
      padding: const EdgeInsets.fromLTRB(10, 6, 9, 6),
      decoration: BoxDecoration(color: chosen ? c.fillHover : null, borderRadius: BorderRadius.circular(7)),
      child: Opacity(
        opacity: live ? 1 : .5,
        child: Row(children: [
          SizedBox(width: 22, child: Align(alignment: Alignment.centerLeft, child: AnimatedSwitcher(duration: const Duration(milliseconds: 200), child: KeyedSubtree(key: ValueKey(session['state']), child: sign)))),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(session['name'] as String, maxLines: 1, overflow: TextOverflow.ellipsis, style: c.body.copyWith(height: 1.35, fontWeight: FontWeight.w500, color: opensHere(session) ? c.strong : c.quiet)),
              Text(details, maxLines: 1, overflow: TextOverflow.ellipsis, style: c.meta.copyWith(height: 1.35)),
            ]),
          ),
          if (percent != null)
            Padding(
              padding: const EdgeInsets.only(left: 8),
              child: Semantics(label: '上下文 ${percent.round()}%', child: LevelRing(size: 24, percent: percent, color: _levelColor(c, percent), track: c.ink.withValues(alpha: .13))),
            ),
        ]),
      ),
    ),
  );

  Color _levelColor(PanelColors c, double percent) => c.level(session['level'] as String? ?? (percent >= (session['threshold'] as num? ?? 80) ? 'high' : null));
}

/// A heading and a card of rows below it, which can be folded away. In a
/// window's list the rows lie on the list itself.
class SessionSection extends StatelessWidget {
  const SessionSection({super.key, required this.title, required this.rows, this.count, this.folded = false, this.onFold, this.trailing, this.empty, this.body, this.tone});
  final String title;

  /// Keyed; they unfold and fold away as they come and go.
  final List<Widget> rows;
  final int? count;
  final bool folded;
  final VoidCallback? onFold;
  final Widget? trailing, body;
  final String? empty;
  final Color? tone;

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    final flat = Flat.of(context), heading = Padding(
      padding: flat ? EdgeInsets.fromLTRB(onFold == null ? 10 : 4, 5, 6, 5) : EdgeInsets.fromLTRB(onFold == null ? 14 : 8, 10, 6, 8),
      child: Row(children: [
        if (onFold != null) Padding(padding: const EdgeInsets.only(right: 4), child: AnimatedRotation(turns: folded ? 0 : .25, duration: const Duration(milliseconds: 180), curve: easeOut, child: PanelGlyph(PanelIcon.caretRight, size: flat ? 11 : 14, color: c.quiet))),
        Flexible(child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: (flat ? c.meta : c.secondary).copyWith(fontWeight: FontWeight.w600, color: tone))),
        if (count != null) Padding(padding: const EdgeInsets.only(left: 6), child: Text('$count', style: c.meta)),
      ]),
    );
    return Padding(
      padding: flat ? const EdgeInsets.fromLTRB(10, 10, 10, 0) : const EdgeInsets.fromLTRB(gutter, 12, gutter, 0),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [Expanded(child: onFold == null ? heading : Semantics(expanded: !folded, child: Pressable(onTap: onFold, scale: 1, child: heading))), ?trailing]),
        Presence(
          child: folded
              ? null
              : Container(
                  clipBehavior: flat ? Clip.none : Clip.antiAlias,
                  decoration: BoxDecoration(color: cardColor(context), borderRadius: BorderRadius.circular(onMac ? 10 : 16)),
                  child: body ?? (rows.isEmpty ? Padding(padding: flat ? const EdgeInsets.fromLTRB(10, 2, 10, 6) : const EdgeInsets.all(16), child: Text(empty ?? '', style: c.secondary)) : LiveColumn(children: [for (final (index, row) in rows.indexed) Ruled(key: row.key, first: index == 0, child: row)])),
                ),
        ),
      ]),
    );
  }
}

/// A row with a line above it, unless it is the first.
class Ruled extends StatelessWidget {
  const Ruled({super.key, required this.first, required this.child});
  final bool first;
  final Widget child;
  @override
  Widget build(BuildContext context) => first || Flat.of(context) ? child : Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [Padding(padding: const EdgeInsets.only(left: 16), child: Divider(height: 1, thickness: .7, color: PanelColors.of(context).hairline)), child]);
}

/// The user's groups. A long press lifts a row, or a whole group by its heading.
class GroupsSliver extends StatelessWidget {
  const GroupsSliver({super.key, required this.app, required this.groups, required this.sessions, required this.live, required this.movable, required this.onOpen, this.chosen});
  final AppState app;

  /// The session whose page is next to the list.
  final String? chosen;
  final List<Json> groups;
  final Map<String, Json> sessions;
  final bool live;

  /// Not while a search leaves rows out.
  final bool movable;
  final ValueChanged<Json> onOpen;

  static Widget _lifted(Widget child, int index, Animation<double> animation) => _lift(child, animation, Clip.none);
  static Widget _liftedRow(Widget child, int index, Animation<double> animation) => _lift(child, animation, Clip.antiAlias);
  static Widget _lift(Widget child, Animation<double> animation, Clip clip) => AnimatedBuilder(
    animation: animation,
    child: child,
    builder: (context, child) {
      final t = easeOut.transform(animation.value);
      return Transform.scale(scale: 1 + .02 * t, child: Material(color: Colors.transparent, elevation: 10 * t, shadowColor: Colors.black54, clipBehavior: clip, borderRadius: BorderRadius.circular(16), child: child));
    },
  );

  Future<void> _tell(BuildContext context, Future<void> Function() change) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      await change();
    } on LinkException catch (e) {
      notify(messenger, e.message);
    }
  }

  static List<Json> _moved(List<Json> list, int from, int to) {
    final next = [...list], one = next.removeAt(from);
    return next..insert(to > from ? to - 1 : to, one);
  }

  @override
  Widget build(BuildContext context) => SliverReorderableList(
    itemCount: groups.length,
    proxyDecorator: _lifted,
    onReorderStart: (_) => HapticFeedback.mediumImpact(),
    onReorder: (from, to) => _tell(context, () => app.orderGroups(_moved(groups, from, to))),
    itemBuilder: (context, index) {
      final group = groups[index], members = ((group['members'] as List?) ?? const []).cast<Json>(), key = 'group:${group['id']}', folded = app.folded.contains(key);
      final rows = [for (final member in members) sessions[member['address']] ?? {...member, 'id': member['address'], 'state': 'offline', 'missing': true}];
      final section = SessionSection(
        title: group['name'] as String,
        count: members.length,
        folded: folded,
        onFold: () => app.fold(key, !folded),
        trailing: GlyphButton(PanelIcon.edit, label: onMac ? '编辑分组' : '编辑分组 ${group['name']}', size: onMac ? 13 : 18, extent: onMac ? 24 : 40, onTap: () => openPage<void>(context, GroupPage(app: app, group: group), above: true)),
        rows: const [],
        empty: '还没有会话，点右边的笔添加。',
        body: members.isEmpty
            ? null
            : ReorderableList(
                shrinkWrap: true,
                primary: false,
                padding: EdgeInsets.zero,
                physics: const NeverScrollableScrollPhysics(),
                itemCount: rows.length,
                proxyDecorator: _liftedRow,
                onReorderStart: (_) => HapticFeedback.mediumImpact(),
                onReorder: (from, to) => _tell(context, () => app.orderMembers(group, _moved(members, from, to))),
                itemBuilder: (context, i) => _Handle(
                  key: ValueKey(members[i]['address']),
                  index: i,
                  enabled: movable && members.length > 1,
                  child: ColoredBox(color: cardColor(context), child: Ruled(first: i == 0, child: SessionRow(session: rows[i], live: live, chosen: chosen != null && rows[i]['id'] == chosen, onTap: () => onOpen(rows[i])))),
                ),
              ),
      );
      return _Handle(key: ValueKey(group['id']), index: index, enabled: movable && groups.length > 1, child: Appear(child: section));
    },
  );
}

/// Lifts what it holds: a finger has to rest on it first, a pointer just drags.
class _Handle extends StatelessWidget {
  const _Handle({super.key, required this.index, required this.enabled, required this.child});
  final int index;
  final bool enabled;
  final Widget child;
  @override
  Widget build(BuildContext context) => onMac ? ReorderableDragStartListener(index: index, enabled: enabled, child: child) : ReorderableDelayedDragStartListener(index: index, enabled: enabled, child: child);
}

/// Names a group and picks its sessions.
class GroupPage extends StatefulWidget {
  const GroupPage({super.key, required this.app, this.group});
  final AppState app;
  final Json? group;
  @override
  State<GroupPage> createState() => _GroupPageState();
}

class _GroupPageState extends State<GroupPage> {
  late final TextEditingController _name = TextEditingController(text: widget.group?['name'] as String? ?? '')..addListener(() => setState(() {}));
  late final List<Json> _before = ((widget.group?['members'] as List?) ?? const []).cast<Json>();
  late final List<String> _picked = [for (final member in _before) member['address'] as String];
  // Members first, then the rest. Picking does not move a row away under the finger.
  late final List<Json> _all = [
    for (final member in _before) widget.app.sessions?.where((s) => addressOf(s) == member['address']).firstOrNull ?? {...member, 'state': 'offline', 'missing': true},
    ...?widget.app.sessions?.where((s) => !_picked.contains(addressOf(s))),
  ];
  String _filter = '';
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() change) async {
    final navigator = Navigator.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await change();
      navigator.pop();
    } on LinkException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _delete() async {
    if (await confirm(context, title: '删除这个分组？', detail: '只删除分组。里面的会话、设置和通信记录都保留。', action: '删除', danger: true)) await _run(() => widget.app.removeGroup(widget.group!));
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), q = _filter.trim().toLowerCase(), shown = _all.where((s) => q.isEmpty || '${s['name']} ${s['folder']} ${clientName(s['client'])}'.toLowerCase().contains(q)).toList(), name = _name.text.trim();
    InputDecoration field(String hint, [IconData? icon]) => InputDecoration(hintText: hint, isDense: true, filled: true, fillColor: c.fillControl, prefixIcon: icon == null ? null : Icon(icon, size: 20, color: c.quiet), prefixIconConstraints: const BoxConstraints(minWidth: 40), contentPadding: EdgeInsets.symmetric(horizontal: icon == null ? 14 : 0, vertical: onMac ? 9 : 13), counterText: '', enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(onMac ? 8 : 12), borderSide: BorderSide.none));
    return Scaffold(
      appBar: PageBar(
        title: Text(widget.group == null ? '新建分组' : '编辑分组'),
        actions: [
          TextButton(onPressed: _busy || name.isEmpty ? null : () => _run(() => widget.app.saveGroup(group: widget.group, name: name, members: _picked)), child: Text('保存', style: c.body.copyWith(fontSize: pt(16), fontWeight: FontWeight.w600, color: _busy || name.isEmpty ? c.quiet : c.plexus))),
          const SizedBox(width: 8),
        ],
      ),
      body: SafeArea(
        top: false,
        child: LayoutBuilder(builder: (context, box) => CustomScrollView(keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag, slivers: [
          for (final sliver in _slivers(c, shown, field)) SliverPadding(padding: EdgeInsets.symmetric(horizontal: sideOf(box.maxWidth)), sliver: sliver),
        ])),
      ),
    );
  }

  List<Widget> _slivers(PanelColors c, List<Json> shown, InputDecoration Function(String hint, [IconData? icon]) field) => [
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(gutter, 8, gutter, 0),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                TextField(key: const Key('group-name'), controller: _name, autofocus: widget.group == null, maxLength: 80, textInputAction: TextInputAction.done, style: c.body.copyWith(fontSize: pt(16), height: 1.25), decoration: field('分组名称')),
                Presence(child: _error == null ? null : Padding(padding: const EdgeInsets.fromLTRB(14, 8, 14, 0), child: Text(_error!, style: c.secondary.copyWith(color: c.errorText)))),
                Padding(padding: const EdgeInsets.fromLTRB(14, 22, 14, 8), child: Text(_picked.isEmpty ? '选择会话' : '已选 ${_picked.length} 个会话', style: c.secondary.copyWith(fontWeight: FontWeight.w600))),
                if (_all.length > 8) Padding(padding: const EdgeInsets.only(bottom: 8), child: TextField(onChanged: (v) => setState(() => _filter = v), autocorrect: false, style: c.body.copyWith(fontSize: pt(16), height: 1.25), decoration: field('搜索会话', Icons.search_rounded))),
              ]),
            ),
          ),
          SliverList.builder(
            itemCount: shown.length,
            itemBuilder: (context, i) {
              final session = shown[i], address = addressOf(session), picked = _picked.contains(address);
              return Semantics(
                checked: picked,
                child: Pressable(
                  scale: 1,
                  radius: 0,
                  onTap: () {
                    HapticFeedback.selectionClick();
                    setState(() => picked ? _picked.remove(address) : _picked.add(address));
                  },
                  child: Padding(
                    padding: EdgeInsets.symmetric(horizontal: 30, vertical: onMac ? 7 : 11),
                    child: Row(children: [
                      AnimatedContainer(
                        duration: const Duration(milliseconds: 140),
                        width: onMac ? 18 : 22,
                        height: onMac ? 18 : 22,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(shape: BoxShape.circle, color: picked ? c.plexus : c.plexus.withValues(alpha: 0), border: Border.all(color: picked ? c.plexus : c.controlBorder, width: 1.5)),
                        child: AnimatedOpacity(opacity: picked ? 1 : 0, duration: const Duration(milliseconds: 140), child: PanelGlyph(PanelIcon.check, size: 13, color: c.onPlexus, stroke: 2)),
                      ),
                      const SizedBox(width: 14),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(session['name'] as String, maxLines: 1, overflow: TextOverflow.ellipsis, style: c.body.copyWith(fontSize: pt(16), height: 1.35, color: c.strong)),
                          Text([clientName(session['client']), session['folder'] as String? ?? ''].where((t) => t.isNotEmpty).join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis, style: c.secondary),
                        ]),
                      ),
                    ]),
                  ),
                ),
              );
            },
          ),
          if (widget.group != null) SliverToBoxAdapter(child: Padding(padding: const EdgeInsets.fromLTRB(0, 20, 0, 32), child: Group(children: [GroupRow(title: '删除分组', color: c.errorText, onTap: _busy ? null : _delete)]))),
  ];
}
