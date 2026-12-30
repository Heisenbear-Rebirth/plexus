import 'package:flutter/material.dart';

import 'relay_client.dart';

// The relay address is not built into the app. Pass it at build time with
// --dart-define=RELAY_URL=https://your-domain, or type it on the login page.
const String defaultRelayUrl = String.fromEnvironment('RELAY_URL');

void main() => runApp(PlexusRemoteApp(clientFactory: RelayClient.new));

class PlexusRemoteApp extends StatelessWidget {
  const PlexusRemoteApp({super.key, required this.clientFactory});

  final RelayClient Function(Uri baseUrl) clientFactory;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Plexus',
      theme: ThemeData(colorSchemeSeed: const Color(0xFFD97757), useMaterial3: true),
      home: LoginPage(clientFactory: clientFactory),
    );
  }
}

class LoginPage extends StatefulWidget {
  const LoginPage({super.key, required this.clientFactory});

  final RelayClient Function(Uri baseUrl) clientFactory;

  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  late final TextEditingController _relay = TextEditingController(text: defaultRelayUrl);
  final TextEditingController _username = TextEditingController();
  final TextEditingController _password = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _relay.dispose();
    _username.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final uri = Uri.tryParse(_relay.text.trim());
    if (uri == null || !uri.hasScheme || uri.host.isEmpty) {
      setState(() => _error = '请输入中继的完整地址，例如 https://plexus.example.com。');
      return;
    }
    setState(() { _busy = true; _error = null; });
    try {
      final client = widget.clientFactory(uri);
      final result = await client.login(_username.text.trim().toLowerCase(), _password.text);
      if (!mounted) return;
      _password.clear();
      Navigator.of(context).pushReplacement(MaterialPageRoute(
        builder: (_) => HomePage(client: client, session: result),
      ));
    } on RelayException catch (error) {
      setState(() => _error = error.message);
    } catch (_) {
      setState(() => _error = '无法连接中继，请检查地址和网络。');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('登录 Plexus')),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: ListView(
            children: [
              TextField(
                key: const Key('relay'),
                controller: _relay,
                keyboardType: TextInputType.url,
                decoration: const InputDecoration(labelText: '中继地址'),
              ),
              const SizedBox(height: 12),
              TextField(
                key: const Key('username'),
                controller: _username,
                autocorrect: false,
                decoration: const InputDecoration(labelText: '用户名'),
              ),
              const SizedBox(height: 12),
              TextField(
                key: const Key('password'),
                controller: _password,
                obscureText: true,
                enableSuggestions: false,
                autocorrect: false,
                decoration: const InputDecoration(labelText: '密码'),
                onSubmitted: (_) => _submit(),
              ),
              const SizedBox(height: 16),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: Text(_error!, key: const Key('error'), style: TextStyle(color: Theme.of(context).colorScheme.error)),
                ),
              FilledButton(
                key: const Key('login'),
                onPressed: _busy ? null : _submit,
                child: Text(_busy ? '正在登录…' : '登录'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class HomePage extends StatefulWidget {
  const HomePage({super.key, required this.client, required this.session});

  final RelayClient client;
  final LoginResult session;

  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> {
  bool _busy = false;

  Future<void> _logout() async {
    setState(() => _busy = true);
    try {
      await widget.client.logout(widget.session.token);
    } catch (_) {
      // The local session ends either way; the server token expires on its own.
    }
    if (mounted) {
      Navigator.of(context).pushReplacement(MaterialPageRoute(
        builder: (_) => LoginPage(clientFactory: (uri) => RelayClient(uri)),
      ));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Plexus')),
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text('已登录：${widget.session.username}', key: const Key('signed-in')),
            const SizedBox(height: 8),
            Text('登录有效至 ${widget.session.expiresAt.toLocal()}'),
            const SizedBox(height: 24),
            OutlinedButton(
              key: const Key('logout'),
              onPressed: _busy ? null : _logout,
              child: const Text('退出登录'),
            ),
          ],
        ),
      ),
    );
  }
}
