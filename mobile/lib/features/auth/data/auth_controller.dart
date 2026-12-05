import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

import '../../../core/api/api_client.dart';
import '../../../core/roles.dart';
import 'auth_api.dart';
import 'auth_models.dart';
import 'token_store.dart';

enum AuthStatus { restoring, signedOut, signedIn }

/// Owns the signed-in session and the sign-up in progress.
/// The app root listens to it: signed in shows the role's home, signed out shows sign-up/login.
class AuthController extends ChangeNotifier {
  AuthController({required this.api, required this.store, DateTime Function()? clock})
      : _now = clock ?? DateTime.now;

  final AuthApi api;
  final TokenStore store;
  final DateTime Function() _now;

  AuthStatus _status = AuthStatus.restoring;
  Session? _session;

  AuthStatus get status => _status;
  Session? get session => _session;

  /// The sign-up in progress (between the email code and the PIN).
  SignupDraft? signup;

  /// On launch: swap a stored refresh token for a new session, or show sign-in.
  Future<void> restore() async {
    final token = await store.readRefreshToken();
    if (token == null) return _signOutLocally();
    try {
      await _signIn(await api.refresh(token));
    } on ApiException catch (e) {
      // Offline: keep the token for next time, but there is no session to show.
      if (!e.isNetwork) await store.clear();
      _signOutLocally();
    }
  }

  // ---------------------------------------------------------------- sign-up
  Future<CodeSent> startSignup(String email, AppRole role) async {
    final sent = await api.sendEmailCode(email, role);
    signup = SignupDraft(email: email.trim(), role: role);
    return sent;
  }

  Future<SignupStep> verifyEmail(String code) async {
    final draft = _draft;
    final r = await api.verifyEmail(draft.email, code);
    draft
      ..signupToken = r.signupToken
      ..role = r.role;
    return r.nextStep;
  }

  Future<CodeSent> sendPhoneCode(String phone) => api.sendPhoneCode(_token, phone);

  Future<SignupStep> verifyPhone(String phone, String code) async {
    final next = await api.verifyPhone(_token, phone, code);
    _draft.phone = phone;
    return next;
  }

  Future<TaxpayerMatch> lookupBusiness(String tpin) => api.lookupBusiness(_token, tpin);

  Future<Business> confirmBusiness(String tpin) async {
    final business = await api.confirmBusiness(_token, tpin);
    _draft.business = business;
    return business;
  }

  /// Finishes sign-up. The session is held back until [finishSignup], so the
  /// "You're verified" screen shows before the home screen.
  Future<Session> choosePin(String pin) async {
    final session = await api.setPin(_token, pin);
    await store.saveRefreshToken(session.refreshToken);
    _draft.session = session;
    return session;
  }

  Future<void> finishSignup() async {
    final session = _draft.session;
    if (session == null) throw StateError('Choose a PIN first');
    signup = null;
    await _signIn(session);
  }

  // ---------------------------------------------------------------- sign-in
  Future<void> login(String identifier, String pin) async => _signIn(await api.login(identifier, pin));

  /// Ends the session on the server, then forgets it here. Always signs out
  /// locally, even if the server can't be reached.
  Future<void> logout() async {
    final token = _session?.refreshToken ?? await store.readRefreshToken();
    _signOutLocally();
    await store.clear();
    if (token == null) return;
    try {
      await api.logout(token);
    } on ApiException {
      // Already signed out here; the server session expires on its own.
    }
  }

  /// An access token for protected routes, refreshed when it is about to expire.
  Future<String> accessToken() async {
    final s = _session;
    if (s == null) throw ApiException(status: 401, code: 'UNAUTHENTICATED', message: 'Sign in to continue');
    if (s.accessExpiresAt.isAfter(_now().add(const Duration(seconds: 30)))) return s.accessToken;
    try {
      final fresh = await api.refresh(s.refreshToken);
      await _signIn(fresh);
      return fresh.accessToken;
    } on ApiException catch (e) {
      if (!e.isNetwork) {
        await store.clear();
        _signOutLocally();
      }
      rethrow;
    }
  }

  // ---------------------------------------------------------------- internals
  Future<void> _signIn(Session session) async {
    await store.saveRefreshToken(session.refreshToken);
    _session = session;
    _status = AuthStatus.signedIn;
    notifyListeners();
  }

  void _signOutLocally() {
    _session = null;
    signup = null;
    _status = AuthStatus.signedOut;
    notifyListeners();
  }

  SignupDraft get _draft => signup ?? (throw StateError('No sign-up in progress'));

  String get _token => _draft.signupToken ??
      (throw ApiException(status: 401, code: 'SIGNUP_EXPIRED', message: 'Start sign-up again: verify your email first'));
}

/// What the sign-up screens have collected so far.
class SignupDraft {
  SignupDraft({required this.email, required this.role});

  final String email;
  AppRole role;
  String? signupToken;
  String? phone;
  Business? business;
  Session? session;
}

/// Gives every screen the [AuthController] and rebuilds listeners when it changes.
class AuthScope extends InheritedNotifier<AuthController> {
  const AuthScope({super.key, required AuthController controller, required super.child})
      : super(notifier: controller);

  static AuthController of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<AuthScope>()!.notifier!;

  /// Without subscribing to changes: for callbacks.
  static AuthController read(BuildContext context) =>
      context.getInheritedWidgetOfExactType<AuthScope>()!.notifier!;
}
