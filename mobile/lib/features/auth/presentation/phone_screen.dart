import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../../core/api/api_client.dart';
import '../../../core/widgets/auth_widgets.dart';
import '../../../core/widgets/simulation.dart';
import '../data/auth_controller.dart';
import 'signup_flow.dart';

/// Sign-up step 3: mobile number and SMS code. SMS goes through the
/// Africa's Talking SANDBOX, so this screen must carry the simulation notice.
class PhoneScreen extends StatefulWidget {
  const PhoneScreen({super.key});

  @override
  State<PhoneScreen> createState() => _PhoneScreenState();
}

class _PhoneScreenState extends State<PhoneScreen> {
  final _phone = TextEditingController();
  final _code = TextEditingController();
  String? _sentTo;
  String? _devCode;
  String? _phoneError;
  String? _codeError;
  bool _busy = false;

  @override
  void dispose() {
    _phone.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _sendCode() async {
    setState(() {
      _busy = true;
      _phoneError = null;
      _codeError = null;
    });
    try {
      final sent = await AuthScope.read(context).sendPhoneCode(_phone.text);
      if (!mounted) return;
      setState(() {
        _sentTo = _phone.text;
        _devCode = sent.devCode;
      });
    } on ApiException catch (e) {
      if (!mounted) return;
      final message = signupErrorMessage(context, e);
      setState(() => _phoneError = message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _verify() async {
    setState(() {
      _busy = true;
      _codeError = null;
    });
    try {
      final next = await AuthScope.read(context).verifyPhone(_sentTo!, _code.text.trim());
      if (!mounted) return;
      goToSignupStep(context, next);
    } on ApiException catch (e) {
      if (!mounted) return;
      final message = signupErrorMessage(context, e);
      setState(() => _codeError = message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final sent = _sentTo != null;
    return Scaffold(
      appBar: AppBar(title: const Text('Your phone number'), actions: const [SimulationAction()]),
      body: AuthBody(
        children: [
          const StepBar(done: 3),
          TextField(
            key: const Key('phone'),
            controller: _phone,
            keyboardType: TextInputType.phone,
            autofillHints: const [AutofillHints.telephoneNumber],
            inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[\d+ ]'))],
            onChanged: (_) {
              // A changed number needs a new code.
              if (sent && _phone.text != _sentTo) setState(() => _sentTo = null);
            },
            decoration: InputDecoration(labelText: 'Mobile number', hintText: '0977 123 456', errorText: _phoneError),
          ),
          const SimulationNote(
              "SMS codes are shown in the Africa's Talking test simulator, not sent to your phone. "
              'Use the code from your email to sign in.'),
          if (sent) ...[
            TextField(
              key: const Key('sms-code'),
              controller: _code,
              autofocus: true,
              keyboardType: TextInputType.number,
              autofillHints: const [AutofillHints.oneTimeCode],
              inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
              onChanged: (_) => setState(() {}),
              decoration: InputDecoration(labelText: 'SMS code', hintText: '6 digits', errorText: _codeError),
            ),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton(onPressed: _busy ? null : _sendCode, child: const Text('Send a new code')),
            ),
            DevCodeHint(_devCode),
          ],
        ],
        actions: [
          if (!sent)
            FilledButton(onPressed: _busy ? null : _sendCode, child: const Text('Send code'))
          else
            FilledButton(
              onPressed: _busy || _code.text.trim().length != 6 ? null : _verify,
              child: const Text('Continue'),
            ),
        ],
      ),
    );
  }
}
