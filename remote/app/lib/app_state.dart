import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'link/computer_link.dart';
import 'link/noise.dart';
import 'link/pairing.dart';
import 'link/relay_client.dart';
import 'notices.dart';
import 'phone.dart';
import 'session_model.dart';
import 'ui/beat.dart';
import 'ui/theme.dart' show onMac, textSizes;
import 'transfers.dart';
import 'file_bridge.dart';
import 'updates.dart';

/// Where secrets are kept. On Android the values are encrypted with a key that
/// stays in the Keystore; on a Mac they are in the login keychain, since the
/// other one needs a developer account.
abstract class SecretStore {
  Future<String?> read(String key);
  Future<void> write(String key, String? value);
}

class DeviceSecretStore implements SecretStore {
  static const _storage = FlutterSecureStorage(mOptions: MacOsOptions(accountName: 'Plexus', usesDataProtectionKeychain: false));
  @override
  Future<String?> read(String key) => _storage.read(key: key);
  @override
  Future<void> write(String key, String? value) => value == null ? _storage.delete(key: key) : _storage.write(key: key, value: value);
}

class AppState extends ChangeNotifier {
  AppState({required this.store, this.clientFactory = RelayClient.new, this.open = openRelaySocket, this.makeLink = ComputerLink.new, Phone? phone, FileBridge? files, this.phoneName = '手机'}) : phone = phone ?? Phone(), transfers = Transfers(files ?? FileBridge());

  final SecretStore store;
  final RelayClient Function(Uri) clientFactory;
  final SocketOpener open;
  final ComputerLink Function({required Uri relay, required String token, required Computer computer, required KeyPair identity, SocketOpener open}) makeLink;
  final Phone phone;
  final String phoneName;
  late final Updates updates = Updates(phone);

  /// Files on their way to the computer and from it.
  final Transfers transfers;

  bool loaded = false;
  Uri? relay;
  String? username, _token;
  late KeyPair _identity;
  List<Computer> computers = [];
  int _selected = 0;

  /// A Mac already asks for its own password, and stays open on a desk.
  bool lock = !onMac;
  ThemeMode theme = ThemeMode.system;

  /// How large the text is, next to what the system has; one of [textSizes].
  double textSize = 1;
  PairingCode? pendingCode;
  ComputerLink? link;
  List<Json>? sessions;

  /// Directories, groups and what waits after a restart, as on the computer;
  /// null while unknown, or when its Plexus is too old to tell.
  Json? layout;

  /// Whether the computer goes off, and when; null while unknown, or when its Plexus is too old for that.
  Json? power;

  /// Whether the computer lets this device reach its files.
  bool files = false;

  /// How the list is arranged: by `state`, `directories` or `groups`.
  String view = 'state';
  Set<String> folded = {};
  StreamSubscription<Json>? _events;
  Timer? _pause, _away;

  /// Whether this phone is told what the sessions do while the app is away.
  bool notify = false;
  bool askedNotify = false;
  PhoneStatus? phoneStatus;

  /// The computer's Plexus is older than notifications.
  bool noticesUnsupported = false;

  /// Runs when the app has been away long enough to put everything to rest.
  void Function()? onRest;

  /// The session on screen, which needs no notification about itself.
  String? viewing;

  /// On a Mac the window can be in sight while the user works in another one.
  bool attentive = true;

  /// What is chosen in the menu bar of a Mac.
  final StreamController<String> _menu = StreamController.broadcast();
  Stream<String> get commands => _menu.stream;
  bool fullscreen = false;

  /// How wide the list is next to a page.
  double sidebar = 290;

  /// The keychain of a Mac did not hand out what is stored there, for example
  /// because the user said no. Nothing may be written before it has.
  bool sealed = false;

  /// A session to open, from a tapped notification.
  String? openRequest;
  bool _onScreen = false;
  List<Json> _island = [];
  String? _mark, _lastLive;
  final Map<String, int> _alerts = {};
  Timer? _offline;

