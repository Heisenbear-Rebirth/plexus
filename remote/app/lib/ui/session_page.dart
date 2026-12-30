import 'dart:async';

import 'package:flutter/material.dart';

import '../app_state.dart';
import '../link/computer_link.dart';
import '../session_model.dart';
import 'composer.dart';
import 'icons.dart';
import 'permission_card.dart';
import 'plexus_sheet.dart';
import 'theme.dart';
import 'transcript.dart';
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

class _SessionPageState extends State<SessionPage> {
  late final SessionModel _model = SessionModel(widget.link, widget.session['id'] as String);
  final ScrollController _scroll = ScrollController();
  final TextEditingController _text = TextEditingController();
  final Key _center = UniqueKey();
  final Map<String, DateTime?> _times = {};
  // The end of the conversation stays in view until the user scrolls away.
  bool _following = true;

  @override
  void initState() {
    super.initState();
    _model.addListener(_changed);
    widget.app?.nowViewing(_model.id);
  }

  @override
  void dispose() {
    if (widget.app?.viewing == _model.id) widget.app?.nowViewing(null);
    _model.removeListener(_changed);
    _model.dispose();
    _scroll.dispose();
    _text.dispose();
    super.dispose();
  }

  void _changed() {
    if (!mounted) return;
    setState(() {});
    if (_following) _toEnd();
  }

  void _toEnd({bool animate = false}) => WidgetsBinding.instance.addPostFrameCallback((_) {
    if (!mounted || !_scroll.hasClients) return;
    final end = _scroll.position.maxScrollExtent;
    if (animate && !MediaQuery.disableAnimationsOf(context)) {
      unawaited(_scroll.animateTo(end, duration: const Duration(milliseconds: 320), curve: easeOut));
    } else if ((_scroll.offset - end).abs() > .5) {
      _scroll.jumpTo(end);
    }
  });

  bool _scrolled(ScrollNotification n) {
    if (n.metrics.axis != Axis.vertical || n.depth != 0) return false;
    if (n is ScrollUpdateNotification || n is ScrollEndNotification) {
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
    return TranscriptItem(key: ValueKey(keys[index]), item: item, model: _model, railAbove: neighbour(index - 1) && day == null, railBelow: neighbour(index + 1), dayLabel: day);
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), permissions = _model.list('permissions'), limit = (_model.status['limit'] as Map?)?.cast<String, dynamic>();
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(widget.session['name'] as String, maxLines: 1, overflow: TextOverflow.ellipsis),
          Text(_subtitle(), style: Theme.of(context).textTheme.bodySmall!.merge(c.meta).copyWith(height: 1.3), maxLines: 1, overflow: TextOverflow.ellipsis),
        ]),
        actions: [IconButton(tooltip: 'Plexus', icon: Icon(Icons.more_horiz_rounded, color: c.quiet), onPressed: _plexus), const SizedBox(width: 4)],
      ),
      body: SafeArea(
        top: false,
        child: Column(children: [
          Expanded(child: _model.loading || _model.error != null && _model.isEmpty ? _placeholder(c) : _transcript(c)),
          if (limit != null) _LimitBanner(limit),
          AnimatedSize(
            duration: const Duration(milliseconds: 220),
            curve: easeOut,
            alignment: Alignment.bottomCenter,
            child: AnimatedSwitcher(
              duration: const Duration(milliseconds: 200),
              switchInCurve: easeOut,
              transitionBuilder: (child, animation) => FadeTransition(opacity: animation, child: SlideTransition(position: Tween(begin: const Offset(0, .08), end: Offset.zero).animate(animation), child: child)),
              child: permissions.isNotEmpty && _model.canAct
                  ? PermissionCard(key: ValueKey(permissions.first['id']), card: permissions.first, model: _model, waiting: permissions.length - 1)
                  : Composer(key: const ValueKey('composer'), model: _model, text: _text, onContext: _plexus),
            ),
          ),
        ]),
      ),
    );
  }

  String _subtitle() {
    final folder = widget.session['folder'] as String? ?? '';
    final state = switch (widget.link.state) {
      LinkState.computerOffline => '电脑不在线',
      LinkState.connecting => '正在连接…',
      LinkState.signedOut || LinkState.rejected || LinkState.closed => '已断开',
      LinkState.online => switch (_model.status['mode']) {
        'live' => _model.list('permissions').isNotEmpty ? '等你确认' : _model.busy ? '工作中' : (_model.status['backgroundTasks'] as int? ?? 0) > 0 ? '后台任务运行中' : '空闲',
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

  Widget _transcript(PanelColors c) {
    final keys = [..._model.earlier, ..._model.latest], split = _model.earlier.length;
    return Stack(children: [
      NotificationListener<ScrollNotification>(
        onNotification: _scrolled,
        child: CustomScrollView(
          controller: _scroll,
          center: _center,
          // Older pages grow upwards from here and new items downwards, so
          // neither moves what is being read.
          anchor: 1,
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          slivers: [
            if (_model.hasOlder) SliverToBoxAdapter(child: Padding(padding: const EdgeInsets.all(20), child: Center(child: WorkingDots(color: c.quiet)))),
            SliverList.builder(itemCount: split, itemBuilder: (_, i) => _item(keys, split - 1 - i)),
            SliverList.builder(key: _center, itemCount: keys.length - split, itemBuilder: (_, i) => _item(keys, split + i)),
            SliverToBoxAdapter(
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                if (_model.busy && _model.list('permissions').isEmpty) WorkingLine(model: _model),
                QueuedMessages(model: _model, onEdit: (text) => _text.text = [text, _text.text].where((t) => t.isNotEmpty).join('\n')),
                const SizedBox(height: 20),
              ]),
            ),
          ],
        ),
      ),
      // Text fades out above the message box instead of being cut off.
      Positioned(left: 0, right: 0, bottom: 0, height: 20, child: IgnorePointer(child: DecoratedBox(decoration: BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [c.ground.withValues(alpha: 0), c.ground]))))),
      Positioned(
        right: 16,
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
                onTap: () {
                  setState(() => _following = true);
                  _toEnd(animate: true);
                },
                child: Container(width: 40, height: 40, alignment: Alignment.center, decoration: BoxDecoration(color: c.raised, shape: BoxShape.circle, border: Border.all(color: c.hairlineStrong), boxShadow: const [BoxShadow(color: Color(0x26000000), blurRadius: 12, offset: Offset(0, 3))]), child: PanelGlyph(PanelIcon.caretDown, size: 18, color: c.ink)),
              ),
            ),
          ),
        ),
      ),
    ]);
  }

  void _plexus() => showPanelSheet<void>(context, (_) => PlexusSheet(model: _model));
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
