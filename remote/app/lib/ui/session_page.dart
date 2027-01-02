import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';

import '../app_state.dart';
import '../link/computer_link.dart';
import '../session_model.dart';
import 'composer.dart';
import 'desk.dart';
import 'icons.dart';
import 'maintenance.dart';
import 'motion.dart';
import 'permission_card.dart';
import 'plexus_sheet.dart';
import 'theme.dart';
import 'transcript.dart';
import 'wake_card.dart';
import 'widgets.dart';
import 'working_line.dart';

class SessionPage extends StatefulWidget {
  const SessionPage({super.key, required this.link, required this.session, this.app});
  final ComputerLink link;
  final Json session;
  final AppState? app;
  @override
  State<SessionPage> createState() => _SessionPageState();
}

class _SessionPageState extends State<SessionPage> with SingleTickerProviderStateMixin {
  late final SessionModel _model = SessionModel(widget.link, widget.session['id'] as String);
  final ScrollController _scroll = ScrollController();
  final TextEditingController _text = TextEditingController();
  final Key _center = UniqueKey();
  final Map<String, DateTime?> _times = {};
  // The end of the conversation stays in view until the user scrolls away.
  bool _following = true, _asked = false;
  // How far short of the end the view still is, on its way there.
  final Spring _lag = Spring(duration: .42);
  late final Ticker _glide;
  Duration _last = Duration.zero;

  @override
  void initState() {
    super.initState();
    _glide = createTicker(_step);
    _model.addListener(_changed);
    widget.app?.nowViewing(_model.id);
  }

  @override
  void dispose() {
    if (widget.app?.viewing == _model.id) widget.app?.nowViewing(null);
    _model.removeListener(_changed);
    _model.dispose();
    _glide.dispose();
    _scroll.dispose();
    _text.dispose();
    super.dispose();
  }

  void _changed() {
    if (!mounted) return;
    // The keyboard goes as the question comes, not after it.
    final asks = _model.canAct && _model.list('permissions').isNotEmpty;
    if (asks && !_asked) FocusManager.instance.primaryFocus?.unfocus();
    _asked = asks;
    setState(() {});
    if (_following) _toEnd();
  }

  // While the end is followed, the list keeps it in view by itself as it
  // grows; this is for getting there.
  void _toEnd({bool glide = false}) => WidgetsBinding.instance.addPostFrameCallback((_) {
    if (!mounted || !_scroll.hasClients || _glide.isActive) return;
    final position = _scroll.position, left = position.maxScrollExtent - position.pixels;
    if (left.abs() <= .5) return;
    if (!glide || MediaQuery.disableAnimationsOf(context)) return _scroll.jumpTo(position.maxScrollExtent);
    _lag
      ..offset = math.min(left, position.viewportDimension)
      ..speed = 0;
    _last = Duration.zero;
    unawaited(_glide.start().orCancel.then((_) {}, onError: (_) {}));
  });

  void _follow() {
    if (_following) return;
    setState(() => _following = true);
    _toEnd(glide: true);
  }

  void _step(Duration elapsed) {
    _lag.step((elapsed - _last).inMicroseconds / 1e6);
    _last = elapsed;
    if (_scroll.hasClients) _scroll.jumpTo(math.max(_scroll.position.minScrollExtent, _scroll.position.maxScrollExtent - _lag.offset));
    if (_lag.still) _glide.stop();
  }

  void _grabbed() {
    _glide.stop();
    _lag.stop();
  }

  /// Something was opened or closed by hand: it stays under the finger.
  bool _hold(HoldPlace _) {
    if (!_following) return true;
    _grabbed();
    setState(() => _following = false);
    Timer(const Duration(milliseconds: 500), () {
      if (mounted && _scroll.hasClients && !_following && _scroll.position.extentAfter < 48) setState(() => _following = true);
    });
    return true;
  }

  bool _scrolled(ScrollNotification n) {
    if (n.metrics.axis != Axis.vertical || n.depth != 0) return false;
    if (n is ScrollStartNotification && n.dragDetails != null) _grabbed();
    if (!_glide.isActive && (n is ScrollUpdateNotification || n is ScrollEndNotification)) {
      final near = n.metrics.extentAfter < 48;
      if (near != _following) setState(() => _following = near);
      if (n.metrics.extentBefore < 900 && _model.hasOlder) unawaited(_model.loadOlder());
    }
    return false;
  }

  String? _day(List<String> keys, int index) {
    DateTime? at(String key) => _times.putIfAbsent(key, () => DateTime.tryParse(_model.item(key)['at'] as String? ?? '')?.toLocal());
    final time = at(keys[index]);
    if (time == null) return null;
    for (var i = index - 1; i >= 0; i--) {
      final before = at(keys[i]);
      if (before == null) continue;
      if (before.year == time.year && before.month == time.month && before.day == time.day) return null;
      return dayLabel(time);
    }
    return null;
  }

