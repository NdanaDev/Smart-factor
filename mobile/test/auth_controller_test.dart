import 'package:flutter_test/flutter_test.dart';
import 'package:smart_factor/core/api/api_client.dart';
import 'package:smart_factor/core/roles.dart';
import 'package:smart_factor/features/auth/data/auth_controller.dart';
import 'package:smart_factor/features/auth/data/auth_models.dart';
import 'package:smart_factor/features/auth/data/mock_auth_api.dart';
import 'package:smart_factor/features/auth/data/token_store.dart';

Matcher apiError(String code) => throwsA(isA<ApiException>().having((e) => e.code, 'code', code));

void main() {
  late MockAuthApi api;
  late MemoryTokenStore store;
  late AuthController auth;

  setUp(() {
    api = MockAuthApi();
    store = MemoryTokenStore();
    auth = AuthController(api: api, store: store);
  });

  Future<void> signUpSupplier({String email = 'mwila@kafuedemo.co.zm', String pin = '4821'}) async {
    await auth.startSignup(email, AppRole.supplier);
    expect(await auth.verifyEmail(api.devCode), SignupStep.phone);
    await auth.sendPhoneCode('0977 123 456');
    expect(await auth.verifyPhone('0977 123 456', api.devCode), SignupStep.business);
    final match = await auth.lookupBusiness('1000000001');
    expect(match.name, 'Kafue Demo Supplies Ltd');
    await auth.confirmBusiness('1000000001');
    await auth.choosePin(pin);
    await auth.finishSignup();
  }

  test('starts signed out when nothing is stored', () async {
    await auth.restore();
    expect(auth.status, AuthStatus.signedOut);
  });

  test('a supplier signs up: email, phone, TPIN, PIN, then is signed in', () async {
    await signUpSupplier();
    expect(auth.status, AuthStatus.signedIn);
    expect(auth.session!.user.role, AppRole.supplier);
    expect(auth.session!.business!.name, 'Kafue Demo Supplies Ltd');
    expect(auth.session!.business!.isVerified, isTrue);
    expect(await store.readRefreshToken(), auth.session!.refreshToken);
    expect(auth.signup, isNull);
  });

  test('the session is held back until the done screen continues', () async {
    await auth.startSignup('a@b.co', AppRole.supplier);
    await auth.verifyEmail(api.devCode);
    await auth.sendPhoneCode('0977000001');
    await auth.verifyPhone('0977000001', api.devCode);
    await auth.confirmBusiness('1000000003');
    await auth.choosePin('4821');
    expect(auth.status, isNot(AuthStatus.signedIn));
    await auth.finishSignup();
    expect(auth.status, AuthStatus.signedIn);
  });

  test('a seeded admin goes straight from the email code to the PIN', () async {
    await auth.startSignup('zamtel.admin@smart-factor.test', AppRole.supplier);
    expect(await auth.verifyEmail(api.devCode), SignupStep.pin);
    expect(auth.signup!.role, AppRole.zamtelAdmin);
    await auth.choosePin('7395');
    await auth.finishSignup();
    expect(auth.session!.user.role, AppRole.zamtelAdmin);
    expect(auth.session!.business, isNull);
  });

  test('refuses a weak PIN', () async {
    await auth.startSignup('zra.admin@smart-factor.test', AppRole.supplier);
    await auth.verifyEmail(api.devCode);
    await expectLater(auth.choosePin('1234'), apiError('VALIDATION_FAILED'));
    await expectLater(auth.choosePin('0000'), apiError('VALIDATION_FAILED'));
    await expectLater(auth.choosePin('9876'), apiError('VALIDATION_FAILED'));
  });

  test('refuses a TPIN registered to the other role', () async {
    await auth.startSignup('x@y.co', AppRole.supplier);
    await auth.verifyEmail(api.devCode);
    await auth.sendPhoneCode('0977000002');
    await auth.verifyPhone('0977000002', api.devCode);
    final match = await auth.lookupBusiness('1000000002'); // a buyer
    expect(match.roleMatches, isFalse);
    await expectLater(auth.confirmBusiness('1000000002'), apiError('ROLE_MISMATCH'));
  });

  test('wrong email code is refused', () async {
    await auth.startSignup('x@y.co', AppRole.supplier);
    await expectLater(auth.verifyEmail('000000'), apiError('CODE_INVALID'));
  });

  test('signs in with phone or email and the PIN', () async {
    await signUpSupplier();
    await auth.logout();

    await auth.login('0977 123 456', '4821');
    expect(auth.session!.user.email, 'mwila@kafuedemo.co.zm');
    await auth.logout();

    await auth.login('Mwila@KafueDemo.co.zm', '4821');
    expect(auth.status, AuthStatus.signedIn);
  });

  test('a wrong PIN does not sign in', () async {
    await signUpSupplier();
    await auth.logout();
    await expectLater(auth.login('mwila@kafuedemo.co.zm', '9999'), apiError('PIN_INVALID'));
    expect(auth.status, AuthStatus.signedOut);
  });

  test('sign out ends the server session and forgets the token', () async {
    await signUpSupplier();
    expect(api.liveSessions, 1);
    await auth.logout();
    expect(auth.status, AuthStatus.signedOut);
    expect(auth.session, isNull);
    expect(await store.readRefreshToken(), isNull);
    expect(api.liveSessions, 0);
  });

  test('restores the session from the stored refresh token on launch', () async {
    await signUpSupplier();
    final relaunched = AuthController(api: api, store: store);
    await relaunched.restore();
    expect(relaunched.status, AuthStatus.signedIn);
    expect(relaunched.session!.business!.tpin, '1000000001');
    // Rotation: the stored token is the new one, and the old one is gone.
    expect(await store.readRefreshToken(), relaunched.session!.refreshToken);
    expect(api.liveSessions, 1);
  });

  test('a stale stored token is cleared and shows sign-in', () async {
    await store.saveRefreshToken('refresh-not-known');
    await auth.restore();
    expect(auth.status, AuthStatus.signedOut);
    expect(await store.readRefreshToken(), isNull);
  });
}
