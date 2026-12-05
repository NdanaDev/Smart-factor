import 'package:flutter/material.dart';

import '../../../core/api/api_client.dart';
import '../../../core/roles.dart';
import '../../../core/widgets/auth_widgets.dart';
import '../data/auth_controller.dart';
import 'email_code_screen.dart';
import 'login_screen.dart';
import 'signup_flow.dart';

/// Sign-up step 1: email address. A 6-digit code is emailed (real, over SMTP).
/// Seeded Zamtel and ZRA admins also start here, to set their PIN the first time.
class SignupEmailScreen extends StatefulWidget {
  const SignupEmailScreen({super.key});

  @override
  State<SignupEmailScreen> createState() => _SignupEmailScreenState();
}

class _SignupEmailScreenState extends State<SignupEmailScreen> {
  final _email = TextEditingController();
  AppRole _role = AppRole.supplier;
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _email.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final email = _email.text.trim();
    if (!email.contains('@')) return setState(() => _error = 'Enter a valid email address');
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final sent = await AuthScope.read(context).startSignup(email, _role);
      if (!mounted) return;
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => EmailCodeScreen(initialDevCode: sent.devCode)));
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = errorMessage(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _signIn() {
    final nav = Navigator.of(context);
    // Came here from the login screen: go back to it rather than stacking another.
    if (nav.canPop()) return nav.pop();
    nav.push(MaterialPageRoute(builder: (_) => const LoginScreen()));
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: AuthBody(
        children: [
          const StepBar(done: 1),
          const BrandHeader(title: 'Smart-Factor', subtitle: 'Get paid early on your ZRA Smart Invoices.'),
          const SizedBox(height: 4),
          SegmentedButton<AppRole>(
            segments: const [
              ButtonSegment(value: AppRole.supplier, label: Text("I'm a supplier")),
              ButtonSegment(value: AppRole.buyer, label: Text("I'm a buyer")),
            ],
            selected: {_role},
            showSelectedIcon: false,
            onSelectionChanged: _busy ? null : (s) => setState(() => _role = s.first),
          ),
          TextField(
            key: const Key('email'),
            controller: _email,
            keyboardType: TextInputType.emailAddress,
            autofillHints: const [AutofillHints.email],
            autocorrect: false,
            textInputAction: TextInputAction.done,
            onSubmitted: (_) => _busy ? null : _send(),
            decoration: InputDecoration(labelText: 'Email address', errorText: _error),
          ),
          const SubText('Zamtel and ZRA admins: enter your work email to set your PIN the first time.'),
        ],
        actions: [
          FilledButton(
            onPressed: _busy ? null : _send,
            child: _busy ? const _Spinner() : const Text('Send code'),
          ),
          OutlinedButton(onPressed: _busy ? null : _signIn, child: const Text('I already have an account')),
        ],
      ),
    );
  }
}

class _Spinner extends StatelessWidget {
  const _Spinner();

  @override
  Widget build(BuildContext context) =>
      const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2));
}
