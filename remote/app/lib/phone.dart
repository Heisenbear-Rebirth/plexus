import 'package:flutter/services.dart';

/// What the phone allows the app to do while it is not on screen.
class PhoneStatus {
  const PhoneStatus({required this.allowed, required this.pinned, required this.unrestricted, this.obstacle, this.asksFirst = false, this.island, this.overlay = false, this.opens});

  /// Notifications are allowed.
  final bool allowed;

  /// Whether Android may keep the session status on top and in the status bar.
  /// Null where that does not exist, before Android 16.
  final bool? pinned;

  /// The battery saver leaves the app alone.
  final bool unrestricted;

  /// Why a notification would not open up: `quiet` (do not disturb is on),
  /// `off` (switched off for this app), or null as far as Android tells.
  final String? obstacle;

  /// A phone on which opening up has to be allowed by hand, which it does not tell.
  final bool asksFirst;

  /// Whether the app opens the island itself. Null on a phone without one.
  final bool? island;

  /// It may show itself over other apps, which the open island needs.
  final bool overlay;

  /// It may open its own page from there. Null where the phone does not ask.
  final bool? opens;
}

/// This app as it is installed, and what the phone lets it do about updates.
class Installed {
  const Installed({required this.version, required this.code, required this.allowed, required this.metered, required this.folder, this.asks});
  final String version, folder;
  final int code;

  /// The user lets this app install apps, which includes its own updates.
  final bool allowed;

  /// The connection is paid for by volume.
  final bool metered;

  /// The download (its SHA-256) that this phone does not install without a question.
  final String? asks;
}

/// Notifications and background work, as far as the phone has them. Every call
/// does nothing where they are missing. Replaced in tests.
class Phone {
  static const MethodChannel _channel = MethodChannel('dev.plexus/phone');

  Future<T?> _call<T>(String method, [Object? arguments]) async {
    try {
      return await _channel.invokeMethod<T>(method, arguments);
    } on MissingPluginException {
      return null;
    } on PlatformException {
      return null;
    }
  }

  /// `check` runs when the connection should be verified; `open` when a
  /// notification was tapped.
  void listen({required Future<void> Function(String reason) check, required Future<void> Function() open}) => _channel.setMethodCallHandler((call) async {
    if (call.method == 'check') await check(call.arguments as String? ?? '');
    if (call.method == 'open') await open();
  });

  Future<String> name() async => await _call<String>('name') ?? '手机';
  Future<PhoneStatus?> status() async {
    final s = await _call<Map<Object?, Object?>>('status');
    return s == null ? null : PhoneStatus(allowed: s['allowed'] == true, pinned: s['pinned'] as bool?, unrestricted: s['unrestricted'] == true, obstacle: s['obstacle'] as String?, asksFirst: s['asksFirst'] == true, island: s['island'] as bool?, overlay: s['overlay'] == true, opens: s['opens'] as bool?);
  }

  /// Asks for permission to notify, if the system still shows that question.
  Future<bool> askNotifications() async => await _call<bool>('ask') ?? false;

  /// Shows a sample of what opens up, a few seconds from now.
  Future<void> tryPop() => _call<void>('try');

  Future<void> setIsland(bool on) => _call<void>('island', on);

  /// Opens one of the system's pages: `notifications`, `pinned`, `quiet`, `overlay`, `background`, `battery` or `install`.
  Future<void> openSettings(String page) => _call<bool>('settings', page);

  /// Keeps the app running, and with it the lasting notification.
  Future<void> service(bool on) => _call<void>('service', on);
  Future<void> live(Map<String, Object?> content) => _call<void>('live', content);
  Future<void> alert(Map<String, Object?> content) => _call<void>('alert', content);

  /// Takes back a session's notification, or all of them.
  Future<void> cancel([String? address]) => _call<void>('cancel', address);

  /// Up to where this phone has been told, kept while the app is not running.
  Future<String?> mark() => _call<String>('mark');
  Future<void> keepMark(String? mark) => _call<void>('keepMark', mark);

  Future<Installed?> installed() async {
    final s = await _call<Map<Object?, Object?>>('installed');
    return s == null ? null : Installed(version: s['version'] as String? ?? '', code: s['code'] as int, allowed: s['allowed'] == true, metered: s['metered'] == true, folder: s['folder'] as String, asks: s['asks'] as String?);
  }

  /// Replaces this app by the one in the file. Comes back only if it did not
  /// work, with the reason; `quietly` gives up rather than ask the user.
  Future<String> install({required String path, required String sha256, required bool quietly}) async => await _call<String>('install', {'path': path, 'sha256': sha256, 'quietly': quietly}) ?? 'failed';

  /// The session whose notification was tapped, once.
  Future<String?> opened() => _call<String>('opened');
}
