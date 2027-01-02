import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:plexus_remote/app_state.dart';
import 'package:plexus_remote/link/computer_link.dart';
import 'package:plexus_remote/link/noise.dart';
import 'package:plexus_remote/link/pairing.dart';
import 'package:plexus_remote/phone.dart';
import 'package:plexus_remote/session_model.dart';

const String sessionId = '11111111-1111-4111-8111-111111111111';
final Json sample = jsonDecode(File('test/fixtures/session-view.json').readAsStringSync()) as Json;

class MemoryStore implements SecretStore {
  final Map<String, String> values = {};
  @override
  Future<String?> read(String key) async => values[key];
  @override
  Future<void> write(String key, String? value) async => value == null ? values.remove(key) : values[key] = value;
}

/// A phone that records what it is asked to show.
class FakePhone extends Phone {
  FakePhone({this.allow = true});

  /// The installed app, for tests about updates.
  Installed? app;
  String outcome = 'failed';
  final List<Json> installs = [];
  final List<String> pages = [];
  @override
  Future<Installed?> installed() async => app;
  @override
  Future<String> install({required String path, required String sha256, required bool quietly, String? signature}) async {
    installs.add({'path': path, 'sha256': sha256, 'quietly': quietly, 'signature': ?signature});
    return outcome;
  }

  String? version;
  bool allow, running = false, asksFirst = false, overlay = false;
  bool? island, opens;
  String? obstacle;
  int tries = 0;
  @override
  Future<void> tryPop() async => tries++;
  Json? shown;
  final List<Json> alerts = [];
  final List<String?> cancelled = [];
  String? marked, tapped;
  int lives = 0;
  late Future<void> Function(String) check;
  late Future<void> Function() onOpen;
  void Function(String)? onMenu;
  void Function(bool)? onCalm;
  bool? login, menubar;
  @override
  Future<void> setMenubar(bool on) async => menubar = on;
  @override
  void listen({required Future<void> Function(String reason) check, required Future<void> Function() open, void Function(String item)? menu, void Function(bool on)? fullscreen, void Function(bool on)? calm}) {
    this.check = check;
    onOpen = open;
    onMenu = menu;
    onCalm = calm;
  }

  @override
  Future<void> setLogin(bool on) async => login = on;
  @override
  Future<void> setTheme(String name) async {}

  @override
  Future<String> name() async => 'Pixel';
  @override
  Future<PhoneStatus?> status() async => PhoneStatus(allowed: allow, pinned: true, unrestricted: true, obstacle: obstacle, asksFirst: asksFirst, island: island, overlay: overlay, opens: opens, login: login, menubar: menubar, version: version, build: version == null ? null : 9);
  @override
  Future<void> setIsland(bool on) async => island = on;
  @override
  Future<bool> askNotifications() async => allow;
  @override
  Future<void> openSettings(String page) async => pages.add(page);
  @override
  Future<void> service(bool on) async => running = on;
  @override
  Future<void> live(Map<String, Object?> content) async {
    lives++;
    shown = content;
  }

  @override
  Future<void> alert(Map<String, Object?> content) async {
    alerts.add(content);
    marked = content['mark'] as String?;
  }

  @override
  Future<void> cancel([String? address]) async => cancelled.add(address);
  @override
  Future<String?> mark() async => marked;
  @override
  Future<void> keepMark(String? mark) async => marked = mark;
  @override
  Future<String?> opened() async {
    final session = tapped;
    tapped = null;
    return session;
  }
}

Computer testComputer([String name = 'DESKTOP']) => Computer(name: name, key: KeyPair.generate().public, secret: randomBytes(32));

/// A computer that answers without a network, and records what was asked.
class FakeLink extends ComputerLink {
  FakeLink({Json? status, List<dynamic>? items}) : super(relay: Uri.parse('https://relay.example.com'), token: 't', computer: testComputer(), identity: KeyPair.generate(), open: (_, _, _) => Completer<RelaySocket>().future) {
    state = LinkState.online;
    this.status = {...baseStatus, ...?status};
    this.items = items ?? sample['items'] as List;
  }

  late Json status;
  late List<dynamic> items;
  final List<(String, Json)> calls = [];
  LinkException? failure;
  Json programs = {'windows': <Json>[], 'tray': <Json>[], 'icons': <String, dynamic>{}};
  List<Json> closing = [];

  /// What the computer answers to `alerts`; null for one that does not know it.
  Json? alerts = {'mark': 'r:0', 'missed': <Json>[], 'island': <Json>[]};
  List<Json> listed = [];

  /// The messages between sessions, newest first, with their whole text.
  List<Json> mail = [];

  /// Whether the computer goes off; null for one that cannot be asked.
  Json? power;

  /// The traffic it has counted, by the range and the date that is asked for; none for one that does not count.
  Json Function(Json input)? traffic;

  /// The phone app this computer has, and its bytes.
  Json? release;
  List<int> package = const [];

  /// Runs before a part is given out.
  void Function(int offset)? onPart;

  /// Directories and groups; null for a computer that does not know them.
  Json? layout;
  List<String> get asked => [for (final (op, _) in calls) op];

