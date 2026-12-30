import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'app_state.dart';
import 'ui/home_page.dart';
import 'ui/lock_gate.dart';
import 'ui/login_page.dart';
import 'ui/theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final app = AppState(store: DeviceSecretStore(), phoneName: await _phoneName());
  await app.load();
  runApp(PlexusApp(app: app));
}

/// The model name, so the computer can tell its phones apart.
Future<String> _phoneName() async {
  try {
    return await const MethodChannel('dev.plexus/phone').invokeMethod<String>('name') ?? '手机';
  } on PlatformException {
    return '手机';
  } on MissingPluginException {
    return '手机';
  }
}

class PlexusApp extends StatelessWidget {
  const PlexusApp({super.key, required this.app, this.authenticate = unlock});
  final AppState app;
  final Future<bool> Function(String reason) authenticate;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: app,
    builder: (context, _) => MaterialApp(
      title: 'Plexus',
      debugShowCheckedModeBanner: false,
      theme: panelTheme(Brightness.light),
      darkTheme: panelTheme(Brightness.dark),
      themeMode: app.theme,
      builder: (context, child) => AnnotatedRegion<SystemUiOverlayStyle>(
        value: (Theme.of(context).brightness == Brightness.dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark).copyWith(statusBarColor: Colors.transparent, systemNavigationBarColor: Colors.transparent),
        child: LockGate(app: app, authenticate: authenticate, child: child!),
      ),
      home: AnimatedSwitcher(duration: const Duration(milliseconds: 240), child: app.signedIn ? HomePage(key: ValueKey('home-${app.computer?.id}'), app: app) : LoginPage(key: const ValueKey('login'), app: app)),
    ),
  );
}
