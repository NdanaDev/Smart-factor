import 'package:flutter/material.dart';

import '../../../core/api/api_client.dart';
import '../../../core/widgets/auth_widgets.dart';
import '../data/auth_controller.dart';
import 'signup_done_screen.dart';
import 'signup_flow.dart';

/// Sign-up step 5: choose a 4-digit PIN, then enter it again.
/// Chosen by the user, stored only as a hash by the API.
class ChoosePinScreen extends StatefulWidget {
  const ChoosePinScreen({super.key});

  @override
  State<ChoosePinScreen> createState() => _ChoosePinScreenState();
}

class _ChoosePinScreenState extends State<ChoosePinScreen> {
  String _pin = '';
  String? _first; // the PIN from the first round, waiting for confirmation
  String? _error;
  bool _busy = false;

  void _digit(String d) {
    if (_pin.length >= 4) return;
    setState(() {
      _pin += d;
      _error = null;
    });
    if (_pin.length == 4) _complete();
  }

  void _backspace() {
    if (_pin.isEmpty) return;
    setState(() => _pin = _pin.substring(0, _pin.length - 1));
  }

  Future<void> _complete() async {
    if (_first == null) {
      setState(() {
        _first = _pin;
        _pin = '';
      });
      return;
    }
    if (_pin != _first) {
      setState(() {
        _error = "The PINs don't match. Choose your PIN again.";
        _first = null;
        _pin = '';
      });
      return;
    }
    setState(() => _busy = true);
    try {
      await AuthScope.read(context).choosePin(_pin);
      if (!mounted) return;
      Navigator.of(context).pushAndRemoveUntil(
        MaterialPageRoute(builder: (_) => const SignupDoneScreen()),
        (r) => r.isFirst,
      );
    } on ApiException catch (e) {
      if (!mounted) return;
      final message = signupErrorMessage(context, e);
      setState(() {
        _error = message;
        _first = null;
        _pin = '';
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final confirming = _first != null;
    return Scaffold(
      appBar: AppBar(title: const Text('Choose a PIN')),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const StepBar(done: 5),
              const SizedBox(height: 20),
              SubText(
                confirming ? 'Enter the same PIN again to confirm it.' : "You'll use this 4-digit PIN to sign in.",
                align: TextAlign.center,
              ),
              const SizedBox(height: 4),
              const SubText('Avoid easy PINs like 1234 or 0000.', align: TextAlign.center),
              const SizedBox(height: 18),
              PinDots(filled: _pin.length, hasError: _error != null),
              const SizedBox(height: 12),
              ErrorText(_error, align: TextAlign.center),
              if (_busy) const Padding(padding: EdgeInsets.all(8), child: Center(child: CircularProgressIndicator())),
              const Spacer(),
              PinKeypad(onDigit: _digit, onBackspace: _backspace, enabled: !_busy),
            ],
          ),
        ),
      ),
    );
  }
}