  bool get signedIn => _token != null;
  List<Json> _of(String key) => ((layout?[key] as List?) ?? const []).cast<Json>();
  List<Json> get directories => _of('directories');
  List<Json> get groups => _of('groups');
  List<Json> get restarts => _of('restart');
  Json? restartOf(String session) => restarts.where((r) => r['address'] == 'claude:$session').firstOrNull;
  Computer? get computer => computers.isEmpty ? null : computers[_selected.clamp(0, computers.length - 1)];

  Future<void> load() async {
    Json saved = {};
    sealed = false;
    try {
      final text = await store.read('plexus');
      if (text != null) saved = jsonDecode(text) as Json;
    } catch (_) {
      if (onMac) {
        loaded = sealed = true;
        return notifyListeners();
      }
      // The Keystore key is gone, for example after a restore to a new phone.
      // Nothing stored can be read any more, so start again.
    }
    _identity = saved['identity'] is String ? KeyPair(base64Decode(saved['identity'] as String)) : KeyPair.generate();
    relay = Uri.tryParse(saved['relay'] as String? ?? '');
    if (relay?.host.isEmpty ?? true) relay = null;
    username = saved['username'] as String?;
    _token = relay == null ? null : saved['token'] as String?;
    computers = [for (final c in (saved['computers'] as List?) ?? const []) Computer.fromJson((c as Map).cast())];
    _selected = saved['selected'] as int? ?? 0;
    lock = saved['lock'] as bool? ?? !onMac;
    sidebar = (saved['sidebar'] as num?)?.toDouble() ?? sidebar;
    theme = ThemeMode.values.asNameMap()[saved['theme']] ?? ThemeMode.system;
    if (saved['textSize'] case final num size when textSizes.contains(size)) textSize = size.toDouble();
    notify = saved['notify'] == true;
    askedNotify = saved['askedNotify'] == true;
    view = saved['view'] as String? ?? 'state';
    updates
      ..auto = saved['autoUpdate'] as bool? ?? true
      ..later = saved['laterUpdate'] as String?
      ..runsAway = notify;
    folded = {...((saved['folded'] as List?) ?? const []).cast<String>()};
    _mark = await phone.mark();
    transfers.listen();
    phone.listen(
      check: (reason) async => link?.verify(moved: reason == 'moved'),
      open: _opened,
      menu: (item) => switch (item) {
        'larger' => _stepText(1),
        'smaller' => _stepText(-1),
        'standard' => setTextSize(1),
        _ => _menu.add(item),
      },
      fullscreen: (on) {
        fullscreen = on;
        notifyListeners();
      },
      calm: Beat.rest,
    );
    if (onMac) unawaited(phone.setTheme(theme.name));
    loaded = true;
    if (saved['identity'] == null) await _save();
    _connect();
    await _opened();
    notifyListeners();
  }

  Future<void> _save() => store.write('plexus', jsonEncode({
    'identity': base64Encode(_identity.private), 'relay': relay?.toString(), 'username': username, 'token': _token,
    'computers': [for (final c in computers) c.toJson()], 'selected': _selected, 'lock': lock, 'theme': theme.name, 'textSize': textSize,
    'notify': notify, 'askedNotify': askedNotify, 'view': view, 'folded': [...folded], if (onMac) 'sidebar': sidebar,
    'autoUpdate': updates.auto, 'laterUpdate': updates.later,
  }));

  Future<void> login(Uri address, String name, String password) async {
    final result = await clientFactory(address).login(name, password);
    // Another account cannot reach the computers of the earlier one.
    if (username != null && (username != result.username || relay?.host != address.host)) computers = [];
    relay = address;
    username = result.username;
    _token = result.token;
    await _save();
    _connect();
    notifyListeners();
  }

  Future<void> logout() async {
    final token = _token, address = relay;
    _token = null;
    computers = [];
    pendingCode = null;
    await _save();
    _connect();
    notifyListeners();
    // The login also ends on the server; if that fails it expires by itself.
    if (token != null && address != null) await clientFactory(address).logout(token).catchError((_) {});
  }

