import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/material.dart';

import 'package:plexus_remote/main.dart';
import 'package:plexus_remote/relay_client.dart';

// Answers login requests without a network.
class FakeRelay extends RelayClient {
  FakeRelay(super.baseUrl, this.answer);

  final Future<LoginResult> Function(String username, String password) answer;

  @override
  Future<LoginResult> login(String username, String password) => answer(username, password);

  @override
  Future<void> logout(String token) async {}
}

void main() {
  test('a password is never sent over plain http to a remote host', () async {
    final client = RelayClient(Uri.parse('http://relay.example.com'));
    await expectLater(client.login('alice', 'correct horse 42!'), throwsA(isA<RelayException>()));
  });

  testWidgets('a wrong password shows the relay’s one message', (tester) async {
    await tester.pumpWidget(PlexusRemoteApp(
      clientFactory: (uri) => FakeRelay(uri, (_, _) async => throw const RelayException('用户名或密码错误。', statusCode: 401)),
    ));
    await tester.enterText(find.byKey(const Key('relay')), 'https://relay.example.com');
    await tester.enterText(find.byKey(const Key('username')), 'alice');
    await tester.enterText(find.byKey(const Key('password')), 'wrong password 1');
    await tester.tap(find.byKey(const Key('login')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('error')), findsOneWidget);
    expect(find.text('用户名或密码错误。'), findsOneWidget);
    expect(find.byKey(const Key('signed-in')), findsNothing);
  });

  testWidgets('a successful login shows the account and can sign out', (tester) async {
    await tester.pumpWidget(PlexusRemoteApp(
      clientFactory: (uri) => FakeRelay(uri, (username, _) async => LoginResult(
        token: 'token-not-shown',
        username: username,
        expiresAt: DateTime.utc(2027, 1, 31),
      )),
    ));
    await tester.enterText(find.byKey(const Key('relay')), 'https://relay.example.com');
    await tester.enterText(find.byKey(const Key('username')), 'Alice');
    await tester.enterText(find.byKey(const Key('password')), 'correct horse 42!');
    await tester.tap(find.byKey(const Key('login')));
    await tester.pumpAndSettle();

    expect(find.text('已登录：alice'), findsOneWidget);
    await tester.tap(find.byKey(const Key('logout')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('login')), findsOneWidget);
  });

  testWidgets('an address without a scheme is rejected before anything is sent', (tester) async {
    var called = false;
    await tester.pumpWidget(PlexusRemoteApp(
      clientFactory: (uri) => FakeRelay(uri, (_, _) async { called = true; throw const RelayException('不应发生'); }),
    ));
    await tester.enterText(find.byKey(const Key('relay')), 'plexus.example.com');
    await tester.enterText(find.byKey(const Key('username')), 'alice');
    await tester.enterText(find.byKey(const Key('password')), 'correct horse 42!');
    await tester.tap(find.byKey(const Key('login')));
    await tester.pumpAndSettle();

    expect(called, isFalse);
    expect(find.textContaining('完整地址'), findsOneWidget);
  });
}
