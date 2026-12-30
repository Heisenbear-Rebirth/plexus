import 'package:flutter/services.dart';

/// What the phone allows the app to do while it is not on screen.
class PhoneStatus {
  const PhoneStatus({required this.allowed, required this.pinned, required this.unrestricted});

  /// Notifications are allowed.
  final bool allowed;

  /// Whether Android may keep the session status on top and in the status bar.
  /// Null where that does not exist, before Android 16.
  final bool? pinned;

  /// The battery saver leaves the app alone.
  final bool unrestricted;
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
    return s == null ? null : PhoneStatus(allowed: s['allowed'] == true, pinned: s['pinned'] as bool?, unrestricted: s['unrestricted'] == true);
  }

  /// Asks for permission to notify, if the system still shows that question.
  Future<bool> askNotifications() async => await _call<bool>('ask') ?? false;

  /// Opens one of the system's pages: `notifications`, `pinned` or `battery`.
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

  /// The session whose notification was tapped, once.
  Future<String?> opened() => _call<String>('opened');
}
