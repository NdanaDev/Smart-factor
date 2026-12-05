import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../../core/api/api_client.dart';
import '../../../core/theme.dart';
import '../../../core/widgets/app_banner.dart';
import '../../../core/widgets/auth_widgets.dart';
import '../../../core/widgets/simulation.dart';
import '../../../core/widgets/status_chip.dart';
import '../data/auth_controller.dart';
import '../data/auth_models.dart';
import 'signup_flow.dart';

/// Sign-up step 4: TPIN, checked against the mock ZRA VSDC.
/// "Kafue Demo Supplies Ltd, is this you?"
class BusinessScreen extends StatefulWidget {
  const BusinessScreen({super.key});

  @override
  State<BusinessScreen> createState() => _BusinessScreenState();
}

class _BusinessScreenState extends State<BusinessScreen> {
  final _tpin = TextEditingController();
  TaxpayerMatch? _match;
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _tpin.dispose();
    super.dispose();
  }

  Future<void> _lookup() async {
    if (!RegExp(r'^\d{10}$').hasMatch(_tpin.text.trim())) {
      return setState(() => _error = 'The TPIN is 10 digits');
    }
    await _run(() async {
      final match = await AuthScope.read(context).lookupBusiness(_tpin.text.trim());
      if (mounted) setState(() => _match = match);
    });
  }

  Future<void> _confirm() => _run(() async {
        await AuthScope.read(context).confirmBusiness(_match!.tpin);
        if (mounted) goToSignupStep(context, SignupStep.pin);
      });

  void _reenter() => setState(() {
        _match = null;
        _error = null;
        _tpin.clear();
      });

  Future<void> _run(Future<void> Function() action) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
    } on ApiException catch (e) {
      if (!mounted) return;
      final message = signupErrorMessage(context, e);
      setState(() => _error = message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final match = _match;
    final role = AuthScope.read(context).signup?.role.apiValue ?? 'supplier';
    return Scaffold(
      appBar: AppBar(title: const Text('Your business'), actions: const [SimulationAction()]),
      body: AuthBody(
        children: [
          const StepBar(done: 4),
          TextField(
            key: const Key('tpin'),
            controller: _tpin,
            readOnly: match != null,
            keyboardType: TextInputType.number,
            inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(10)],
            onSubmitted: (_) => _busy || match != null ? null : _lookup(),
            decoration: InputDecoration(
              labelText: 'TPIN',
              hintText: '10 digits',
              errorText: match == null ? _error : null,
            ),
          ),
          if (match == null)
            const SubText('We check your TPIN with ZRA and show the business it is registered to.')
          else ...[
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: AppColors.tealLight,
                border: Border.all(color: AppColors.tealMid),
                borderRadius: BorderRadius.circular(12),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const SubText('ZRA records show:'),
                  const SizedBox(height: 6),
                  Text(match.name, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600)),
                  const SizedBox(height: 4),
                  Wrap(crossAxisAlignment: WrapCrossAlignment.center, spacing: 4, runSpacing: 4, children: [
                    SubText('TPIN ${match.tpin} · '),
                    StatusChip.compliance(match.compliant ? 'compliant' : 'non_compliant'),
                  ]),
                ],
              ),
            ),
            if (!match.roleMatches)
              AppBanner.text(
                'ZRA has this TPIN as a ${match.registeredAs}, but you are signing up as a $role. '
                'Check the TPIN, or go back and choose the other account type.',
                kind: BannerKind.bad,
              )
            else ...[
              if (!match.compliant)
                AppBanner.text(
                  "ZRA doesn't list this business as compliant. Your account will show Pending review "
                  'until a ZRA-Admin checks it.',
                  kind: BannerKind.warn,
                ),
              const Text('Is this you?', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
            ],
            ErrorText(_error),
          ],
        ],
        actions: [
          if (match == null)
            FilledButton(onPressed: _busy ? null : _lookup, child: const Text('Check TPIN'))
          else ...[
            if (match.roleMatches)
              FilledButton(onPressed: _busy ? null : _confirm, child: const Text("Yes, that's my business")),
            OutlinedButton(onPressed: _busy ? null : _reenter, child: const Text('No, re-enter TPIN')),
          ],
        ],
      ),
    );
  }
}
