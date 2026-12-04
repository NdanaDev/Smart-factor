import 'dart:math';

import 'package:flutter/material.dart';

import '../../../core/theme.dart';
import '../../../core/widgets/app_banner.dart';
import '../../../core/widgets/simulation.dart';
import '../../buyer/data/buyer_invoice.dart' show formatDate, formatKwacha;
import '../data/financing_models.dart';
import '../data/financing_service.dart';
import 'wallets_screen.dart';

/// Pay VAT from the restricted VAT wallet to ZRA (FR-F-003; docs/ui-mockup.html,
/// "Wallets"). SIMULATION: the payment goes through the Zamtel Money test service.
///
/// The VAT wallet is a set-aside, not the VAT owed: the VAT return decides what is
/// owed. Every figure comes from the API; this screen only formats it.
/// "16000", "16000.5" and "16,000.50" become "16000.50"; anything else is null.
/// Formatting only: the amount itself is never changed or calculated.
String? normaliseVatAmount(String input) {
  final v = input.trim().replaceAll(',', '');
  final m = RegExp(r'^(\d{1,13})(?:\.(\d{1,2}))?$').firstMatch(v);
  if (m == null) return null;
  final whole = m.group(1)!.replaceFirst(RegExp(r'^0+(?=\d)'), '');
  final cents = (m.group(2) ?? '').padRight(2, '0');
  final amount = '$whole.$cents';
  return amount == '0.00' ? null : amount;
}

class VatPaymentScreen extends StatefulWidget {
  const VatPaymentScreen({super.key, required this.service});

  final FinancingService service;

  @override
  State<VatPaymentScreen> createState() => _VatPaymentScreenState();
}

class _VatPaymentScreenState extends State<VatPaymentScreen> {
  final _amount = TextEditingController();
  VatSummary? _summary;
  List<VatPayment> _history = const [];
  String? _loadError;
  String? _error;
  VatPayment? _sent;
  bool _busy = false;

  /// One key per amount while this screen is open: a retry after a timeout, or a
  /// double tap, reuses it, so the same payment is never made twice.
  final Map<String, String> _keys = {};

  @override
  void initState() {
    super.initState();
    _load(prefill: true);
  }

  @override
  void dispose() {
    _amount.dispose();
    super.dispose();
  }

  Future<void> _load({bool prefill = false}) async {
    try {
      final results = await Future.wait([widget.service.vatSummary(), widget.service.vatPayments()]);
      if (!mounted) return;
      setState(() {
        _summary = results[0] as VatSummary;
        _history = results[1] as List<VatPayment>;
        _loadError = null;
        if (prefill && !_summary!.nothingToPay) _amount.text = _summary!.toPay;
      });
    } on FinancingException catch (e) {
      if (mounted) setState(() => _loadError = e.message);
    }
  }

