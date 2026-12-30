import 'link/computer_link.dart';
import 'session_model.dart';

const Map<String, String> _clients = {'claude': 'Claude', 'codex': 'Codex', 'opencode': 'OpenCode', 'grok': 'Grok Build', 'antigravity': 'Antigravity', 'desktop': 'Claude 桌面'};
const Map<String, String> _states = {'attention': '等你处理', 'maintaining': '整理上下文', 'running': '工作中', 'quota': '等待额度', 'paused': '已暂停', 'idle': '空闲'};

/// The id of a session this app can open; only Claude sessions can be.
String? sessionOf(String address) => address.startsWith('claude:') ? address.substring(7) : null;

/// One of the moments the island opens up for, as a notification.
Map<String, Object?> alertNotice(Json alert, String mark) {
  final address = alert['address'] as String, client = _clients[alert['client']];
  final text = switch (alert['kind']) {
    'attention' => '等你确认或回答',
    'done' => '这一轮已完成',
    'maintaining' => '开始整理上下文',
    _ => '给“${(alert['to'] as Map?)?['name'] ?? '另一个会话'}”发了一条消息',
  };
  return {
    'kind': alert['kind'], 'address': address, 'session': sessionOf(address), 'title': alert['name'], 'text': client == null ? text : '$client · $text',
    'at': DateTime.tryParse(alert['at'] as String? ?? '')?.millisecondsSinceEpoch, 'mark': mark,
  };
}

/// What the lasting notification says: the island's rows, those that need the
/// user first. `active` while something is going on; only then does Android
/// keep it on top and in the status bar.
Map<String, Object?> liveNotice({required LinkState state, required String computer, required List<Json> sessions}) {
  if (state != LinkState.online) {
    final offline = state == LinkState.computerOffline;
    return {'active': false, 'attention': false, 'title': offline ? '“$computer”不在线' : '正在连接“$computer”', 'text': '连上后继续接收通知'};
  }
  List<Json> having(String s) => [for (final row in sessions) if (row['state'] == s) row];
  final attention = having('attention'), maintaining = having('maintaining'), running = having('running');
  final leading = attention.isNotEmpty ? attention : [...maintaining, ...running], idle = having('idle').length;
  if (leading.isEmpty) return {'active': false, 'attention': false, 'title': '已连接“$computer”', 'text': '没有会话在工作'};

  String line(Json row) => [row['name'], _states[row['state']], if (row['percent'] != null) '${row['percent']}%'].join(' · ');
  final lead = leading.first, one = leading.length == 1, shown = sessions.where((row) => row['state'] != 'idle').toList();
  final lines = [for (final row in shown.take(6)) line(row), if (shown.length > 6) '还有 ${shown.length - 6} 个', if (idle > 0) '$idle 个空闲'];
  return {
    'active': true, 'attention': attention.isNotEmpty, 'session': one ? sessionOf(lead['address'] as String) : null, 'percent': lead['percent'],
    'title': one ? '${lead['name']} · ${_states[lead['state']]}' : '${leading.length} 个会话${attention.isNotEmpty ? '等你处理' : '在工作'}',
    'text': shown.length > 1 ? [for (final row in shown) row['name']].join('、') : attention.isNotEmpty ? '等你确认或回答' : lead['percent'] == null ? _clients[lead['client']] : '上下文已用 ${lead['percent']}%',
    'lines': lines,
    'chip': attention.isNotEmpty ? '需要你' : running.isEmpty ? '整理中' : running.length == 1 ? '工作中' : '${running.length} 工作中',
  };
}
