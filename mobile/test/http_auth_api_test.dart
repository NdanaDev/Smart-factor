import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:smart_factor/core/api/api_client.dart';
import 'package:smart_factor/core/roles.dart';
import 'package:smart_factor/features/auth/data/auth_controller.dart';
import 'package:smart_factor/features/auth/data/auth_models.dart';
import 'package:smart_factor/features/auth/data/http_auth_api.dart';
import 'package:smart_factor/features/auth/data/token_store.dart';

const _session = {
  'access_token': 'acc',
  'token_type': 'Bearer',
  'expires_in': 900,
  'refresh_token': 'ref',
  'user': {'id': 'u1', 'role': 'supplier', 'email': 'a@b.co', 'phone': '+260977123456', 'status': 'active'},
  'business': {'tpin': '1000000001', 'name': 'Kafue Demo Supplies Ltd', 'tpin_status': 'verified', 'compliance_status': 'compliant'},
};

void main() {
  group('HttpAuthApi', () {
    late List<http.Request> sent;

    HttpAuthApi apiReturning(int status, Object? body) {
      sent = [];
      return HttpAuthApi(ApiClient(
        baseUrl: 'http://api.test/api/v1/',
        httpClient: MockClient((req) async {
          sent.add(req);
          return http.Response(body == null ? '' : jsonEncode(body), status,
              headers: {'content-type': 'application/json'});
        }),
      ));
    }

    test('login sends the identifier and PIN and parses the session', () async {
      final api = apiReturning(200, _session);
      final session = await api.login('0977 123 456', '4821');
      expect(sent.single.url.toString(), 'http://api.test/api/v1/auth/login');
      expect(jsonDecode(sent.single.body), {'identifier': '0977123456', 'pin': '4821'});
      expect(session.user.role, AppRole.supplier);
      expect(session.business!.name, 'Kafue Demo Supplies Ltd');
      expect(session.refreshToken, 'ref');
    });

    test('sign-up steps send the sign-up token as the bearer', () async {
      final api = apiReturning(202, {'expires_in': 600, 'phone': '+260977123456', 'simulated': true, 'dev_code': '123456'});
      final sent0 = await api.sendPhoneCode('signup-tok', '0977 123 456');
      expect(sent.single.headers['Authorization'], 'Bearer signup-tok');
      expect(sent0.devCode, '123456');
    });

    test('logout posts the refresh token and accepts 204', () async {
      final api = apiReturning(204, null);
      await api.logout('ref');
      expect(sent.single.url.path, '/api/v1/auth/logout');
      expect(jsonDecode(sent.single.body), {'refresh_token': 'ref'});
    });

    test('errors keep the API code, message and details', () async {
      final api = apiReturning(401, {
        'error': {'code': 'CODE_INVALID', 'message': 'That code is not right', 'details': {'attempts_left': 3}}
      });
      await expectLater(
        api.verifyEmail('a@b.co', '000000'),
        throwsA(isA<ApiException>()
            .having((e) => e.code, 'code', 'CODE_INVALID')
            .having((e) => e.status, 'status', 401)
            .having((e) => e.details?['attempts_left'], 'attempts_left', 3)),
      );
    });

    test('no connection becomes a network error', () async {
      final api = HttpAuthApi(ApiClient(
        baseUrl: 'http://api.test',
        httpClient: MockClient((_) async => throw http.ClientException('refused')),
      ));
      await expectLater(api.login('a@b.co', '4821'),
          throwsA(isA<ApiException>().having((e) => e.isNetwork, 'isNetwork', isTrue)));
    });
  });

  // Runs against a real API (api/ on the backend branch) started with AUTH_DEV_CODES=true:
  //   API_BASE_URL=http://localhost:4000/api/v1 flutter test test/http_auth_api_test.dart
  final live = Platform.environment['API_BASE_URL'];
  group('live API', () {
    test('sign up a supplier, sign out, sign in again, sign out', () async {
      final client = ApiClient(baseUrl: live!);
      final store = MemoryTokenStore();
      final auth = AuthController(api: HttpAuthApi(client), store: store);
      final stamp = DateTime.now().millisecondsSinceEpoch;
      final email = 'flutter.$stamp@example.test';
      final phone = '097${(stamp % 10000000).toString().padLeft(7, '0')}';

      final emailSent = await auth.startSignup(email, AppRole.supplier);
      expect(emailSent.devCode, isNotNull, reason: 'start the API with AUTH_DEV_CODES=true');
      expect(await auth.verifyEmail(emailSent.devCode!), SignupStep.phone);

      final smsSent = await auth.sendPhoneCode(phone);
      expect(await auth.verifyPhone(phone, smsSent.devCode!), SignupStep.business);

      // A buyer's TPIN is refused for a supplier.
      expect((await auth.lookupBusiness('1000000002')).roleMatches, isFalse);
      final match = await auth.lookupBusiness('1000000003');
      expect(match.name, 'Ndola Demo Engineering Ltd');
      await auth.confirmBusiness('1000000003');

      await expectLater(auth.choosePin('1234'),
          throwsA(isA<ApiException>().having((e) => e.code, 'code', 'VALIDATION_FAILED')));
      await auth.choosePin('4821');
      await auth.finishSignup();
      expect(auth.session!.user.role, AppRole.supplier);
      expect((await auth.api.me(await auth.accessToken())).business!.tpin, '1000000003');

      final firstRefresh = auth.session!.refreshToken;
      await auth.logout();
      expect(await store.readRefreshToken(), isNull);
      // The server ended that session: its refresh token no longer works.
      await expectLater(auth.api.refresh(firstRefresh),
          throwsA(isA<ApiException>().having((e) => e.code, 'code', 'UNAUTHENTICATED')));

      await expectLater(auth.login(phone, '9999'),
          throwsA(isA<ApiException>().having((e) => e.code, 'code', 'PIN_INVALID')));
      await auth.login(phone, '4821');
      expect(auth.session!.business!.name, 'Ndola Demo Engineering Ltd');

      // Relaunch: the stored refresh token restores the session.
      final relaunched = AuthController(api: HttpAuthApi(client), store: store);
      await relaunched.restore();
      expect(relaunched.status, AuthStatus.signedIn);
      await relaunched.logout();
      client.close();
    });
  }, skip: live == null ? 'Set API_BASE_URL to run against a live API' : false);
}
