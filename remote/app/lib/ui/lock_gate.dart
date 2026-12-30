import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:local_auth/local_auth.dart';

import '../app_state.dart';
import 'login_page.dart';
import 'theme.dart';
import 'widgets.dart';

/// Asks for the fingerprint, face or screen lock of the phone. A phone without
/// any of them has nothing to ask for, so it passes.
Future<bool> unlock(String reason) async {
  final auth = LocalAuthentication();
  try {
    if (!await auth.isDeviceSupported()) return true;
    return await auth.authenticate(localizedReason: reason);
  } on LocalAuthException catch (e) {
    return e.code == LocalAuthExceptionCode.noCredentialsSet;
  } on MissingPluginException {
    return true;
  }
}

/// Covers the app until it is unlocked: at the start, and after it was away
/// for more than a minute.
class LockGate extends StatefulWidget {
  const LockGate({super.key, required this.app, required this.child, this.authenticate = unlock});
  final AppState app;
  final Widget child;
  final Future<bool> Function(String reason) authenticate;
  @override
  State<LockGate> createState() => _LockGateState();
}

class _LockGateState extends State<LockGate> with WidgetsBindingObserver {
  static const Duration _grace = Duration(minutes: 1);
  late bool _locked = widget.app.lock && widget.app.signedIn;
  bool _asking = false;
  DateTime? _left;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    // A focused text field keeps its cursor blinking, also where nobody sees it.
    widget.app.onRest = () => FocusManager.instance.primaryFocus?.unfocus();
    if (_locked) WidgetsBinding.instance.addPostFrameCallback((_) => _askOnScreen());
    if (WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed) widget.app.foreground();
  }

  /// The app may have been started for its background work, with nobody there to ask.
  bool _pending = false;
  void _askOnScreen() {
    _pending = WidgetsBinding.instance.lifecycleState != AppLifecycleState.resumed;
    if (!_pending) _ask();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused) {
      _left ??= DateTime.now();
      widget.app.background();
    } else if (state == AppLifecycleState.resumed) {
      final away = _left == null ? Duration.zero : DateTime.now().difference(_left!);
      _left = null;
      widget.app.foreground();
      if (!_locked && !_asking && widget.app.lock && widget.app.signedIn && away > _grace) {
        setState(() => _locked = true);
        _ask();
      } else if (_locked && _pending) {
        _pending = false;
        _ask();
      }
    }
  }

  Future<void> _ask() async {
    if (_asking) return;
    _asking = true;
    final ok = await widget.authenticate('打开 Plexus');
    _asking = false;
    if (ok && mounted) setState(() => _locked = false);
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    return Stack(children: [
      // Kept alive but not reachable, so an unfinished message survives.
      ExcludeSemantics(excluding: _locked, child: TickerMode(enabled: !_locked, child: Offstage(offstage: _locked, child: widget.child))),
      if (_locked)
        Positioned.fill(
          child: Scaffold(
            backgroundColor: c.ground,
            body: SafeArea(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  const Spacer(),
                  const Center(child: PlexusMark(size: 72)),
                  const SizedBox(height: 20),
                  Text('Plexus 已锁定', textAlign: TextAlign.center, style: c.body.copyWith(fontSize: 22, fontWeight: FontWeight.w600, letterSpacing: -.2, color: c.strong)),
                  const Spacer(),
                  PrimaryButton('解锁', onTap: _ask),
                ]),
              ),
            ),
          ),
        ),
    ]);
  }
}
