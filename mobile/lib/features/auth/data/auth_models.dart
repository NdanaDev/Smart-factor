import '../../../core/roles.dart';

/// Sign-up screens, in order. The API's `next_step` names one of these.
enum SignupStep {
  verifyEmail('verify_email'),
  phone('phone'),
  verifyPhone('verify_phone'),
  business('business'),
  pin('pin');

  const SignupStep(this.apiValue);
  final String apiValue;

  static SignupStep fromApi(String value) => SignupStep.values.firstWhere(
        (s) => s.apiValue == value,
        orElse: () => throw FormatException('Unknown sign-up step "$value"'),
      );
}

class SessionUser {
  const SessionUser({required this.id, required this.role, this.email, this.phone, required this.status});

  factory SessionUser.fromJson(Map<String, dynamic> j) => SessionUser(
        id: j['id'] as String,
        role: AppRole.fromApi(j['role'] as String),
        email: j['email'] as String?,
        phone: j['phone'] as String?,
        status: j['status'] as String,
      );

  final String id;
  final AppRole role;
  final String? email;
  final String? phone;
  final String status;
}

class Business {
  const Business({required this.tpin, required this.name, required this.tpinStatus, required this.complianceStatus});

  factory Business.fromJson(Map<String, dynamic> j) => Business(
        tpin: j['tpin'] as String,
        name: j['name'] as String,
        tpinStatus: j['tpin_status'] as String,
        complianceStatus: j['compliance_status'] as String,
      );

  final String tpin;
  final String name;

  /// `verified`, `pending_review` or `rejected`.
  final String tpinStatus;

  /// `compliant`, `non_compliant` or `unknown`.
  final String complianceStatus;

  bool get isVerified => tpinStatus == 'verified';
  bool get isCompliant => complianceStatus == 'compliant';
}

/// What `GET /me` returns, and the user part of a session.
class Profile {
  const Profile({required this.user, this.business});

  factory Profile.fromJson(Map<String, dynamic> j) => Profile(
        user: SessionUser.fromJson(j['user'] as Map<String, dynamic>),
        business: j['business'] == null ? null : Business.fromJson(j['business'] as Map<String, dynamic>),
      );

  final SessionUser user;

  /// Null for admins, who have no business.
  final Business? business;
}

/// A signed-in session from `/auth/pin`, `/auth/login` or `/auth/refresh`.
class Session {
  const Session({
    required this.accessToken,
    required this.refreshToken,
    required this.accessExpiresAt,
    required this.profile,
  });

  factory Session.fromJson(Map<String, dynamic> j, {DateTime? now}) => Session(
        accessToken: j['access_token'] as String,
        refreshToken: j['refresh_token'] as String,
        accessExpiresAt: (now ?? DateTime.now()).add(Duration(seconds: (j['expires_in'] as num).toInt())),
        profile: Profile.fromJson(j),
      );

  final String accessToken;
  final String refreshToken;
  final DateTime accessExpiresAt;
  final Profile profile;

  SessionUser get user => profile.user;
  Business? get business => profile.business;
}

/// A code was sent. [devCode] is only present when the API runs with
/// AUTH_DEV_CODES=true (never in production), so screens can be tested.
class CodeSent {
  const CodeSent({required this.expiresIn, this.devCode, this.phone});

  factory CodeSent.fromJson(Map<String, dynamic> j) => CodeSent(
        expiresIn: (j['expires_in'] as num?)?.toInt() ?? 600,
        devCode: j['dev_code'] as String?,
        phone: j['phone'] as String?,
      );

  final int expiresIn;
  final String? devCode;
  final String? phone;
}

class EmailVerified {
  const EmailVerified({required this.signupToken, required this.role, required this.nextStep});

  factory EmailVerified.fromJson(Map<String, dynamic> j) => EmailVerified(
        signupToken: j['signup_token'] as String,
        role: AppRole.fromApi(j['role'] as String),
        nextStep: SignupStep.fromApi(j['next_step'] as String),
      );

  final String signupToken;
  final AppRole role;
  final SignupStep nextStep;
}

/// "Kafue Demo Supplies Ltd, is this you?"
class TaxpayerMatch {
  const TaxpayerMatch({
    required this.tpin,
    required this.name,
    required this.compliant,
    required this.roleMatches,
    this.registeredAs,
  });

  factory TaxpayerMatch.fromJson(Map<String, dynamic> j) => TaxpayerMatch(
        tpin: j['tpin'] as String,
        name: j['name'] as String,
        compliant: j['compliant'] as bool? ?? false,
        roleMatches: j['role_matches'] as bool? ?? true,
        registeredAs: j['registered_as'] as String?,
      );

  final String tpin;
  final String name;
  final bool compliant;
  final bool roleMatches;
  final String? registeredAs;
}
