import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:plexus_remote/app_state.dart';
import 'package:plexus_remote/link/computer_link.dart';
import 'package:plexus_remote/link/noise.dart';
import 'package:plexus_remote/link/pairing.dart';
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

  static Json get baseStatus => {
    'mode': 'live', 'busy': false, 'canAct': true, 'turnStartedAt': null, 'thinking': null, 'compacting': false, 'retry': null, 'limit': null, 'backgroundTasks': 0, 'model': 'claude-opus-5-6', 'modelName': 'Opus 5.6', 'effort': 'high',
    'efforts': ['low', 'medium', 'high', 'xhigh', 'max'], 'models': [{'value': 'default', 'name': 'Default (recommended)', 'description': 'Opus 5.6', 'current': true}, {'value': 'sonnet', 'name': 'Sonnet 5.6', 'description': 'Everyday tasks', 'current': false}],
    'permissionMode': 'default', 'autoMode': true, 'context': {'used': 156000, 'percent': 67.0, 'window': 266000, 'windowPercent': 58.6}, 'cache': {'ttl': 3600000, 'from': DateTime.now().millisecondsSinceEpoch - 1000000, 'tokens': 156000},
    'queue': <Json>[], 'queueActions': true, 'permissions': <Json>[], 'autoCompact': true, 'cycle': null, 'waitingMessages': 0, 'connected': true,
  };

  @override
  void start() {}
  @override
  void retryNow() {}
  @override
  void pause() {}

  void patch(Json change) => deliver({'ev': 'view', 'session': sessionId, ...change});
  void set(Json change) => patch({'status': status = {...status, ...change}});
  Json lastAct() => calls.lastWhere((c) => c.$1 == 'act').$2;

  @override
  Future<Json> ask(String op, [Map<String, Object?> input = const {}]) async {
    calls.add((op, input));
    if (failure != null && op == 'act') throw failure!;
    return switch (op) {
      'open' => {'items': items, 'cursor': null, 'status': status, 'now': DateTime.now().millisecondsSinceEpoch},
      'commands' => {'commands': [{'name': 'compact', 'description': 'Free up context', 'hint': ''}, {'name': 'review', 'description': 'Review the changes', 'hint': ''}]},
      'detail' => {'in': 'npm test', 'out': List.generate(24, (i) => 'line $i').join('\n')},
      _ => <String, dynamic>{},
    };
  }
}

Json session(String name, String state, {String folder = 'api', num? percent, int minutes = 3}) => {'id': name == 'main' ? sessionId : '$name-id', 'name': name, 'folder': folder, 'state': state, 'percent': percent, 'updatedAt': DateTime.now().subtract(Duration(minutes: minutes)).toUtc().toIso8601String(), 'maintaining': false};
