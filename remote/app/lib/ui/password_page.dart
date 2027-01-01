import 'package:flutter/material.dart';

import '../app_state.dart';
import '../link/relay_client.dart';
import 'desk.dart';
import 'theme.dart';
import 'widgets.dart';

/// Changing the password of the server account.
class PasswordPage extends StatefulWidget {
  const PasswordPage({super.key, required this.app});
  final AppState app;
  @override
  State<PasswordPage> createState() => _PasswordPageState();
}

class _PasswordPageState extends State<PasswordPage> {
  final TextEditingController _current = TextEditingController(), _next = TextEditingController(), _again = TextEditingController();
  final FocusNode _currentFocus = FocusNode(), _nextFocus = FocusNode(), _againFocus = FocusNode();
  bool _busy = false, _signOutOthers = false;
  final Set<String> _visible = {};
  // Each message stands at the field it is about.
  String? _currentError, _nextError, _againError, _error;

  @override
  void dispose() {
    for (final field in [_current, _next, _again]) {
      field.dispose();
    }
    for (final focus in [_currentFocus, _nextFocus, _againFocus]) {
      focus.dispose();
    }
    super.dispose();
  }

  Future<void> _submit() async {
    setState(() {
      _error = null;
      _currentError = _current.text.isEmpty ? '请输入当前密码' : null;
      _nextError = _next.text.characters.length < 8 ? '至少 8 位' : _next.text == _current.text ? '和当前密码相同' : null;
      _againError = _nextError == null && _again.text != _next.text ? '两次输入不一致' : null;
    });
    final wrong = _currentError != null ? _currentFocus : _nextError != null ? _nextFocus : _againError != null ? _againFocus : null;
    if (wrong != null) return wrong.requestFocus();
    FocusScope.of(context).unfocus();
    setState(() => _busy = true);
    final navigator = Navigator.of(context), messenger = ScaffoldMessenger.of(context);
    try {
      await widget.app.changePassword(current: _current.text, next: _next.text, signOutOthers: _signOutOthers);
      navigator.pop();
      notify(messenger, _signOutOthers ? '密码已修改，其他设备需要重新登录' : '密码已修改');
    } on RelayException catch (e) {
      if (!mounted) return;
      setState(() {
        if (e.statusCode == 403) {
          _currentError = e.message;
        } else {
          _error = e.statusCode == 404 ? '服务器版本较旧，还不能修改密码。' : e.message;
        }
      });
      if (e.statusCode == 403) _currentFocus.requestFocus();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    return Scaffold(
      appBar: const PageBar(title: Text('修改密码')),
      body: LayoutBuilder(builder: (context, box) {
        final side = sideOf(box.maxWidth, 420);
        return AutofillGroup(child: ListView(
          padding: EdgeInsets.fromLTRB(gutter + side, 8, gutter + side, 24 + MediaQuery.paddingOf(context).bottom),
          children: [
            Padding(padding: const EdgeInsets.fromLTRB(4, 0, 4, 20), child: Text('账号“${widget.app.username}”，服务器 ${widget.app.relay?.host}。已经登录的设备不受影响，以后登录用新密码。', style: c.body.copyWith(color: c.quiet))),
            _field(_current, _currentFocus, '当前密码', _currentError, const [AutofillHints.password], () => _nextFocus.requestFocus(), key: 'current'),
            const SizedBox(height: 12),
            _field(_next, _nextFocus, '新密码', _nextError, const [AutofillHints.newPassword], () => _againFocus.requestFocus(), help: '至少 8 位', key: 'next'),
            const SizedBox(height: 12),
            _field(_again, _againFocus, '再输入一次新密码', _againError, const [AutofillHints.newPassword], _submit, last: true, key: 'again'),
            Group(
              margin: const EdgeInsets.only(top: 20),
              children: [
                GroupRow(
                  title: '让其他设备重新登录',
                  detail: _signOutOthers ? '电脑也会退出。在电脑上重新登录之前，${onMac ? '这台 Mac ' : '手机'}连不上它。' : '怀疑密码泄露时打开',
                  onTap: _busy ? null : () => setState(() => _signOutOthers = !_signOutOthers),
                  trailing: Toggle(value: _signOutOthers, onChanged: _busy ? null : (on) => setState(() => _signOutOthers = on)),
                ),
              ],
            ),
            if (_error != null) Padding(padding: const EdgeInsets.fromLTRB(4, 16, 4, 0), child: Semantics(liveRegion: true, child: Text(_error!, style: c.body.copyWith(color: c.errorText)))),
            const SizedBox(height: 24),
            PrimaryButton('修改密码', busy: _busy, onTap: _submit),
          ],
        ));
      }),
    );
  }

  Widget _field(TextEditingController controller, FocusNode focus, String label, String? error, List<String> hints, VoidCallback done, {String? help, bool last = false, required String key}) => TextField(
    key: Key(key),
    controller: controller,
    focusNode: focus,
    enabled: !_busy,
    obscureText: !_visible.contains(key),
    autocorrect: false,
    enableSuggestions: false,
    autofillHints: hints,
    textInputAction: last ? TextInputAction.done : TextInputAction.next,
    onSubmitted: (_) => done(),
    decoration: InputDecoration(
      labelText: label,
      helperText: help,
      errorText: error,
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 17),
      suffixIcon: IconButton(tooltip: _visible.contains(key) ? '隐藏$label' : '显示$label', icon: Icon(_visible.contains(key) ? Icons.visibility_off_outlined : Icons.visibility_outlined, size: 20), onPressed: () => setState(() => _visible.remove(key) || _visible.add(key))),
    ),
  );
}