  Future<void> changePassword({required String current, required String next, required bool signOutOthers}) =>
      clientFactory(relay!).changePassword(_token!, current: current, next: next, signOutOthers: signOutOthers);

  Future<void> addComputer(PairingCode code) async {
    if (code.relay.host != relay?.host || code.username != username) throw LinkException('这个配对码属于 ${code.relay.host} 上的“${code.username}”，请先用那个账号登录。');
    final added = await pair(code: code, token: _token!, identity: _identity, phoneName: phoneName, open: open);
    computers = [...computers.where((c) => c.id != added.id), added];
    _selected = computers.length - 1;
    pendingCode = null;
    await _save();
    _connect();
    notifyListeners();
  }

  Future<void> select(Computer computer) async {
    _selected = computers.indexOf(computer);
    await _save();
    _connect();
    notifyListeners();
  }

  Future<void> removeComputer(Computer computer) async {
    computers = computers.where((c) => c.id != computer.id).toList();
    _selected = 0;
    await _save();
    _connect();
    notifyListeners();
  }

  Future<void> setLock(bool value) async {
    lock = value;
    notifyListeners();
    await _save();
  }

  Future<void> setSidebar(double value) async {
    sidebar = value;
    await _save();
  }

  Future<void> setTheme(ThemeMode value) async {
    theme = value;
    notifyListeners();
    if (onMac) unawaited(phone.setTheme(value.name));
    await _save();
  }

  Future<void> setTextSize(double value) async {
    if (value == textSize) return;
    textSize = value;
    notifyListeners();
    await _save();
  }

  Future<void> _stepText(int by) => setTextSize(textSizes[(textSizes.indexOf(textSize) + by).clamp(0, textSizes.length - 1)]);

  Future<void> setAutoUpdate(bool value) async {
    updates
      ..auto = value
      ..changed();
    await _save();
    if (value && link?.state == LinkState.online) unawaited(updates.check(link!));
  }

  /// This version can wait; the settings still offer it.
  Future<void> updateLater() async {
    updates
      ..later = updates.id
      ..changed();
    await _save();
  }

  Future<void> setView(String value) async {
    view = value;
    notifyListeners();
    await _save();
  }

  Future<void> fold(String key, bool shut) async {
    folded = shut ? {...folded, key} : ({...folded}..remove(key));
    notifyListeners();
    await _save();
  }

  // ——— Groups ———
  Future<void> _arrange(String op, Json input) async {
    final current = link;
    if (current == null || current.state != LinkState.online) throw const LinkException('电脑没有连上，请稍后再试。');
    final result = await current.ask(op, input);
    if (link != current) return;
    layout = result;
    notifyListeners();
  }

  Future<void> saveGroup({Json? group, required String name, required List<String> members}) => _arrange('group-save', {'group': group?['id'], 'revision': group?['revision'] ?? 0, 'name': name, 'members': members});
  Future<void> removeGroup(Json group) => _arrange('group-remove', {'group': group['id'], 'revision': group['revision']});
  Future<void> decideRestart(List<Json> items, String action) => _arrange('restart', {'bootId': items.first['bootId'], 'action': action, 'items': [for (final item in items) {'id': item['id'], 'revision': item['revision']}]});

  /// Shows a new order at once; the computer's answer has the last word.
  Future<void> _reorder(List<Json> groups, Future<void> Function() tell) async {
    layout = {...?layout, 'groups': groups};
    notifyListeners();
    try {
      await tell();
    } on LinkException {
      await _arrange('layout', {}).catchError((_) {});
      rethrow;
    }
  }

  Future<void> orderGroups(List<Json> next) => _reorder(next, () => _arrange('group-order', {'ids': [for (final group in next) group['id']]}));
  Future<void> orderMembers(Json group, List<Json> members) => _reorder([for (final g in groups) g['id'] == group['id'] ? {...g, 'members': members} : g], () => saveGroup(group: group, name: group['name'] as String, members: [for (final m in members) m['address'] as String]));