  Widget _item(List<String> keys, int index) {
    final item = _model.item(keys[index]), step = TranscriptItem.isStep(item);
    bool neighbour(int i) => step && i >= 0 && i < keys.length && TranscriptItem.isStep(_model.item(keys[i]));
    final day = _day(keys, index);
    return Unfold(
      key: ValueKey(keys[index]),
      enter: _model.isFresh(keys[index]),
      gone: _model.isLeaving(keys[index]),
      child: TranscriptItem(item: item, model: _model, railAbove: neighbour(index - 1) && day == null, railBelow: neighbour(index + 1), dayLabel: day),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), permissions = _model.list('permissions'), limit = (_model.status['limit'] as Map?)?.cast<String, dynamic>();
    return Scaffold(
      appBar: PageBar(
        spacing: 0,
        title: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(widget.session['name'] as String, maxLines: 1, overflow: TextOverflow.ellipsis),
          SoftText(_subtitle(), style: Theme.of(context).textTheme.bodySmall!.merge(c.meta).copyWith(height: 1.3)),
        ]),
        actions: [
          if (onMac) Builder(builder: (at) => Pressable(label: 'Plexus', radius: 7, scale: .92, onTap: () => _plexus(at), child: SizedBox(width: 30, height: 28, child: Icon(Icons.more_horiz_rounded, size: 18, color: c.quiet)))) else ...[IconButton(tooltip: 'Plexus', icon: Icon(Icons.more_horiz_rounded, color: c.quiet), onPressed: _plexus), const SizedBox(width: 4)],
        ],
      ),
      body: SafeArea(
        top: false,
        child: LayoutBuilder(builder: (context, box) => Column(children: [
          Expanded(child: _model.loading || _model.error != null && _model.isEmpty ? _placeholder(c) : Appear(child: _transcript(c, sideOf(box.maxWidth, _wide)))),
          Presence(child: limit == null ? null : Padding(padding: EdgeInsets.symmetric(horizontal: sideOf(box.maxWidth, _wide)), child: _LimitBanner(limit))),
          Presence(child: _waits ? MaintenanceBanner(text: widget.app?.restartOf(_model.id) != null ? '重启后等你确认是否接续' : '整理上下文需要你处理', onTap: _plexus) : null),
          ConstrainedBox(
            constraints: BoxConstraints(maxHeight: box.maxHeight, maxWidth: onMac ? _wide : double.infinity),
            child: Unfold(child: AnimatedSwitcher(
              duration: const Duration(milliseconds: 200),
              switchInCurve: easeOut,
              layoutBuilder: (current, previous) => Stack(alignment: Alignment.topCenter, children: [...previous, ?current]),
              transitionBuilder: (child, animation) => FadeTransition(opacity: animation, child: SlideTransition(position: Tween(begin: const Offset(0, .08), end: Offset.zero).animate(animation), child: child)),
              child: permissions.isNotEmpty && _model.canAct
                  ? PermissionCard(key: ValueKey(permissions.first['id']), card: permissions.first, model: _model, waiting: permissions.length - 1, room: box.maxHeight)
                  : _model.status['mode'] == 'offline'
                  ? WakeCard(key: const ValueKey('wake'), model: _model)
                  : Composer(key: const ValueKey('composer'), model: _model, text: _text, onContext: _plexus, onSend: _follow, commands: widget.app?.commands),
            )),
          ),
        ])),
      ),
    );
  }

  /// Something of Plexus itself waits for the user, not a question of Claude.
  bool get _waits => (_model.status['cycle'] as Map?)?['waits'] == true || widget.app?.restartOf(_model.id) != null;

  String _subtitle() {
    final folder = widget.session['folder'] as String? ?? '';
    final state = switch (widget.link.state) {
      LinkState.computerOffline => '电脑不在线',
      LinkState.connecting => '正在连接…',
      LinkState.signedOut || LinkState.rejected || LinkState.closed => '已断开',
      LinkState.online => switch (_model.status['mode']) {
        _ when _waits => '等你处理',
        'live' => _model.list('permissions').isNotEmpty ? '等你确认' : (_model.status['cycle'] as Map?)?['title'] as String? ?? (_model.busy ? '工作中' : (_model.status['backgroundTasks'] as int? ?? 0) > 0 ? '后台任务运行中' : '空闲'),
        'outdated' => '只能查看，重开面板后可操作',
        'not-allowed' => '只能查看，目录未允许连接',
        'offline' => '未在电脑上打开',
        _ => '正在读取…',
      },
    };
    return folder.isEmpty ? state : '$folder · $state';
  }

  Widget _placeholder(PanelColors c) => Center(
    child: _model.error == null
        ? WorkingDots(color: c.quiet, size: 22)
        : Padding(padding: const EdgeInsets.all(32), child: Column(mainAxisSize: MainAxisSize.min, children: [Text(_model.error!, textAlign: TextAlign.center, style: c.body.copyWith(color: c.quiet)), const SizedBox(height: 16), OutlinedButton(onPressed: _model.reload, child: const Text('重试'))])),
  );

  /// As wide as a conversation gets in a large window.
  static const double _wide = 840;

  Widget _transcript(PanelColors c, double side) {
    Widget within(Widget sliver, {Key? key}) => SliverPadding(key: key, padding: EdgeInsets.symmetric(horizontal: side), sliver: sliver);
    final keys = [..._model.earlier, ..._model.latest, for (final prompt in _model.sending) if (prompt['queued'] != true) prompt['k'] as String], split = _model.earlier.length;
    final places = {for (final (index, key) in keys.indexed) key: index};
    return Stack(children: [
      NotificationListener<HoldPlace>(
        onNotification: _hold,
        child: NotificationListener<ScrollNotification>(
        onNotification: _scrolled,
        child: CustomScrollView(
          controller: _scroll,
          physics: FollowPhysics(lag: () => _following ? _lag.offset : null),
          center: _center,
          // Older pages grow upwards from here and new items downwards, so
          // neither moves what is being read.
          anchor: 1,
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          slivers: [
            if (_model.hasOlder) SliverToBoxAdapter(child: Padding(padding: const EdgeInsets.all(20), child: Center(child: WorkingDots(color: c.quiet)))),
            within(SliverList.builder(itemCount: split, itemBuilder: (_, i) => _item(keys, split - 1 - i), findChildIndexCallback: (key) => switch (places[(key as ValueKey).value]) { final int at when at < split => split - 1 - at, _ => null })),
            within(key: _center, SliverList.builder(itemCount: keys.length - split, itemBuilder: (_, i) => _item(keys, split + i), findChildIndexCallback: (key) => switch (places[(key as ValueKey).value]) { final int at when at >= split => at - split, _ => null })),
            within(SliverToBoxAdapter(
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Presence(child: _model.busy && _model.list('permissions').isEmpty ? WorkingLine(model: _model) : null),
                QueuedMessages(model: _model, onEdit: (text) => _text.text = [text, _text.text].where((t) => t.isNotEmpty).join('\n')),
                const SizedBox(height: 20),
              ]),
            )),
          ],
        ),
        ),
      ),
      // Text fades out above the message box instead of being cut off.
      Positioned(left: 0, right: 0, bottom: 0, height: 20, child: IgnorePointer(child: DecoratedBox(decoration: BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [c.ground.withValues(alpha: 0), c.ground]))))),
      Positioned(
        right: 16 + side,
        bottom: 14,
        child: IgnorePointer(
          ignoring: _following,
          child: AnimatedScale(
            scale: _following ? .9 : 1,
            duration: const Duration(milliseconds: 160),
            curve: easeOut,
            child: AnimatedOpacity(
              opacity: _following ? 0 : 1,
              duration: const Duration(milliseconds: 160),
              child: Pressable(
                label: '回到底部',
                radius: 20,
                scale: .92,
                onTap: _follow,
                child: Container(width: 40, height: 40, alignment: Alignment.center, decoration: BoxDecoration(color: c.raised, shape: BoxShape.circle, border: Border.all(color: c.hairlineStrong), boxShadow: const [BoxShadow(color: Color(0x26000000), blurRadius: 12, offset: Offset(0, 3))]), child: PanelGlyph(PanelIcon.caretDown, size: 18, color: c.ink)),
              ),
            ),
          ),
        ),
      ),
    ]);
  }

  void _plexus([BuildContext? at]) => showPanelSheet<void>(context, from: at, width: 380, (_) => PlexusSheet(model: _model, app: widget.app, name: widget.session['name'] as String));
}