  Future<void> _pay() async {
    final amount = normaliseVatAmount(_amount.text);
    if (amount == null) {
      setState(() => _error = 'Enter an amount like 16000.00');
      return;
    }
    final yes = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Pay VAT to ZRA'),
        content: Text('Pay ${formatKwacha(amount)} from your VAT wallet to ZRA? '
            'Make sure it matches what your VAT return says you owe.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Not now')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Pay')),
        ],
      ),
    );
    if (yes != true || !mounted) return;

    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final key = _keys.putIfAbsent(amount, _newKey);
      final payment = await widget.service.payVat(amount, key: key);
      if (!mounted) return;
      setState(() => _sent = payment);
      await _load();
    } on FinancingException catch (e) {
      if (mounted) {
        setState(() => _error = e.code == 'INSUFFICIENT_VAT_BALANCE' && e.available != null
            ? 'Your VAT wallet only has ${formatKwacha(e.available!)} available. Enter that or less.'
            : e.message);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  static String _newKey() {
    final r = Random.secure();
    return 'vat-${List.generate(16, (_) => r.nextInt(36).toRadixString(36)).join()}';
  }

  @override
  Widget build(BuildContext context) {
    final s = _summary;
    return Scaffold(
      appBar: AppBar(title: const Text('Pay VAT'), actions: const [SimulationAction()]),
      body: s == null
          ? Center(
              child: _loadError == null
                  ? const CircularProgressIndicator()
                  : Padding(
                      padding: const EdgeInsets.all(24),
                      child: Column(mainAxisSize: MainAxisSize.min, children: [
                        Text('Could not load your VAT: $_loadError', textAlign: TextAlign.center),
                        const SizedBox(height: 12),
                        OutlinedButton(onPressed: () => _load(prefill: true), child: const Text('Try again')),
                      ]),
                    ),
            )
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(padding: const EdgeInsets.all(16), children: [
                // The card shows the balance from /insights; its caption says what the wallet is for.
                WalletCard.vat(Wallet(number: 'Restricted · tax only', balance: s.walletBalance, transactions: const [], restricted: true)),
                if (s.onItsWay != '0.00') ...[
                  const SizedBox(height: 6),
                  Text('${formatKwacha(s.onItsWay)} is already on its way to ZRA.',
                      style: const TextStyle(color: AppColors.muted, fontSize: 13)),
                ],
                const SizedBox(height: 12),
                if (s.nothingToPay)
                  AppBanner.text('No VAT set aside is waiting to be paid.', kind: BannerKind.ok)
                else
                  AppBanner.text(
                    'Pay ${formatKwacha(s.toPay)} of VAT set aside'
                    '${s.dueBy == null ? '' : ' by ${formatDate(s.dueBy!)}'}.',
                    kind: BannerKind.warn,
                    icon: Icons.event_outlined,
                  ),
                const SizedBox(height: 8),
                AppBanner.text(
                  'VAT allocation is not VAT owed. Your VAT wallet holds the VAT charged on financed invoices; '
                  'what you owe ZRA is worked out in your VAT return, after input VAT and adjustments.',
                  kind: BannerKind.info,
                ),
                const SizedBox(height: 16),
                if (_sent != null) ...[
                  AppBanner.text(
                    'Payment sent: ${formatKwacha(_sent!.amount)} to ZRA'
                    '${_sent!.reference == null ? '' : ' · ref ${_sent!.reference}'}. '
                    '${_sent!.status == 'completed' ? 'Zamtel has confirmed it.' : 'Zamtel confirms it in a few seconds.'}',
                    kind: BannerKind.ok,
                  ),
                  const SizedBox(height: 12),
                ],
                TextField(
                  key: const Key('vat-amount'),
                  controller: _amount,
                  enabled: !_busy,
                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                  decoration: const InputDecoration(labelText: 'Amount to pay (K)', hintText: '16000.00'),
                ),
                if (_error != null) ...[const SizedBox(height: 8), AppBanner.text(_error!, kind: BannerKind.bad)],
                const SizedBox(height: 12),
                FilledButton(
                  onPressed: _busy || s.walletBalance == '0.00' ? null : _pay,
                  child: _busy
                      ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                      : const Text('Pay VAT to ZRA'),
                ),
                const SizedBox(height: 8),
                const SimulationNote('VAT payments go to ZRA through the Zamtel Money test service. No real money moves.'),
                const SizedBox(height: 20),
                const Text('Payments', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                if (_history.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 8),
                    child: Text('No VAT payments yet.', style: TextStyle(color: AppColors.muted, fontSize: 13)),
                  ),
                for (final p in _history)
                  ListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    title: Text(formatKwacha(p.amount)),
                    subtitle: Text(p.status == 'failed' && p.reason != null ? 'Failed: ${p.reason}' : p.reference == null ? '' : 'ref ${p.reference}'),
                    trailing: Text(p.label,
                        style: TextStyle(
                            color: p.status == 'completed' ? AppColors.ok : (p.status == 'failed' ? AppColors.bad : AppColors.warn),
                            fontWeight: FontWeight.w600)),
                  ),
              ]),
            ),
    );
  }
}
