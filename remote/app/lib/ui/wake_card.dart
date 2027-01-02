import 'dart:async';

import 'package:flutter/material.dart';

import '../link/computer_link.dart';
import '../session_model.dart';
import 'theme.dart';
import 'widgets.dart';

/// In place of the message box while the session is closed on the computer:
/// opens it there, in VS Code. Once it is connected, the box comes back.
class WakeCard extends StatefulWidget {
  const WakeCard({super.key, required this.model});
  final SessionModel model;

  /// How long an opened session may take to connect.
  static const Duration patience = Duration(seconds: 45);
  @override
  State<WakeCard> createState() => _WakeCardState();
}

class _WakeCardState extends State<WakeCard> {
  bool _busy = false, _opened = false;
  String? _error;
  Timer? _limit;

  @override
  void dispose() {
    _limit?.cancel();
    super.dispose();
  }

  Future<void> _wake() async {
    setState(() {
      _busy = true;
      _opened = false;
      _error = null;
    });
    try {
      await widget.model.link.ask('wake', {'session': widget.model.id});
      if (!mounted) return;
      setState(() => _opened = true);
      _limit = Timer(WakeCard.patience, () => _failed('已经在 VS Code 里打开，但没有接入 Plexus。请在电脑上看一下。'));
    } on LinkException catch (e) {
      _failed(e.message);
    }
  }

  void _failed(String why) {
    if (!mounted) return;
    setState(() {
      _busy = false;
      _error = why;
    });
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), online = widget.model.link.state == LinkState.online;
    return Padding(
      padding: const EdgeInsets.fromLTRB(gutter, 12, gutter, 16),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(
          _error ?? (_opened ? '已经打开，正在接入…' : _busy ? '正在电脑的 VS Code 里打开…' : '这个会话没有在电脑上打开。打开后，就能从这里发消息。'),
          textAlign: TextAlign.center,
          style: c.secondary.copyWith(color: _error == null ? null : c.errorText),
        ),
        const SizedBox(height: 12),
        Center(child: ConstrainedBox(constraints: BoxConstraints(maxWidth: onMac ? 260 : double.infinity), child: PrimaryButton(_error == null ? '在电脑上打开' : '再试一次', busy: _busy, onTap: online ? _wake : null))),
      ]),
    );
  }
}
