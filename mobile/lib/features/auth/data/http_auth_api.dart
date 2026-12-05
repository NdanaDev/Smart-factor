import '../../../core/api/api_client.dart';
import '../../../core/roles.dart';
import 'auth_api.dart';
import 'auth_models.dart';

/// [AuthApi] against the real Smart-Factor API.
class HttpAuthApi implements AuthApi {
  HttpAuthApi(this._client, {DateTime Function()? clock}) : _now = clock ?? DateTime.now;

  final ApiClient _client;
  final DateTime Function() _now;

  /// The API accepts `0977123456` or `+260977123456`; spaces typed by the user are dropped.
  static String cleanPhone(String phone) => phone.replaceAll(RegExp(r'[\s-]'), '');

  @override
  Future<CodeSent> sendEmailCode(String email, AppRole role) async => CodeSent.fromJson(
      await _client.post('/auth/email-code', body: {'email': email.trim(), 'role': role.apiValue}));

  @override
  Future<EmailVerified> verifyEmail(String email, String code) async => EmailVerified.fromJson(
      await _client.post('/auth/verify-email', body: {'email': email.trim(), 'code': code}));

  @override
  Future<CodeSent> sendPhoneCode(String signupToken, String phone) async => CodeSent.fromJson(
      await _client.post('/auth/phone-code', bearer: signupToken, body: {'phone': cleanPhone(phone)}));

  @override
  Future<SignupStep> verifyPhone(String signupToken, String phone, String code) async {
    final r = await _client.post('/auth/verify-phone',
        bearer: signupToken, body: {'phone': cleanPhone(phone), 'code': code});
    return SignupStep.fromApi(r['next_step'] as String);
  }

  @override
  Future<TaxpayerMatch> lookupBusiness(String signupToken, String tpin) async => TaxpayerMatch.fromJson(
      await _client.post('/auth/business', bearer: signupToken, body: {'tpin': tpin.trim()}));

  @override
  Future<Business> confirmBusiness(String signupToken, String tpin) async {
    final r = await _client.post('/auth/business/confirm', bearer: signupToken, body: {'tpin': tpin.trim()});
    return Business.fromJson(r['business'] as Map<String, dynamic>);
  }

  @override
  Future<Session> setPin(String signupToken, String pin) async =>
      Session.fromJson(await _client.post('/auth/pin', bearer: signupToken, body: {'pin': pin}), now: _now());

  @override
  Future<Session> login(String identifier, String pin) async {
    final id = identifier.contains('@') ? identifier.trim() : cleanPhone(identifier);
    return Session.fromJson(await _client.post('/auth/login', body: {'identifier': id, 'pin': pin}), now: _now());
  }

  @override
  Future<Session> refresh(String refreshToken) async =>
      Session.fromJson(await _client.post('/auth/refresh', body: {'refresh_token': refreshToken}), now: _now());

  @override
  Future<void> logout(String refreshToken) => _client.post('/auth/logout', body: {'refresh_token': refreshToken});

  @override
  Future<Profile> me(String accessToken) async => Profile.fromJson(await _client.get('/me', bearer: accessToken));
}
