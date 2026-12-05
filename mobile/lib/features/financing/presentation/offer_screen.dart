import 'package:flutter/material.dart';

import '../../../core/theme.dart';
import '../../../core/widgets/app_banner.dart';
import '../../../core/widgets/simulation.dart';
import '../../buyer/data/buyer_invoice.dart' show formatDate, formatKwacha;
import '../data/financing_models.dart';
import '../data/financing_service.dart';
import 'financing_screen.dart';

/// "Get paid early" for one invoice (docs/ui-mockup.html, "4 · Request financing"):
/// the eligibility check, then the offer, consent and Accept.
/// Every number comes from the rules engine as a string; this screen only formats it.
class OfferScreen extends StatefulWidget {
  const OfferScreen({super.key, required this.service, required this.invoice});

  final FinancingService service;
  final SupplierInvoice invoice;

  @override
  State<OfferScreen> createState() => _OfferScreenState();
}

class _OfferScreenState extends State<OfferScreen> {
  late Future<FinancingQuote> _quote;
  bool _consent = false;
  bool _sending = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _quote = widget.service.quote(widget.invoice.markId);
  }

  Future<void> _accept() async {
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      final financing = await widget.service.request(widget.invoice.markId);
      if (!mounted) return;
      await Navigator.of(context).pushReplacement(MaterialPageRoute(
        builder: (_) => FinancingScreen(service: widget.service, financingId: financing.id, initial: financing),
      ));
    } on FinancingException catch (e) {
      setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final inv = widget.invoice;
    return Scaffold(
      appBar: AppBar(title: Text(inv.invoiceNumber), actions: const [SimulationAction()]),
      body: FutureBuilder<FinancingQuote>(
        future: _quote,
        builder: (context, snap) {
          if (snap.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
          final error = snap.error;
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              _InvoiceHeader(invoice: inv),
              const SizedBox(height: 16),
              if (error != null) ..._refused(error) else ..._offer(snap.data!),
            ],
          );
        },
      ),
    );
  }

  List<Widget> _refused(Object error) {
    final e = error is FinancingException ? error : FinancingException(error.toString());
    final reasons = e.reasons.isNotEmpty ? e.reasons : [if (e.code != null) e.code!];
    return [
      AppBanner.text(e.message, kind: BannerKind.warn),
      const SizedBox(height: 12),
      for (final r in reasons)
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: const Icon(Icons.cancel, color: AppColors.bad),
          title: Text(reasonText(r)),
        ),
      const SizedBox(height: 8),
      OutlinedButton(onPressed: () => Navigator.of(context).pop(), child: const Text('Back')),
    ];
  }

  List<Widget> _offer(FinancingQuote q) => [
        const Text('Your offer', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
        const SizedBox(height: 8),
        _Amounts(rows: [
          _Row('Advance today', q.advance, strong: true),
          _Row('→ Operating wallet', q.operating, indent: true),
          _Row('→ Restricted VAT wallet', q.vatSetAside, indent: true),
          _Row('Interest (2%, flat for the term)', q.interest),
          _Row('Repaid from the buyer\'s payment', q.repayment),
        ]),
        const SizedBox(height: 8),
        Text('Due ${formatDate(q.dueDate)} · ${q.termDays} days. ${q.termsNote}',
            style: const TextStyle(color: AppColors.muted, fontSize: 13)),
        const SizedBox(height: 12),
        AppBanner.text(
          'Interest is paid from the buyer\'s payment at settlement, and the rest of that payment comes to you. '
          'Nothing is taken from you today.',
          kind: BannerKind.info,
        ),
        const SizedBox(height: 12),
        CheckboxListTile(
          contentPadding: EdgeInsets.zero,
          controlAffinity: ListTileControlAffinity.leading,
          value: _consent,
          onChanged: _sending ? null : (v) => setState(() => _consent = v ?? false),
          title: Text(q.consentWording, style: const TextStyle(fontSize: 13)),
        ),
        if (_error != null) ...[const SizedBox(height: 8), AppBanner.text(_error!, kind: BannerKind.bad)],
        const SizedBox(height: 12),
        Row(children: [
          Expanded(
            child: OutlinedButton(onPressed: _sending ? null : () => Navigator.of(context).pop(), child: const Text('Decline')),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: FilledButton(
              onPressed: _consent && !_sending ? _accept : null,
              child: _sending
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : const Text('Accept'),
            ),
          ),
        ]),
      ];

}

class _InvoiceHeader extends StatelessWidget {
  const _InvoiceHeader({required this.invoice});

  final SupplierInvoice invoice;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: AppColors.tealLight, borderRadius: BorderRadius.circular(12)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(invoice.buyerName, style: const TextStyle(fontWeight: FontWeight.w600)),
          const SizedBox(height: 4),
          Text(formatKwacha(invoice.grossAmount), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
          const SizedBox(height: 2),
          Text('Due ${formatDate(invoice.dueDate)} · ${invoice.markId}', style: const TextStyle(color: AppColors.muted, fontSize: 13)),
        ]),
      );
}

class _Row {
  const _Row(this.label, this.amount, {this.strong = false, this.indent = false});
  final String label;
  final String amount;
  final bool strong;
  final bool indent;
}

class _Amounts extends StatelessWidget {
  const _Amounts({required this.rows});

  final List<_Row> rows;

  @override
  Widget build(BuildContext context) => Container(
        decoration: BoxDecoration(border: Border.all(color: AppColors.line), borderRadius: BorderRadius.circular(12)),
        child: Column(children: [
          for (final r in rows)
            Padding(
              padding: EdgeInsets.fromLTRB(r.indent ? 28 : 14, 10, 14, 10),
              child: Row(children: [
                Expanded(
                  child: Text(r.label, style: TextStyle(fontWeight: r.strong ? FontWeight.w600 : FontWeight.w400)),
                ),
                Text(formatKwacha(r.amount), style: TextStyle(fontWeight: r.strong ? FontWeight.w700 : FontWeight.w500)),
              ]),
            ),
        ]),
      );
}
