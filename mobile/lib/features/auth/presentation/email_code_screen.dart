import 'dart:async';

import 'package:flutter/material.dart';

import '../../../core/api/api_client.dart';
import '../../../core/theme.dart';
import '../../../core/widgets/auth_widgets.dart';
import '../data/auth_controller.dart';
import 'signup_flow.dart';

/// Sign-up step 2: the 6-digit code from the email. One-time, not the PIN.
class EmailCodeScreen extends StatefulWidget {
  const EmailCodeScreen({super.key, this.initialDevCode, this.resendAfter = const Duration(seconds: 60)});

  final String? initialDevCode;
  final Duration resendAfter;

  @override
  State<EmailCodeScreen> createState() => _EmailCodeScreenState();
}

class _EmailCodeScreenState extends State<EmailCodeScreen> {
  final _code = TextEditingController();
  Timer? _timer;
  late int _wait;
  String? _devCode;
  String? _error;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _devCode = widget.initialDevCode;
    _startTimer();
  }

  @override
  void dispose() {
    _timer?.cancel();
    _code.dispose();
    super.dispose();
  }

  void _startTimer() {
    _wait = widget.resendAfter.inSeconds;
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return t.cancel();
      setState(() => _wait--);
      if (_wait <= 0) t.cancel();
    });
  }

  Future<void> _verify() async {
    if (_busy || _code.text.length != 6) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final next = await AuthScope.read(context).verifyEmail(_code.text);
      if (!mounted) return;
      goToSignupStep(context, next);
    } on ApiException catch (e) {
      if (!mounted) return;
      final message = signupErrorMessage(context, e);
      setState(() {
        _error = message;
        _code.clear();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _resend() async {
    final auth = AuthScope.read(context);
    final draft = auth.signup;
    if (draft == null) return backToStart(context);
    setState(() => _error = null);
    try {
      final sent = await auth.startSignup(draft.email, draft.role);
      if (!mounted) return;
      setState(() => _devCode = sent.devCode);
      _startTimer();
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('We sent a new code')));
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = errorMessage(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final email = AuthScope.read(context).signup?.email ?? 'your email';
    final mm = (_wait ~/ 60).toString();
    final ss = (_wait % 60).toString().padLeft(2, '0');
    return Scaffold(
      appBar: AppBar(title: const Text('Check your email')),
      body: AuthBody(
        children: [
          const StepBar(done: 2),
          Text.rich(
            TextSpan(children: [
              const TextSpan(text: 'Enter the 6-digit code we sent to '),
              TextSpan(text: email, style: const TextStyle(fontWeight: FontWeight.w600, color: AppColors.ink)),
            ]),
            style: const TextStyle(color: AppColors.muted, fontSize: 14, height: 1.45),
          ),
          CodeBoxes(controller: _code, onCompleted: (_) => _verify(), hasError: _error != null),
          ErrorText(_error, align: TextAlign.center),
          Wrap(
            alignment: WrapAlignment.center,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              const Text("Didn't get it? ", style: TextStyle(color: AppColors.muted)),
              _wait > 0
                  ? Text('Resend in $mm:$ss',
                      style: const TextStyle(color: AppColors.teal, fontWeight: FontWeight.w600))
                  : TextButton(onPressed: _resend, child: const Text('Resend code')),
            ],
          ),
          DevCodeHint(_devCode),
        ],
        actions: [
          ListenableBuilder(
            listenable: _code,
            builder: (context, _) => FilledButton(
              onPressed: _busy || _code.text.length != 6 ? null : _verify,
              child: const Text('Verify'),
            ),
          ),
        ],
      ),
    );
  }
}