  static Json get baseStatus => {
    'mode': 'live', 'busy': false, 'canAct': true, 'turnStartedAt': null, 'thinking': null, 'compacting': false, 'retry': null, 'limit': null, 'backgroundTasks': 0, 'model': 'claude-opus-5-6', 'modelName': 'Opus 5.6', 'effort': 'high',
    'efforts': ['low', 'medium', 'high', 'xhigh', 'max'], 'models': [{'value': 'default', 'name': 'Default (recommended)', 'description': 'Opus 5.6', 'current': true}, {'value': 'sonnet', 'name': 'Sonnet 5.6', 'description': 'Everyday tasks', 'current': false}],
    'permissionMode': 'default', 'autoMode': true, 'context': {'used': 156000, 'percent': 67.0, 'window': 266000, 'windowPercent': 58.6}, 'cache': {'ttl': 3600000, 'from': DateTime.now().millisecondsSinceEpoch - 1000000, 'tokens': 156000},
    'queue': <Json>[], 'queueActions': true, 'permissions': <Json>[], 'autoCompact': true, 'cycle': null, 'waitingMessages': 0, 'connected': true,
  };

  Json _mail(Map<String, Object?> input) {
    final found = mail.where((m) => (input['unsent'] != true || !['submitted', 'discarded'].contains(m['status'])) && '${m['text']}'.contains(input['q'] as String? ?? '')).toList(), limit = input['limit']! as int;
    return {'messages': [for (final m in found.take(limit)) {...m}..remove('text')], 'more': found.length > limit};
  }

  Json _decide(Map<String, Object?> input) {
    final at = mail.indexWhere((m) => m['id'] == input['message']), sent = input['action'] == 'send';
    return mail[at] = {...mail[at], 'status': sent ? 'queued' : 'discarded', 'label': sent ? '等待发送' : '已忽略，未发送', 'choices': <Json>[], 'note': ''};
  }

  /// Like the computer: the new values come with the status too.
  Json _thresholds(Map<String, Object?> input) {
    if (failure != null) throw failure!;
    final next = {'soft': input['soft'], 'hard': input['hard'], 'revision': (input['revision']! as int) + 1};
    set({'thresholds': next});
    return {'thresholds': next};
  }

  @override
  void start() => notifyListeners();
  @override
  void retryNow() {}
  @override
  void pause() {}
  @override
  Future<void> verify({bool moved = false}) async => calls.add(('verify', {'moved': moved}));

  void patch(Json change) => deliver({'ev': 'view', 'session': sessionId, ...change});
  void set(Json change) => patch({'status': status = {...status, ...change}});
  Json lastAct() => calls.lastWhere((c) => c.$1 == 'act').$2;

  @override
  Future<Json> ask(String op, [Map<String, Object?> input = const {}]) async {
    // These two belong to the request itself; the computer would hang up.
    if (input.containsKey('id') || input.containsKey('op')) throw StateError('$op: a field has the name of the request’s own');
    calls.add((op, input));
    if (failure != null && const {'act', 'wake', 'programs'}.contains(op)) throw failure!;
    if (op == 'alerts' && alerts == null) throw const LinkException('手机应用的版本较新，请先更新电脑上的 Plexus。');
    if (['layout', 'group-save', 'group-remove', 'group-order', 'restart'].contains(op) && layout == null) throw const LinkException('手机应用的版本较新，请先更新电脑上的 Plexus。');
    if (op == 'update-part') onPart?.call(input['offset']! as int);
    if (op.startsWith('update') && release == null) throw const LinkException('手机应用的版本较新，请先更新电脑上的 Plexus。');
    if (op == 'shutdown' && power == null) throw const LinkException('手机应用的版本较新，请先更新电脑上的 Plexus。');
    if (op == 'traffic' && traffic == null) throw const LinkException('这个应用的版本较新，请先更新电脑上的 Plexus。');
    return switch (op) {
      'programs' => programs,
      'programs-close' => {'results': closing},
      'traffic' => traffic!(input),
      'shutdown' => power!,
      'mail' => _mail(input),
      'mail-read' => mail.firstWhere((m) => m['id'] == input['message']),
      'mail-decide' => _decide(input),
      'thresholds' => _thresholds(input),
      'update' => release!,
      'update-part' => {'data': base64Encode(package.skip(input['offset']! as int).take(release!['part'] as int).toList())},
      'open' => {'items': items, 'cursor': null, 'status': status, 'now': DateTime.now().millisecondsSinceEpoch},
      'commands' => {'commands': [{'name': 'compact', 'description': 'Free up context', 'hint': '<instructions>', 'builtin': true}, {'name': 'model', 'description': 'Set the model', 'hint': '[<model>]', 'builtin': true}, {'name': 'usage', 'description': 'Show usage', 'hint': '', 'builtin': true}, {'name': 'review', 'description': 'Review the changes', 'hint': '', 'builtin': false}]},
      'detail' => {'in': 'npm test', 'out': List.generate(24, (i) => 'line $i').join('\n')},
      'alerts' => alerts!,
      'sessions' => {'sessions': listed},
      'layout' || 'group-save' || 'group-remove' || 'group-order' || 'restart' => layout!,
      _ => <String, dynamic>{},
    };
  }
}

Json session(String name, String state, {String folder = 'api', num? percent, int minutes = 3}) => {'id': name == 'main' ? sessionId : '$name-id', 'name': name, 'folder': folder, 'state': state, 'percent': percent, 'updatedAt': DateTime.now().subtract(Duration(minutes: minutes)).toUtc().toIso8601String(), 'maintaining': false};
