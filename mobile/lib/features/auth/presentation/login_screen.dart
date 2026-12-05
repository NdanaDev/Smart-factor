import 'package:flutter/material.dart';

import '../../../core/api/api_client.dart';
import '../../../core/widgets/auth_widgets.dart';
import '../data/auth_controller.dart';
import 'signup_email_screen.dart';
import 'signup_flow.dart';

/// Login for all four roles: phone number or email, then the PIN.
/// The session carries the role, and the app opens that role's home.
class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, this.notice});

  /// Shown once above the form, e.g. "You're signed out".
  final String? notice;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _identifier = TextEditingController();
  String _pin = '';
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _identifier.dispose();
    super.dispose();
  }

  void _digit(String d) {
    if (_pin.length >= 4 || _busy) return;
    setState(() {
      _pin += d;
      _error = null;
    });
    if (_pin.length == 4) _login();
  }

  void _backspace() {
    if (_pin.isEmpty) return;
    setState(() => _pin = _pin.substring(0, _pin.length - 1));
  }

  Future<void> _login() async {
    if (_identifier.text.trim().isEmpty) {
      return setState(() {
        _error = 'Enter your phone number or email first';
        _pin = '';
      });
    }
    setState(() => _busy = true);
    try {
      final auth = AuthScope.read(context);
      await auth.login(_identifier.text.trim(), _pin);
      if (!mounted) return;
      // The app root now shows the role's home; drop any sign-up screens on top.
      Navigator.of(context).popUntil((r) => r.isFirst);
    } on ApiException catch (e) {
      if (mounted) {
        setState(() {
          _error = errorMessage(e);
          _pin = '';
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _createAccount() {
    final nav = Navigator.of(context);
    if (nav.canPop()) return nav.pop();
    nav.push(MaterialPageRoute(builder: (_) => const SignupEmailScreen()));
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, constraints) => SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: constraints.maxHeight - 40),
              child: IntrinsicHeight(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const BrandHeader(title: 'Welcome back'),
                    if (widget.notice != null) ...[
                      const SizedBox(height: 8),
                      SubText(widget.notice!, align: TextAlign.center),
                    ],
                    const SizedBox(height: 20),
                    TextField(
                      key: const Key('identifier'),
                      controller: _identifier,
                      keyboardType: TextInputType.emailAddress,
                      autofillHints: const [AutofillHints.email, AutofillHints.telephoneNumber],
                      autocorrect: false,
                      enabled: !_busy,
                      decoration: const InputDecoration(labelText: 'Phone or email', hintText: '0977 123 456'),
                    ),
                    const SizedBox(height: 16),
                    const SubText('Enter your PIN', align: TextAlign.center),
                    const SizedBox(height: 10),
                    PinDots(filled: _pin.length, hasError: _error != null),
                    const SizedBox(height: 10),
                    ErrorText(_error, align: TextAlign.center),
                    if (_busy)
                      const Padding(padding: EdgeInsets.all(8), child: Center(child: CircularProgressIndicator())),
                    const Spacer(),
                    const SizedBox(height: 12),
                    PinKeypad(onDigit: _digit, onBackspace: _backspace, enabled: !_busy),
                    const SizedBox(height: 4),
                    TextButton(onPressed: _busy ? null : _createAccount, child: const Text('New here? Create an account')),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
