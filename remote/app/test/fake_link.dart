import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:plexus_remote/app_state.dart';
import 'package:plexus_remote/file_bridge.dart';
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

/// A file of a phone, in memory.
class MemorySource implements LocalSource {
  MemorySource(this.name, this.bytes);
  @override
  final String name;
  final Uint8List bytes;
  int _next = 0;
  bool closed = false;
  @override
  int get size => bytes.length;
  @override
  int? get at => 1767000000000;
  @override
  Future<Uint8List> read(int length) async {
    final part = bytes.sublist(_next, _next + length > bytes.length ? bytes.length : _next + length);
    _next += part.length;
    return part;
  }

  @override
  Future<void> seek(int offset) async => _next = offset;
  @override
  Future<void> close() async => closed = true;
}

class MemoryTarget implements LocalTarget {
  MemoryTarget(this._keep);
  final void Function(Uint8List? bytes) _keep;
  final BytesBuilder _bytes = BytesBuilder();
  @override
  Future<void> write(Uint8List data) async => _bytes.add(data);
  @override
  Future<String?> finish() async {
    _keep(_bytes.toBytes());
    return 'content://kept';
  }

  @override
  Future<void> discard() async => _keep(null);
}

/// The files that the user hands over, and those that are kept; `null` for one that was given up.
class FakeBridge extends FileBridge {
  final Map<String, Uint8List?> kept = {};
  List<LocalSource> picks = [];
  final List<String> shown = [];
  final List<bool> accepts = [];
  List<({String name, bool folder})> dragged = [];
  late void Function(bool on) hover;
  late void Function(List<String> paths) drop;
  late Future<void> Function(int item, String path) promise;
  @override
  void listen({required void Function(bool on) hover, required void Function(List<String> paths) drop, required Future<void> Function(int item, String path) promise}) {
    this.hover = hover;
    this.drop = drop;
    this.promise = promise;
  }

  @override
  Future<void> accept(bool on) async => accepts.add(on);
  @override
  Future<List<LocalSource>> pick() async => picks;
  @override
  Future<List<String>> pickPaths() async => [];
  @override
  Future<String?> ask({String? name}) async => '/chosen/${name ?? ''}';
  @override
  Future<LocalTarget> download(String name, {String folder = ''}) async => MemoryTarget((b) => kept[folder.isEmpty ? name : '$folder/$name'] = b);
  @override
  Future<void> show(String where) async => shown.add(where);
  @override
  Future<void> drag(List<({String name, bool folder})> items) async => dragged = items;
  @override
  LocalTarget target(String path, {int? at}) => MemoryTarget((b) => kept[path] = b);
}

/// The files of a computer, by their paths; a folder is one without bytes.
class FakeFiles {
  final Map<String, Uint8List?> all = {};
  final Map<String, (String, int, BytesBuilder)> uploads = {};
  int _next = 0;

  /// Runs before each part, either way, with its offset.
  void Function(int offset)? onPart;
  String _free(String path) {
    var free = path;
    for (var n = 2; all.containsKey(free); n++) {
      free = '$path ($n)';
    }
    return free;
  }

