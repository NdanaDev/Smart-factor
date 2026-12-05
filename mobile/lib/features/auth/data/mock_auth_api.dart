import 'dart:math';

import '../../../core/api/api_client.dart';
import '../../../core/roles.dart';
import 'auth_api.dart';
import 'auth_models.dart';

/// In-memory [AuthApi] for tests and for running the app without the backend
/// (`--dart-define=USE_MOCK_AUTH=true`). Follows the same rules and error codes
/// as the real API, with the sample TPINs of the mock ZRA VSDC.
/// Every code is [devCode], and it is returned like the API's AUTH_DEV_CODES mode.
class MockAuthApi implements AuthApi {
  MockAuthApi({this.devCode = '123456'}) {
    for (final email in ['zamtel.admin@smart-factor.test', 'zra.admin@smart-factor.test']) {
      final role = email.startsWith('zamtel') ? AppRole.zamtelAdmin : AppRole.zraAdmin;
      _users[email] = _User(email: email, role: role);
    }
  }

  final String devCode;

  /// mock-services/vsdc/src/data/taxpayers.json
  static const taxpayers = {
    '1000000001': ('Kafue Demo Supplies Ltd', AppRole.supplier, true),
    '1000000002': ('Lusaka Demo Holdings Plc', AppRole.buyer, true),
    '1000000003': ('Ndola Demo Engineering Ltd', AppRole.supplier, true),
    '1000000004': ('Kitwe Demo Mining Services Ltd', AppRole.buyer, true),
    '1000000009': ('Kabwe Demo Traders Ltd', AppRole.buyer, false),
  };

  final Map<String, _User> _users = {};
  final Map<String, _User> _signupTokens = {};
  final Map<String, _User> _refreshTokens = {};
  final Map<String, _User> _accessTokens = {};
  final _random = Random();

  // ------------------------------------------------------------------ sign-up
  @override
  Future<CodeSent> sendEmailCode(String email, AppRole role) async {
    final key = email.trim().toLowerCase();
    if (!RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$').hasMatch(key)) {
      throw _error(400, 'VALIDATION_FAILED', 'Enter a valid email address');
    }
    final user = _users[key];
    if (user != null && user.active) {
      throw _error(409, 'ACCOUNT_EXISTS', 'This email already has an account. Sign in instead');
    }
    if (user == null) {
      _users[key] = _User(email: key, role: role);
    } else if (!user.role.isAdmin) {
      user.role = role;
    }
    _users[key]!.emailCodeSent = true;
    return CodeSent(expiresIn: 600, devCode: devCode);
  }

  @override
  Future<EmailVerified> verifyEmail(String email, String code) async {
    final user = _users[email.trim().toLowerCase()];
    if (user == null || user.active || !user.emailCodeSent || code != devCode) {
      throw _error(401, 'CODE_INVALID', 'That code is not right');
    }
    user.emailVerified = true;
    final token = _token('signup');
    _signupTokens[token] = user;
    return EmailVerified(signupToken: token, role: user.role, nextStep: _next(user));
  }

  @override
  Future<CodeSent> sendPhoneCode(String signupToken, String phone) async {
    final user = _signup(signupToken);
    final normalized = _phone(phone);
    if (_users.values.any((u) => u != user && u.phone == normalized)) {
      throw _error(409, 'PHONE_IN_USE', 'This phone number is already used by another account');
    }
    user.pendingPhone = normalized;
    return CodeSent(expiresIn: 600, devCode: devCode, phone: normalized);
  }

  @override
  Future<SignupStep> verifyPhone(String signupToken, String phone, String code) async {
    final user = _signup(signupToken);
    if (user.pendingPhone != _phone(phone) || code != devCode) {
      throw _error(401, 'CODE_INVALID', 'That code is not right', {'attempts_left': 4});
    }
    user.phone = user.pendingPhone;
    return SignupStep.business;
  }

  @override
  Future<TaxpayerMatch> lookupBusiness(String signupToken, String tpin) async {
    final user = _signup(signupToken);
    final t = _taxpayer(tpin);
    return TaxpayerMatch(
      tpin: tpin, name: t.$1, compliant: t.$3, roleMatches: t.$2 == user.role, registeredAs: t.$2.apiValue);
  }

  @override
  Future<Business> confirmBusiness(String signupToken, String tpin) async {
    final user = _signup(signupToken);
    final t = _taxpayer(tpin);
    if (t.$2 != user.role) {
      throw _error(409, 'ROLE_MISMATCH',
          'ZRA has this TPIN as a ${t.$2.apiValue}, but you are signing up as a ${user.role.apiValue}');
    }
    user.business = Business(
      tpin: tpin,
      name: t.$1,
      tpinStatus: t.$3 ? 'verified' : 'pending_review',
      complianceStatus: t.$3 ? 'compliant' : 'non_compliant',
    );
    return user.business!;
  }

