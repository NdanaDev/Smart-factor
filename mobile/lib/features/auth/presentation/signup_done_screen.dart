import 'package:flutter/material.dart';

import '../../../core/roles.dart';
import '../../../core/theme.dart';
import '../../../core/widgets/app_banner.dart';
import '../../../core/widgets/auth_widgets.dart';
import '../data/auth_controller.dart';

/// Sign-up done: Verified, or Pending review until a ZRA-Admin checks the TPIN.
class SignupDoneScreen extends StatefulWidget {
  const SignupDoneScreen({super.key});

  @override
  State<SignupDoneScreen> createState() => _SignupDoneScreenState();
}

class _SignupDoneScreenState extends State<SignupDoneScreen> {
  bool _busy = false;

  Future<void> _continue() async {
    setState(() => _busy = true);
    final auth = AuthScope.read(context);
    Navigator.of(context).popUntil((r) => r.isFirst);
    await auth.finishSignup();
  }

  @override
  Widget build(BuildContext context) {
    final session = AuthScope.read(context).signup?.session;
    final business = session?.business;
    final role = session?.user.role ?? AppRole.supplier;
    final verified = business?.isVerified ?? true;

    final String title;
    final String body;
    if (role.isAdmin) {
      title = "You're all set";
      body = 'Your ${role.label} PIN is saved. Use your email and PIN to sign in next time.';
    } else if (verified) {
      title = "You're verified";
      body = role == AppRole.supplier
          ? '${business?.name ?? 'Your business'} is ready. Add your first Smart Invoice to get paid early.'
          : '${business?.name ?? 'Your business'} is ready. Invoices your suppliers send you will appear here.';
    } else {
      title = 'Pending review';
      body = '${business?.name ?? 'Your business'} is signed up. A ZRA-Admin will check your TPIN.';
    }

    return Scaffold(
      body: AuthBody(
        children: [
          const SizedBox(height: 40),
          Icon(
            verified ? Icons.check_circle : Icons.hourglass_top,
            size: 64,
            color: verified ? AppColors.ok : AppColors.warn,
          ),
          Text(title, textAlign: TextAlign.center, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w600)),
          SubText(body, align: TextAlign.center),
          if (role == AppRole.supplier)
            AppBanner(
              kind: BannerKind.warn,
              child: Text.rich(TextSpan(children: [
                TextSpan(
                    text: verified
                        ? "If ZRA can't confirm your TPIN, your account shows "
                        : 'Until then your account shows '),
                const TextSpan(text: 'Pending review', style: TextStyle(fontWeight: FontWeight.w700)),
                const TextSpan(text: '. You can add invoices, but not request financing.'),
              ])),
            ),
        ],
        actions: [
          FilledButton(
            onPressed: _busy ? null : _continue,
            child: const Text('Go to my dashboard'),
          ),
        ],
      ),
    );
  }
}