String dayLabel(DateTime day) {
  const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return '${weekdays[day.weekday - 1]}, ${months[day.month - 1]} ${day.day}${day.year == DateTime.now().year ? '' : ', ${day.year}'}';
}

class _LimitBanner extends StatelessWidget {
  const _LimitBanner(this.limit);
  final Json limit;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), at = limit['resetsAt'] as num?, tone = limit['level'] == 'error' ? c.error : c.warning;
    String resets() {
      final time = DateTime.fromMillisecondsSinceEpoch(at!.toInt()), clock = '${time.hour % 12 == 0 ? 12 : time.hour % 12}:${time.minute.toString().padLeft(2, '0')} ${time.hour < 12 ? 'AM' : 'PM'}', away = time.difference(DateTime.now());
      return away.inMinutes < 1 ? 'soon' : away.inHours < 24 ? 'at $clock' : '${dayLabel(time)} at $clock';
    }

    return Container(
      margin: const EdgeInsets.fromLTRB(12, 0, 12, 8),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
      decoration: BoxDecoration(color: tone.withValues(alpha: .12), borderRadius: BorderRadius.circular(12)),
      child: Row(children: [PanelGlyph(PanelIcon.warning, size: 15, color: tone), const SizedBox(width: 9), Expanded(child: Text(at == null ? limit['text'] as String : '${limit['text']} · resets ${resets()}', style: c.secondary.copyWith(color: c.ink)))]),
    );
  }
}
