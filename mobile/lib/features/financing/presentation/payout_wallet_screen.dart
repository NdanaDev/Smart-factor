import 'package:flutter/material.dart';

import '../../../core/theme.dart';
import '../../../core/widgets/app_banner.dart';
import '../../../core/widgets/auth_widgets.dart' show CodeBoxes, DevCodeHint, ErrorText, SubText;
import '../../../core/widgets/simulation.dart';
import '../data/financing_models.dart';
import '../data/financing_service.dart';

/// Change the payout (operating) wallet (FR-I-008; docs/flows.md, "Wallet change").
///
/// A wallet change is the classic way to steal a payout, so it needs a step-up
/// SMS code, and when a payment is due soon the new wallet is held until the
/// Zamtel-Admin confirms it. The server decides both; this screen explains them.
class PayoutWalletScreen extends StatefulWidget {
  const PayoutWalletScreen({super.key, required this.service, this.current});

  final FinancingService service;

  /// The payout wallet now, if there is one (from the Wallets tab).
  final Wallet? current;

  @override
  State<PayoutWalletScreen> createState() => _PayoutWalletScreenState();
}

enum _Step { number, code, done }

class _PayoutWalletScreenState extends State<PayoutWalletScreen> {
  final _number = TextEditingController();
  final _code = TextEditingController();
  _Step _step = _Step.number;
  String? _devCode;
  String? _error;
  bool _busy = false;
  PayoutWalletChange? _result;

  @override
  void dispose() {
    _number.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() action) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
    } on FinancingException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _sendCode() => _run(() async {
        if (_number.text.replaceAll(RegExp(r'\D'), '').length < 9) {
          setState(() => _error = 'Enter your new Zamtel Money number, like 0957123456');
          return;
        }
        final sent = await widget.service.sendPayoutCode();
        if (mounted) {
          setState(() {
            _devCode = sent.devCode;
            _code.clear();
            _step = _Step.code;
          });
        }
      });

  Future<void> _change() => _run(() async {
        final result = await widget.service.changePayoutWallet(_number.text, _code.text);
        if (mounted) {
          setState(() {
            _result = result;
            _step = _Step.done;
          });
        }
      });

  @override
  Widget build(BuildContext context) {
    final current = widget.current;
    return Scaffold(
      appBar: AppBar(title: const Text('Change payout wallet'), actions: const [SimulationAction()]),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        _CurrentWallet(wallet: current),
        const SizedBox(height: 12),
        if (_step != _Step.done)
          AppBanner.text(
            'Your advances and settlement payouts go to this wallet. To protect you, a change needs a code '
            'sent to your phone, and if a payment is due soon, payouts wait until Zamtel confirms the change.',
            kind: BannerKind.info,
            icon: Icons.shield_outlined,
          ),
        const SizedBox(height: 16),
        ...switch (_step) {
          _Step.number => _numberStep(),
          _Step.code => _codeStep(),
          _Step.done => _doneStep(),
        },
      ]),
    );
  }

  List<Widget> _numberStep() => [
        TextField(
          key: const Key('payout-number'),
          controller: _number,
          enabled: !_busy,
          keyboardType: TextInputType.phone,
          decoration: const InputDecoration(labelText: 'New Zamtel Money number', hintText: '0957 123 456'),
        ),
        ErrorText(_error),
        const SizedBox(height: 12),
        FilledButton(onPressed: _busy ? null : _sendCode, child: const Text('Send code')),
      ];

  List<Widget> _codeStep() => [
        const SubText('Enter the 6-digit code we sent to your phone by SMS.'),
        const SizedBox(height: 8),
        const SimulationNote("SMS codes are shown in the Africa's Talking test simulator, not sent to your phone."),
        const SizedBox(height: 12),
        CodeBoxes(controller: _code, onCompleted: (_) => _change(), hasError: _error != null),
        ErrorText(_error, align: TextAlign.center),
        DevCodeHint(_devCode),
        const SizedBox(height: 12),
        ListenableBuilder(
          listenable: _code,
          builder: (context, _) => FilledButton(
            onPressed: _busy || _code.text.length < 6 ? null : _change,
            child: _busy
                ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                : const Text('Change wallet'),
          ),
        ),
        TextButton(
          onPressed: _busy
              ? null
              : () => setState(() {
                    _step = _Step.number;
                    _error = null;
                  }),
          child: const Text('Use a different number'),
        ),
      ];

  List<Widget> _doneStep() {
    final r = _result!;
    return [
      AppBanner.text(r.message, kind: r.held ? BannerKind.hold : BannerKind.ok),
      const SizedBox(height: 8),
      Text('New payout wallet: ${r.wallet}', style: const TextStyle(fontWeight: FontWeight.w600)),
      if (r.held) ...[
        const SizedBox(height: 8),
        const Text(
          'Nothing is lost: the payout waits safely in the Zamtel escrow and is sent to this wallet as soon as Zamtel '
          'confirms the change.',
          style: TextStyle(color: AppColors.muted, fontSize: 13),
        ),
      ],
      const SizedBox(height: 16),
      FilledButton(onPressed: () => Navigator.of(context).pop(true), child: const Text('Done')),
    ];
  }
}

class _CurrentWallet extends StatelessWidget {
  const _CurrentWallet({required this.wallet});

  final Wallet? wallet;

  @override
  Widget build(BuildContext context) {
    final w = wallet;
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(border: Border.all(color: AppColors.line), borderRadius: BorderRadius.circular(12)),
      child: Row(children: [
        const Icon(Icons.account_balance_wallet_outlined, color: AppColors.teal),
        const SizedBox(width: 10),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text('Payout wallet now', style: TextStyle(color: AppColors.muted, fontSize: 12)),
            Text(w?.number ?? 'Not set yet: it opens with your first advance',
                style: const TextStyle(fontWeight: FontWeight.w600)),
          ]),
        ),
        if (w?.held ?? false)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
            decoration: BoxDecoration(color: AppColors.holdLight, borderRadius: BorderRadius.circular(10)),
            child: const Text('Payouts on hold', style: TextStyle(color: AppColors.hold, fontSize: 11.5, fontWeight: FontWeight.w600)),
          ),
      ]),
    );
  }
}