  List<Json> rows(String folder) {
    final start = folder.endsWith(r'\') ? folder : '$folder\\';
    final rows = [for (final MapEntry(key: path, value: bytes) in all.entries) if (path.startsWith(start) && !path.substring(start.length).contains(r'\')) {'name': path.substring(start.length), 'dir': bytes == null, 'at': 1767000000000, if (bytes != null) 'size': bytes.length}];
    return rows..sort((a, b) => a['dir'] == b['dir'] ? (a['name']! as String).compareTo(b['name']! as String) : a['dir'] == true ? -1 : 1);
  }

  Json? answer(String op, Json input) {
    final path = input['path'] as String?, offset = input['offset'] as int?;
    switch (op) {
      case 'files' when path == null:
        return {'places': [{'name': '桌面', 'path': r'C:\Users\me\Desktop'}, {'name': '下载', 'path': r'C:\Users\me\Downloads'}, {'name': '文档', 'path': r'C:\Users\me\Documents'}], 'projects': [{'name': 'api', 'path': r'C:\work\api'}], 'drives': [{'name': 'C:', 'path': r'C:\', 'free': 69793218560, 'size': 511101108224}]};
      case 'files':
        final rows = this.rows(path!), from = input['from'] as int? ?? 0;
        return {'path': path, 'parent': null, 'entries': rows.skip(from).take(500).toList(), 'total': rows.length};
      case 'file-info':
        return {'name': path!.split(r'\').last, 'size': all[path]!.length, 'at': 7};
      case 'file-read':
        onPart?.call(offset!);
        return {'data': Uint8List.sublistView(all[path]!, offset!, offset + 64000 > all[path]!.length ? all[path]!.length : offset + 64000)};
      case 'file-sum':
        return {'sha256': sha256.convert(all[path]!).toString()};
      case 'file-tree':
        final inside = [for (final p in all.keys) if (p.startsWith('$path\\')) p.substring(path!.length + 1)];
        return {'folders': [for (final p in inside) if (all['$path\\$p'] == null) p.replaceAll(r'\', '/')], 'files': [for (final p in inside) if (all['$path\\$p'] != null) {'name': p.replaceAll(r'\', '/'), 'size': all['$path\\$p']!.length, 'at': 7}], 'size': [for (final p in inside) all['$path\\$p']?.length ?? 0].fold(0, (a, b) => a + b)};
      case 'file-folder':
        final wanted = '$path\\${input['name']}', made = input['shared'] == true ? wanted : _free(wanted);
        all[made] = null;
        return {'path': made, 'name': made.split(r'\').last};
      case 'file-new':
        uploads['u${++_next}'] = ('$path\\${input['name']}', input['size'] as int, BytesBuilder());
        return {'upload': 'u$_next'};
      case 'file-write':
        onPart?.call(offset!);
        final bytes = uploads[input['upload']]!.$3;
        if (offset != bytes.length) throw const LinkException('传送的顺序不对，请重新传。');
        bytes.add(input['data'] as Uint8List);
        return {'done': bytes.length};
      case 'file-state':
        return {'done': uploads[input['upload']]!.$3.length};
      case 'file-done':
        final (to, size, bytes) = uploads.remove(input['upload'])!;
        final data = bytes.toBytes();
        if (data.length != size || sha256.convert(data).toString() != input['sha256']) throw const LinkException('传来的文件不完整，没有保存。请重新传。');
        final made = _free(to);
        all[made] = data;
        return {'name': made.split(r'\').last, 'path': made, 'size': size};
      case 'file-cancel':
        uploads.remove(input['upload']);
        return {};
    }
    return null;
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
  final FakeFiles files = FakeFiles();
  Json programs = {'windows': <Json>[], 'tray': <Json>[], 'icons': <String, dynamic>{}};
  List<Json> closing = [];

  /// What is written in the session's message box; null for a computer that keeps none.
  Json? draft;

  /// Somebody writes there on the computer, or on another device.
  void writes(String text) => deliver({'ev': 'draft', 'session': sessionId, 'draft': draft = {'text': text, 'revision': (draft!['revision'] as int) + 1}});
  Json _write(Json input) {
    final now = draft!['text'] as String, text = input['text'] as String;
    return draft = {'text': input['revision'] == draft!['revision'] || now.isEmpty || text.contains(now) ? text : '$now\n\n$text', 'revision': (draft!['revision'] as int) + 1};
  }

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
    if (files.answer(op, input) case final Json answer) return answer;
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
      'open' => {'items': items, 'cursor': null, 'status': status, 'now': DateTime.now().millisecondsSinceEpoch, 'draft': ?draft},
      'draft' => _write(input),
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
