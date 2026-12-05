import 'package:flutter/material.dart';

import '../../../core/api/api_client.dart';
import '../data/auth_models.dart';
import 'business_screen.dart';
import 'choose_pin_screen.dart';
import 'phone_screen.dart';

/// Opens the screen for the API's `next_step`, replacing the current one.
void goToSignupStep(BuildContext context, SignupStep step) {
  final Widget screen;
  switch (step) {
    case SignupStep.phone || SignupStep.verifyPhone:
      screen = const PhoneScreen();
    case SignupStep.business:
      screen = const BusinessScreen();
    case SignupStep.pin:
      screen = const ChoosePinScreen();
    case SignupStep.verifyEmail:
      // The email is no longer verified for this sign-up: start again.
      return backToStart(context);
  }
  Navigator.of(context).push(MaterialPageRoute(builder: (_) => screen));
}

/// Back to the first screen (sign-up start or login).
void backToStart(BuildContext context) => Navigator.of(context).popUntil((r) => r.isFirst);

/// Turns an API error into the message for the screen. Handles the errors
/// that need navigation (sign-up expired, step out of order) and returns null for those.
String? signupErrorMessage(BuildContext context, ApiException e) {
  switch (e.code) {
    case 'SIGNUP_EXPIRED':
      backToStart(context);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.message)));
      return null;
    case 'SIGNUP_STEP_OUT_OF_ORDER':
      final next = e.details?['next_step'];
      if (next is String) {
        goToSignupStep(context, SignupStep.fromApi(next));
        return null;
      }
      return e.message;
    default:
      return errorMessage(e);
  }
}

/// The API's message, plus tries left on a wrong code.
String errorMessage(ApiException e) {
  final left = e.details?['attempts_left'];
  if (e.code == 'CODE_INVALID' && left is num) {
    return '${e.message}. ${left.toInt()} ${left == 1 ? 'try' : 'tries'} left.';
  }
  if (e.code == 'ACCOUNT_LOCKED') {
    final until = DateTime.tryParse(e.details?['locked_until'] as String? ?? '')?.toLocal();
    if (until != null) {
      final hh = until.hour.toString().padLeft(2, '0');
      final mm = until.minute.toString().padLeft(2, '0');
      return 'Too many wrong PINs. Try again after $hh:$mm.';
    }
  }
  return e.message;
}