  @override
  Future<Session> setPin(String signupToken, String pin) async {
    final user = _signup(signupToken);
    if (_next(user) != SignupStep.pin) {
      throw _error(409, 'SIGNUP_STEP_OUT_OF_ORDER', 'Finish the earlier sign-up step first',
          {'next_step': _next(user).apiValue});
    }
    if (_isWeak(pin)) {
      throw _error(400, 'VALIDATION_FAILED', 'Choose a PIN that is harder to guess (not 1234, 0000 and the like)');
    }
    user
      ..pin = pin
      ..active = true;
    _signupTokens.remove(signupToken);
    return _session(user);
  }

  // ------------------------------------------------------------------ sign-in
  @override
  Future<Session> login(String identifier, String pin) async {
    final id = identifier.trim().toLowerCase();
    final user = id.contains('@')
        ? _users[id]
        : _users.values.where((u) => u.phone != null && u.phone == _tryPhone(id)).firstOrNull;
    if (user == null || !user.active || user.pin != pin) {
      throw _error(401, 'PIN_INVALID', 'The phone number, email or PIN is wrong');
    }
    return _session(user);
  }

  @override
  Future<Session> refresh(String refreshToken) async {
    final user = _refreshTokens.remove(refreshToken);
    if (user == null) throw _error(401, 'UNAUTHENTICATED', 'Sign in again');
    return _session(user);
  }

  @override
  Future<void> logout(String refreshToken) async => _refreshTokens.remove(refreshToken);

  @override
  Future<Profile> me(String accessToken) async {
    final user = _accessTokens[accessToken];
    if (user == null) throw _error(401, 'UNAUTHENTICATED', 'Sign in again');
    return _profile(user);
  }

  /// Refresh tokens the server still accepts. For tests.
  int get liveSessions => _refreshTokens.length;

  // ------------------------------------------------------------------ helpers
  _User _signup(String token) {
    final user = _signupTokens[token];
    if (user == null) throw _error(401, 'SIGNUP_EXPIRED', 'Start sign-up again: verify your email first');
    return user;
  }

  SignupStep _next(_User u) {
    if (!u.emailVerified) return SignupStep.verifyEmail;
    if (u.role.isAdmin) return SignupStep.pin;
    if (u.phone == null) return SignupStep.phone;
    if (u.business == null) return SignupStep.business;
    return SignupStep.pin;
  }

  (String, AppRole, bool) _taxpayer(String tpin) {
    if (!RegExp(r'^\d{10}$').hasMatch(tpin.trim())) {
      throw _error(400, 'VALIDATION_FAILED', 'The TPIN is 10 digits');
    }
    final t = taxpayers[tpin.trim()];
    if (t == null) throw _error(404, 'TAXPAYER_NOT_FOUND', 'ZRA has no taxpayer with that TPIN');
    return t;
  }

  /// Same rule as normalizePhone in api/src/lib/secrets.js.
  String? _tryPhone(String raw) {
    final m = RegExp(r'^(?:\+?260|0)([79]\d{8})$').firstMatch(raw.replaceAll(RegExp(r'[\s()-]'), ''));
    return m == null ? null : '+260${m.group(1)}';
  }

  String _phone(String raw) =>
      _tryPhone(raw) ?? (throw _error(400, 'VALIDATION_FAILED', 'Enter a Zambian mobile number, like 0977123456'));

  /// Same rule as isWeakPin in api/src/lib/secrets.js: all the same digit, or a straight run up or down.
  static bool _isWeak(String pin) {
    if (!RegExp(r'^\d{4}$').hasMatch(pin)) return true;
    final d = pin.codeUnits;
    final steps = [for (var i = 1; i < d.length; i++) d[i] - d[i - 1]];
    return steps.every((s) => s == 0) || steps.every((s) => s == 1) || steps.every((s) => s == -1);
  }

  Session _session(_User user) {
    final access = _token('access');
    final refresh = _token('refresh');
    _accessTokens[access] = user;
    _refreshTokens[refresh] = user;
    return Session(
      accessToken: access,
      refreshToken: refresh,
      accessExpiresAt: DateTime.now().add(const Duration(minutes: 15)),
      profile: _profile(user),
    );
  }

  Profile _profile(_User u) => Profile(
        user: SessionUser(id: 'mock-${u.email}', role: u.role, email: u.email, phone: u.phone, status: 'active'),
        business: u.business,
      );

  String _token(String kind) => '$kind-${List.generate(24, (_) => _random.nextInt(16).toRadixString(16)).join()}';

  static ApiException _error(int status, String code, String message, [Map<String, dynamic>? details]) =>
      ApiException(status: status, code: code, message: message, details: details);
}

class _User {
  _User({required this.email, required this.role});

  final String email;
  AppRole role;
  bool emailCodeSent = false;
  bool emailVerified = false;
  String? pendingPhone;
  String? phone;
  Business? business;
  String? pin;
  bool active = false;
}