  void _connect() {
    unawaited(_events?.cancel());
    link?.removeListener(_linkChanged);
    link?.dispose();
    link = null;
    sessions = layout = power = null;
    files = false;
    _island = [];
    _alerts.clear();
    updates.leave();
    final target = computer, token = _token, address = relay;
    _service();
    if (target == null || token == null || address == null) {
      unawaited(phone.cancel());
      return;
    }
    final next = link = makeLink(relay: address, token: token, computer: target, identity: _identity, open: open)..addListener(_linkChanged);
    _events = next.events.listen((event) {
      switch (event['ev']) {
        case 'sessions':
          _mergeList(event);
          notifyListeners();
        case 'layout':
          layout = (event['layout'] as Map).cast();
          notifyListeners();
        case 'shutdown':
          _powerChanged((event['shutdown'] as Map).cast());
        case 'island':
          _island = (event['sessions'] as List).cast();
          _showLive();
        case 'alert':
          _raise(event['alert'] as Json, event['mark'] as String);
        case 'alert-closed':
          if (_alerts[event['address']] == event['n']) unawaited(phone.cancel(event['address'] as String));
      }
    });
    next
      ..resting = !_onScreen && notify
      ..start();
  }

  bool _toldPower = false;
  void _powerChanged(Json next) {
    final result = next['result'] as Json?, news = result != null && result['at'] != (power?['result'] as Json?)?['at'];
    power = next;
    notifyListeners();
    // Who sent the computer to sleep from afar wants to know that it did not go.
    if (!news || _onScreen || !notify) return;
    _toldPower = true;
    unawaited(phone.alert({'kind': 'attention', 'address': 'shutdown', 'session': null, 'title': (next['view'] as Json)['title'], 'text': result['text'], 'at': null}));
  }

  /// Turns the computer off, now or once all work is done, or keeps it on.
  Future<void> shutdown(Json input) async {
    final current = link;
    if (current == null || current.state != LinkState.online) throw const LinkException('电脑没有连上，请稍后再试。');
    final result = await current.ask('shutdown', input);
    if (link != current) return;
    power = result;
    notifyListeners();
  }

  /// The computer sends the rows that changed, and the order if it did. Rows
  /// keep their places while the list is on screen; newcomers come first.
  void _mergeList(Json event) {
    if (event['sessions'] case final List<dynamic> all) {
      sessions = all.cast();
      return;
    }
    final rows = {for (final row in sessions ?? const <Json>[]) row['id']: row};
    for (final row in ((event['set'] as List?) ?? const []).cast<Json>()) {
      rows[row['id']] = row;
    }
    final before = {for (final row in sessions ?? const <Json>[]) row['id']}, there = {...?(event['order'] as List?)};
    final order = there.isEmpty ? rows.keys : [...there.where((id) => !before.contains(id)), ...before.where(there.contains)];
    sessions = [for (final id in order) ?rows[id]];
  }

  // ——— Notifications ———
  void _service() {
    final on = notify && signedIn && computer != null;
    _lastLive = null;
    unawaited(phone.service(on));
    if (on) _showLive();
  }

  void _showLive() {
    final target = computer;
    if (!notify || target == null) return;
    final content = liveNotice(state: link?.state ?? LinkState.connecting, computer: target.name, sessions: _island), text = jsonEncode(content);
    if (text == _lastLive) return;
    _lastLive = text;
    unawaited(phone.live(content));
  }

  void _raise(Json alert, String mark) {
    _mark = mark;
    final address = alert['address'] as String;
    if (_onScreen && attentive && viewing != null && viewing == sessionOf(address)) return unawaited(phone.keepMark(mark));
    _alerts[address] = alert['n'] as int;
    unawaited(phone.alert(alertNotice(alert, mark)));
  }

  /// Tells the computer whether to send alerts, and shows what was missed.
  Future<void> _subscribe() async {
    final current = link;
    if (current == null) return;
    try {
      final result = await current.ask('alerts', {'on': notify, if (notify && _mark != null) 'mark': _mark});
      if (link != current) return;
      if (notify) {
        final mark = result['mark'] as String;
        for (final alert in (result['missed'] as List).cast<Json>()) {
          _raise(alert, mark);
        }
        _mark = mark;
        _island = (result['island'] as List).cast();
        unawaited(phone.keepMark(mark));
        _showLive();
      }
      noticesUnsupported = false;
    } on LinkException {
      noticesUnsupported = notify && current.state == LinkState.online;
    }
    notifyListeners();
  }

