import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../app_state.dart';
import '../link/pairing.dart';
import '../link/relay_client.dart';
import 'desk.dart';
import 'scan_page.dart';
import 'theme.dart';
import 'widgets.dart';

/// Signing in. Scanning the computer's code first fills in the server and the
/// name, and pairs right after the password.
class LoginPage extends StatefulWidget {
  const LoginPage({super.key, required this.app});
  final AppState app;
  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  late final TextEditingController _server = TextEditingController(text: _hostOf(widget.app.relay)), _name = TextEditingController(text: widget.app.username ?? '');
  final TextEditingController _password = TextEditingController();
  final FocusNode _passwordFocus = FocusNode();
  bool _busy = false, _visible = false;
  String? _error;

  static String _hostOf(Uri? relay) => relay == null ? '' : relay.scheme == 'https' ? relay.authority : relay.toString();

  @override
  void dispose() {
    for (final field in [_server, _name, _password]) {
      field.dispose();
    }
    _passwordFocus.dispose();
    super.dispose();
  }

  Future<void> _scan() async {
    final code = await askForCode(context);
    if (code != null && mounted) _use(code);
  }

  void _use(PairingCode code) {
    setState(() {
      widget.app.pendingCode = code;
      _server.text = _hostOf(code.relay);
      _name.text = code.username;
      _error = null;
    });
    _passwordFocus.requestFocus();
  }

  Future<void> _submit() async {
    final typed = _server.text.trim(), uri = Uri.tryParse(typed.contains('://') ? typed : 'https://$typed');
    if (typed.isEmpty || uri == null || uri.host.isEmpty) return setState(() => _error = '请填写服务器域名，例如 plexus.example.com。');
    if (_name.text.trim().isEmpty || _password.text.isEmpty) return setState(() => _error = '请填写用户名和密码。');
    FocusScope.of(context).unfocus();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.app.login(Uri(scheme: uri.scheme, host: uri.host, port: uri.hasPort ? uri.port : null), _name.text.trim().toLowerCase(), _password.text);
    } on RelayException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), scanned = widget.app.pendingCode != null;
    return Scaffold(
      appBar: onMac ? const PageBar(title: SizedBox()) : null,
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, box) => SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 24),
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: box.maxHeight),
              child: Center(
                child: ConstrainedBox(
                  constraints: BoxConstraints(maxWidth: onMac ? 320 : 420),
                  child: AutofillGroup(
                    child: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                      if (!onMac) const SizedBox(height: 40),
                      const Align(alignment: Alignment.centerLeft, child: PlexusMark(size: 56)),
                      const SizedBox(height: 24),
                      Text('登录 Plexus', style: c.body.copyWith(fontSize: pt(32), height: 1.2, fontWeight: FontWeight.w700, letterSpacing: -.6, color: c.strong)),
                      const SizedBox(height: 8),
                      Text(scanned ? '已识别电脑，输入密码即可完成配对。' : onMac ? '查看和操作电脑里的 Claude 会话。' : '在手机上查看和操作电脑里的 Claude 会话。', style: c.body.copyWith(fontSize: pt(16), color: c.quiet)),
                      const SizedBox(height: 32),
                      if (!scanned) ...[
                        OutlinedButton.icon(style: OutlinedButton.styleFrom(minimumSize: Size.fromHeight(hit(52)), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(onMac ? 8 : 14))), onPressed: _busy ? null : _scan, icon: Icon(onMac ? Icons.key_rounded : Icons.qr_code_scanner_rounded, size: onMac ? 15 : 20), label: Text(onMac ? '输入电脑上的配对码' : '扫描电脑上的二维码')),
                        Padding(padding: const EdgeInsets.symmetric(vertical: 20), child: Row(children: [Expanded(child: Divider(color: c.hairline)), Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: Text('或手动填写', style: c.secondary)), Expanded(child: Divider(color: c.hairline))])),
                      ],
                      _field(_server, '服务器', hint: 'plexus.example.com', keyboard: TextInputType.url, key: 'server'),
                      const SizedBox(height: 12),
                      _field(_name, '用户名', hints: const [AutofillHints.username], key: 'name'),
                      const SizedBox(height: 12),
                      _field(_password, '密码', focus: _passwordFocus, hints: const [AutofillHints.password], secret: true, key: 'password'),
                      AnimatedSize(
                        duration: const Duration(milliseconds: 180),
                        curve: easeOut,
                        alignment: Alignment.topCenter,
                        child: _error == null ? const SizedBox(width: double.infinity) : Padding(padding: const EdgeInsets.only(top: 12), child: Text(_error!, style: c.body.copyWith(color: c.errorText))),
                      ),
                      const SizedBox(height: 24),
                      PrimaryButton(scanned ? '登录并配对' : '登录', busy: _busy, onTap: _submit),
                      const SizedBox(height: 32),
                    ]),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _field(TextEditingController controller, String label, {String? hint, FocusNode? focus, TextInputType? keyboard, List<String>? hints, bool secret = false, required String key}) => TextField(
    key: Key(key),
    controller: controller,
    focusNode: focus,
    enabled: !_busy,
    obscureText: secret && !_visible,
    // A pairing code pasted here says the same as one that was scanned.
    onChanged: key != 'server' ? null : (text) {
      final code = PairingCode.parse(text);
      if (code != null) return _use(code);
      // Another server was typed: the scanned code no longer applies.
      if (widget.app.pendingCode != null) setState(() => widget.app.pendingCode = null);
    },
    autocorrect: false,
    enableSuggestions: false,
    keyboardType: keyboard,
    autofillHints: hints,
    textInputAction: secret ? TextInputAction.done : TextInputAction.next,
    onSubmitted: secret || onMac ? (_) => _submit() : null,
    decoration: InputDecoration(
      labelText: label,
      hintText: hint,
      isDense: onMac,
      contentPadding: onMac ? const EdgeInsets.symmetric(horizontal: 12, vertical: 12) : const EdgeInsets.symmetric(horizontal: 16, vertical: 17),
      suffixIcon: secret ? IconButton(tooltip: _visible ? '隐藏密码' : '显示密码', icon: Icon(_visible ? Icons.visibility_off_outlined : Icons.visibility_outlined, size: onMac ? 16 : 20), onPressed: () => setState(() => _visible = !_visible)) : null,
    ),
  );
}

