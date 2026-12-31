import 'link/computer_link.dart';
import 'session_model.dart';

// The words of the island on the computer (public/island-state.mjs).
const Map<String, String> _clients = {'claude': 'Claude', 'codex': 'Codex', 'opencode': 'OpenCode', 'grok': 'Grok Build', 'antigravity': 'Antigravity', 'desktop': 'Claude 桌面'};
const Map<String, String> _states = {'attention': '等你确认', 'maintaining': '整理上下文', 'running': '工作中', 'quota': '等待额度', 'paused': '已暂停', 'idle': '空闲'};

/// The id of a session this app can open; only Claude sessions can be.
String? sessionOf(String address) => address.startsWith('claude:') ? address.substring(7) : null;

String _two(int n) => '$n'.padLeft(2, '0');

String _join(List<String?> parts) => parts.nonNulls.where((p) => p.isNotEmpty).join(' · ');

/// One of the moments the island opens up for, as a notification.
Map<String, Object?> alertNotice(Json alert, String mark) {
  final address = alert['address'] as String, client = _clients[alert['client']];
  final (text, badge) = switch (alert['kind']) {
    'attention' => ('等你确认或回答', '需要你'),
    'done' => ('这一轮已完成', '✓ 完成'),
    'maintaining' => ('开始整理上下文', '整理中'),
    _ => ('给“${(alert['to'] as Map?)?['name'] ?? '另一个会话'}”发了一条消息', '→ 发信'),
  };
  return {
    'kind': alert['kind'], 'address': address, 'session': sessionOf(address), 'title': alert['name'],
    // The computer says it in the island's own words; before 0.13 it did not.
    'text': alert['text'] ?? _join([client, text]), 'chip': badge,
    'percent': alert['percent'], 'level': alert['level'], 'at': DateTime.tryParse(alert['at'] as String? ?? '')?.millisecondsSinceEpoch, 'mark': mark,
  };
}

/// What the lasting notification says: the same as the island on the computer.
/// Closed, up to three rings of sessions that wait for the user or work, and how
/// many there are; open, a row per session in the island's order. `active` while
/// there are sessions to show; only then does Android keep it on top and in the
/// status bar.
Map<String, Object?> liveNotice({required LinkState state, required String computer, required List<Json> sessions}) {
  Map<String, Object?> plain(String title, String text) => {'active': false, 'going': false, 'attention': false, 'title': title, 'text': text};
  if (state != LinkState.online) return plain(state == LinkState.computerOffline ? '“$computer”不在线' : '正在连接“$computer”', '连上后继续接收通知');
  if (sessions.isEmpty) return plain('已连接“$computer”', '没有正在进行的会话');

  List<Json> having(Set<String> states) => [for (final row in sessions) if (states.contains(row['state'])) row];
  final attention = having({'attention'}), working = having({'running', 'maintaining'}), idle = having({'idle'}).length;
  final picked = [...attention, ...working].take(3).toSet(), leading = attention.isNotEmpty ? attention : working;
  // Below the name, as on the island. A notification stays as it is, so it has the time instead of how long ago that was.
  String about(Json row) {
    final at = DateTime.tryParse(row['at'] as String? ?? '')?.toLocal();
    return _join([
      _clients[row['client']] ?? row['client'] as String?,
      row['detail'] as String? ?? (at != null ? '${_two(at.hour)}:${_two(at.minute)}' : row['percent'] != null ? '上下文 ${row['percent']}%' : row['state'] == 'running' ? '正在回复' : null),
    ]);
  }
  final counts = _join([if (attention.isNotEmpty) '${attention.length} ${_states['attention']}', if (working.isNotEmpty) '${working.length} ${_states['running']}', if (idle > 0) '$idle ${_states['idle']}']);
  final alone = sessions.length == 1 ? sessions.single : null;
  return {
    'active': true, 'going': leading.isNotEmpty, 'attention': attention.isNotEmpty,
    'session': leading.length == 1 ? sessionOf(leading.single['address'] as String) : alone == null ? null : sessionOf(alone['address'] as String),
    'chip': attention.isNotEmpty ? '${attention.length} 个等你确认' : working.isNotEmpty ? '${working.length} 个工作中' : idle > 0 ? '$idle 个空闲' : 'Plexus',
    'rings': [for (final row in sessions) if (picked.contains(row)) {'percent': row['percent'], 'level': row['level'] ?? 'normal', 'state': row['state']}],
    // One session has the card to itself; more are counted, with a row for each below.
    'title': alone != null ? alone['name'] : counts.isEmpty ? 'Plexus' : counts,
    'text': alone != null ? _join([about(alone), _states[alone['state']]]) : [for (final row in leading.isEmpty ? sessions : leading) row['name']].join('、'),
    'counts': counts,
    'rows': [for (final row in sessions) {
      'address': row['address'], 'session': sessionOf(row['address'] as String), 'name': row['name'], 'percent': row['percent'], 'level': row['level'] ?? 'normal', 'state': row['state'], 'word': _states[row['state']],
      'about': about(row), 'client': _clients[row['client']] ?? row['client'], 'at': DateTime.tryParse(row['at'] as String? ?? '')?.millisecondsSinceEpoch,
    }],
  };
}
