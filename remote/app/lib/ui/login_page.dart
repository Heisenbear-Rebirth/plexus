import 'package:flutter/material.dart';

import '../app_state.dart';
import '../link/pairing.dart';
import '../link/relay_client.dart';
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
    final code = await Navigator.of(context).push(MaterialPageRoute<PairingCode>(builder: (_) => const ScanPage()));
    if (code == null || !mounted) return;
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
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, box) => SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 24),
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: box.maxHeight),
              child: Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 420),
                  child: AutofillGroup(
                    child: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                      const SizedBox(height: 40),
                      const Align(alignment: Alignment.centerLeft, child: PlexusMark(size: 56)),
                      const SizedBox(height: 24),
                      Text('登录 Plexus', style: c.body.copyWith(fontSize: 32, height: 1.2, fontWeight: FontWeight.w700, letterSpacing: -.6, color: c.strong)),
                      const SizedBox(height: 8),
                      Text(scanned ? '已识别电脑，输入密码即可完成配对。' : '在手机上查看和操作电脑里的 Claude 会话。', style: c.body.copyWith(fontSize: 16, color: c.quiet)),
                      const SizedBox(height: 32),
                      if (!scanned) ...[
                        OutlinedButton.icon(style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(52), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14))), onPressed: _busy ? null : _scan, icon: const Icon(Icons.qr_code_scanner_rounded, size: 20), label: const Text('扫描电脑上的二维码')),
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
    autocorrect: false,
    enableSuggestions: false,
    keyboardType: keyboard,
    autofillHints: hints,
    textInputAction: secret ? TextInputAction.done : TextInputAction.next,
    onSubmitted: secret ? (_) => _submit() : null,
    decoration: InputDecoration(
      labelText: label,
      hintText: hint,
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 17),
      suffixIcon: secret ? IconButton(tooltip: _visible ? '隐藏密码' : '显示密码', icon: Icon(_visible ? Icons.visibility_off_outlined : Icons.visibility_outlined, size: 20), onPressed: () => setState(() => _visible = !_visible)) : null,
    ),
  );
}

/// Two linked nodes: the phone and the computer.
class PlexusMark extends StatelessWidget {
  const PlexusMark({super.key, this.size = 48});
  final double size;
  @override
  Widget build(BuildContext context) => Container(
    width: size,
    height: size,
    decoration: BoxDecoration(borderRadius: BorderRadius.circular(size * .26), gradient: const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFFE08A6B), Color(0xFFC05A38)])),
    child: CustomPaint(painter: _MarkPainter()),
  );
}

class _MarkPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final s = size.width, ink = Paint()..color = const Color(0xFFFAF9F5), line = Paint()..color = const Color(0xFFFAF9F5)..strokeWidth = s * .055..strokeCap = StrokeCap.round;
    final a = Offset(s * .32, s * .34), b = Offset(s * .69, s * .43), d = Offset(s * .42, s * .7);
    canvas..drawLine(a, b, line)..drawLine(b, d, line)..drawLine(a, d, line)..drawCircle(a, s * .095, ink)..drawCircle(b, s * .115, ink)..drawCircle(d, s * .085, ink);
  }

  @override
  bool shouldRepaint(_MarkPainter old) => false;
}
