import '../../../core/roles.dart';
import 'auth_models.dart';

/// The slice 1 auth endpoints (api/README.md on the backend branch).
/// Errors are thrown as ApiException with the API's code and plain-language message.
///
/// Sign-up: [sendEmailCode] -> [verifyEmail] -> [sendPhoneCode] -> [verifyPhone]
///   -> [lookupBusiness] -> [confirmBusiness] -> [setPin].
/// Seeded admins: [sendEmailCode] -> [verifyEmail] -> [setPin].
abstract class AuthApi {
  /// POST /auth/email-code
  Future<CodeSent> sendEmailCode(String email, AppRole role);

  /// POST /auth/verify-email
  Future<EmailVerified> verifyEmail(String email, String code);

  /// POST /auth/phone-code (sign-up token)
  Future<CodeSent> sendPhoneCode(String signupToken, String phone);

  /// POST /auth/verify-phone (sign-up token)
  Future<SignupStep> verifyPhone(String signupToken, String phone, String code);

  /// POST /auth/business (sign-up token)
  Future<TaxpayerMatch> lookupBusiness(String signupToken, String tpin);

  /// POST /auth/business/confirm (sign-up token)
  Future<Business> confirmBusiness(String signupToken, String tpin);

  /// POST /auth/pin (sign-up token). Finishes sign-up and signs in.
  Future<Session> setPin(String signupToken, String pin);

  /// POST /auth/login with an email or phone number and the PIN.
  Future<Session> login(String identifier, String pin);

  /// POST /auth/refresh. The old refresh token stops working.
  Future<Session> refresh(String refreshToken);

  /// POST /auth/logout. Ends this session on the server.
  Future<void> logout(String refreshToken);

  /// GET /me
  Future<Profile> me(String accessToken);
}
