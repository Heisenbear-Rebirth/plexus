import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'app_state.dart';
import 'phone.dart';
import 'ui/home_page.dart';
import 'ui/lock_gate.dart';
import 'ui/login_page.dart';
import 'ui/theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final phone = Phone();
  final app = AppState(store: DeviceSecretStore(), phone: phone, phoneName: await phone.name());
  await app.load();
  runApp(PlexusApp(app: app));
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
        child: MediaQuery(
          data: MediaQuery.of(context).copyWith(textScaler: ChosenScaler(MediaQuery.textScalerOf(context), app.textSize)),
          child: LockGate(app: app, authenticate: authenticate, child: child!),
        ),
      ),
      home: AnimatedSwitcher(duration: const Duration(milliseconds: 240), child: app.sealed ? SealedPage(app: app) : app.signedIn ? HomePage(key: ValueKey('home-${app.computer?.id}'), app: app) : LoginPage(key: const ValueKey('login'), app: app)),
    ),
  );
}