  /// Returns whether it is now as wanted; the system may not allow it.
  Future<bool> setNotify(bool on) async {
    askedNotify = true;
    final allowed = !on || await phone.askNotifications();
    notify = updates.runsAway = on && allowed;
    if (!notify) unawaited(phone.cancel());
    await _save();
    _service();
    if (link?.state == LinkState.online) unawaited(_subscribe());
    await refreshPhone();
    return notify == on;
  }

  Future<void> skipNotify() async {
    askedNotify = true;
    notifyListeners();
    await _save();
  }

  Future<void> refreshPhone() async {
    phoneStatus = await phone.status() ?? phoneStatus;
    notifyListeners();
  }

  Future<void> _opened() async {
    final session = await phone.opened();
    if (session == null) return;
    openRequest = session;
    notifyListeners();
  }

  void nowViewing(String? session) {
    viewing = session;
    if (session != null) unawaited(phone.cancel('claude:$session'));
  }

  bool _wasOnline = false;
  void _linkChanged() {
    final current = link;
    if (current == null) return;
    _offline?.cancel();
    if (current.state == LinkState.online) {
      if (!_wasOnline) unawaited(_subscribe());
      if (_onScreen) unawaited(refresh());
      final name = current.computerName, target = computer;
      if (name != null && target != null && name != target.name) {
        computers = [for (final c in computers) c.id == target.id ? c.renamed(name) : c];
        unawaited(_save());
      }
    }
    _wasOnline = current.state == LinkState.online;
    // A short interruption is nobody's business.
    if (!_wasOnline) _offline = Timer(const Duration(seconds: 20), _showLive);
    if (current.state == LinkState.signedOut && _token != null) {
      _token = null;
      unawaited(_save());
      _service();
    }
    notifyListeners();
  }

  Future<void> refresh() async {
    final current = link;
    if (current == null) return;
    current.retryNow();
    if (current.state != LinkState.online) return;
    try {
      final result = await current.ask('sessions', {'differences': true, 'all': true});
      if (link != current) return;
      sessions = (result['sessions'] as List).cast();
      notifyListeners();
      unawaited(updates.check(current));
      final arrangement = await current.ask('layout');
      if (link != current) return;
      layout = arrangement;
      notifyListeners();
      files = (await current.ask('about'))['files'] == true;
      final state = await current.ask('shutdown');
      if (link != current) return;
      power = state;
      notifyListeners();
    } on LinkException {
      // The link reconnects and asks again; or this Plexus does not know groups yet.
    }
  }

  /// A short look at another app changes nothing. After that the connection
  /// waits for alerts only, or ends if this phone wants none.
  void background() {
    _onScreen = false;
    // Long enough for somebody who only looked at another app to be back.
    _away ??= Timer(const Duration(minutes: 3), updates.whileAway);
    _pause ??= Timer(const Duration(seconds: 20), () {
      final current = link;
      onRest?.call();
      if (!notify) return current?.pause();
      current?.resting = true;
      if (current?.state == LinkState.online) unawaited(current!.ask('rest').then((_) {}, onError: (_) {}));
    });
  }

  void foreground() {
    _onScreen = true;
    _pause?.cancel();
    _away?.cancel();
    _pause = _away = null;
    link
      ?..resting = false
      ..start()
      ..retryNow();
    unawaited(refresh());
    unawaited(refreshPhone());
    if (_toldPower) unawaited(phone.cancel('shutdown'));
    _toldPower = false;
    unawaited(updates.returned());
  }

  @override
  void dispose() {
    _pause?.cancel();
    _away?.cancel();
    _offline?.cancel();
    updates.dispose();
    transfers.dispose();
    unawaited(_menu.close());
    unawaited(_events?.cancel());
    link?.dispose();
    super.dispose();
  }
}
