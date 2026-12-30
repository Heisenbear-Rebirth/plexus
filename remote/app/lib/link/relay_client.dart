import 'dart:async';
import 'dart:convert';
import 'dart:io';

/// The relay's HTTP API. Passwords are sent only over https, except to a
/// loopback address used for development.
class RelayClient {
  RelayClient(this.baseUrl, {HttpClient? httpClient})
      : _http = (httpClient ?? HttpClient())..connectionTimeout = const Duration(seconds: 15);

  final Uri baseUrl;
  final HttpClient _http;

  Future<LoginResult> login(String username, String password) async {
    _requireSecureTransport();
    final body = await _send('POST', '/api/login', {'username': username, 'password': password});
    return LoginResult(
      token: body['token'] as String,
      username: body['username'] as String,
      expiresAt: DateTime.parse(body['expiresAt'] as String),
    );
  }

  Future<void> logout(String token) async {
    await _send('POST', '/api/logout', const {}, token);
  }

  /// The current password proves that it is the owner. The relay keeps only a
  /// digest of the new one; nothing is stored here.
  Future<void> changePassword(String token, {required String current, required String next, required bool signOutOthers}) async {
    _requireSecureTransport();
    await _send('POST', '/api/password', {'current': current, 'next': next, 'signOutOthers': signOutOthers}, token);
  }

  void _requireSecureTransport() {
    final loopback = baseUrl.host == 'localhost' || baseUrl.host == '127.0.0.1';
    if (baseUrl.scheme != 'https' && !(loopback && baseUrl.scheme == 'http')) {
      throw const RelayException('中继地址必须使用 https。');
    }
  }

  Future<Map<String, dynamic>> _send(String method, String path, Map<String, dynamic>? json, [String? token]) async {
    try {
      return await _request(method, path, json, token);
    } on RelayException {
      rethrow;
    } on HandshakeException {
      throw const RelayException('服务器的证书无法验证，没有发送密码。');
    } catch (_) {
      throw const RelayException('连不上服务器，请检查地址和网络。');
    }
  }

  Future<Map<String, dynamic>> _request(String method, String path, Map<String, dynamic>? json, String? token) async {
    final request = await _http.openUrl(method, baseUrl.resolve(path));
    request.followRedirects = false;
    request.headers.contentType = ContentType.json;
    if (token != null) request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
    if (json != null) request.write(jsonEncode(json));
    final response = await request.close().timeout(const Duration(seconds: 20));
    final text = await utf8.decodeStream(response);
    final decoded = text.isEmpty ? <String, dynamic>{} : jsonDecode(text) as Map<String, dynamic>;
    if (response.statusCode >= 300) {
      throw RelayException(decoded['error'] as String? ?? '请求失败（${response.statusCode}）。', statusCode: response.statusCode);
    }
    return decoded;
  }
}

class LoginResult {
  const LoginResult({required this.token, required this.username, required this.expiresAt});
  final String token;
  final String username;
  final DateTime expiresAt;
}

class RelayException implements Exception {
  const RelayException(this.message, {this.statusCode});
  final String message;
  final int? statusCode;

  @override
  String toString() => message;
}