/// The Plexus logo: two linked arcs joined by a bridge (public/logo.svg).
class PlexusMark extends StatelessWidget {
  const PlexusMark({super.key, this.size = 48});
  final double size;
  @override
  Widget build(BuildContext context) => Container(
    width: size,
    height: size,
    decoration: BoxDecoration(borderRadius: BorderRadius.circular(size * .28), gradient: const LinearGradient(begin: Alignment(-.75, -1), end: Alignment(.7, 1), colors: [Color(0xFF328C7E), Color(0xFF195E55)]), boxShadow: [BoxShadow(color: const Color(0xFF195E55).withValues(alpha: .25), blurRadius: size * .22, offset: Offset(0, size * .08))]),
    child: CustomPaint(painter: _MarkPainter()),
  );
}

class _MarkPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    canvas..scale(size.width / 64)..translate(32, 32)..rotate(-35 * math.pi / 180)..translate(-32, -32);
    Paint line(int color) => Paint()..color = Color(color)..style = PaintingStyle.stroke..strokeWidth = 5..strokeCap = StrokeCap.round;
    canvas
      ..drawPath(Path()..moveTo(30, 22)..lineTo(25, 22)..arcToPoint(const Offset(25, 42), radius: const Radius.circular(10), clockwise: false)..lineTo(30, 42), line(0xFFFFFFFF))
      ..drawPath(Path()..moveTo(34, 22)..lineTo(39, 22)..arcToPoint(const Offset(39, 42), radius: const Radius.circular(10))..lineTo(34, 42), line(0xFFC4EEE2))
      ..drawLine(const Offset(25, 32), const Offset(39, 32), line(0xFFFFFFFF));
  }

  @override
  bool shouldRepaint(_MarkPainter old) => false;
}
