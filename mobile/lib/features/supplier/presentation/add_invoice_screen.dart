import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../../core/money_input.dart';
import '../../../core/theme.dart';
import '../../../core/widgets/app_banner.dart';
import '../../../core/widgets/simulation.dart';
import '../../buyer/data/buyer_invoice.dart';
import '../../financing/data/financing_service.dart';

/// Add a ZRA Smart Invoice (docs/ui-mockup.html, "2 · Add an invoice"; FR-C).
///
/// The supplier types the Mark ID, the buyer's TPIN and the total; the API checks
/// them against the ZRA VSDC (SIMULATION) and stores the result. Verified: every
/// value shown comes from the ZRA record. Rejected: always a clear reason (not
/// found, bad signature, details that don't match, already registered).
class AddInvoiceScreen extends StatefulWidget {
  const AddInvoiceScreen({super.key, required this.service});

  final FinancingService service;

  @override
  State<AddInvoiceScreen> createState() => _AddInvoiceScreenState();
}

class _AddInvoiceScreenState extends State<AddInvoiceScreen> {
  final _mark = TextEditingController();
  final _tpin = TextEditingController();
  final _total = TextEditingController();
  bool _busy = false;
  FinancingException? _error;
  String? _inputError;
  BuyerInvoice? _verified;

  @override
  void dispose() {
    _mark.dispose();
    _tpin.dispose();
    _total.dispose();
    super.dispose();
  }

  Future<void> _check() async {
    final mark = _mark.text.trim().toUpperCase();
    final tpin = _tpin.text.trim();
    final total = normaliseAmountInput(_total.text);
    final problem = mark.length < 3
        ? 'Enter the Mark ID from the invoice, like ZRA-MK-000123'
        : !RegExp(r'^\d{10}$').hasMatch(tpin)
            ? "The buyer's TPIN is 10 digits"
            : total == null
                ? 'Enter the invoice total, like 116000.00'
                : null;
    setState(() {
      _inputError = problem;
      _error = null;
    });
    if (problem != null) return;

    setState(() => _busy = true);
    try {
      final invoice = await widget.service.addInvoice(markId: mark, buyerTpin: tpin, grossAmount: total!);
      if (mounted) setState(() => _verified = invoice);
    } on FinancingException catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(_verified == null ? 'Add invoice' : 'Invoice found'),
        actions: const [SimulationAction()],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: _verified == null ? _form() : _found(_verified!),
      ),
    );
  }

  List<Widget> _form() => [
        const Text('Type the details from your ZRA Smart Invoice. We check them with ZRA.',
            style: TextStyle(color: AppColors.muted)),
        const SizedBox(height: 16),
        TextField(
          key: const Key('mark-id'),
          controller: _mark,
          enabled: !_busy,
          textCapitalization: TextCapitalization.characters,
          decoration: const InputDecoration(labelText: 'Mark ID', hintText: 'ZRA-MK-000123'),
        ),
        const SizedBox(height: 12),
        TextField(
          key: const Key('buyer-tpin'),
          controller: _tpin,
          enabled: !_busy,
          keyboardType: TextInputType.number,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(10)],
          decoration: const InputDecoration(labelText: 'Buyer TPIN', hintText: '1000000002'),
        ),
        const SizedBox(height: 12),
        TextField(
          key: const Key('invoice-total'),
          controller: _total,
          enabled: !_busy,
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          decoration: const InputDecoration(labelText: 'Invoice total (K)', hintText: '116000.00'),
        ),
        if (_inputError != null) ...[const SizedBox(height: 10), AppBanner.text(_inputError!, kind: BannerKind.warn)],
        if (_error != null) ...[const SizedBox(height: 10), _Rejected(error: _error!)],
        const SizedBox(height: 16),
        FilledButton(
          onPressed: _busy ? null : _check,
          child: _busy
              ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
              : const Text('Check with ZRA'),
        ),
        const SizedBox(height: 12),
        const SimulationNote('Invoices are checked against a test copy of the ZRA VSDC, not the real one.'),
      ];

  List<Widget> _found(BuyerInvoice inv) => [
        AppBanner.text('Verified with ZRA. Signature valid, buyer and amount match.', kind: BannerKind.ok),
        const SizedBox(height: 12),
        _row('Invoice', inv.invoiceNumber),
        _row('Mark ID', inv.markId),
        _row('Buyer', inv.buyerName.isEmpty ? inv.buyerTpin : inv.buyerName),
        _row('Issued · Due', '${formatDate(inv.issueDate)} · ${formatDate(inv.dueDate)}'),
        const Divider(height: 20),
        _row('Net', formatKwacha(inv.netAmount)),
        _row('VAT', formatKwacha(inv.vatAmount)),
        _row('Total', formatKwacha(inv.grossAmount), bold: true),
        const SizedBox(height: 12),
        AppBanner.text(
          'Your buyer is asked to confirm delivery and commit to pay. Once they do, you can get paid early.',
          kind: BannerKind.info,
        ),
        const SizedBox(height: 16),
        FilledButton(onPressed: () => Navigator.of(context).pop(true), child: const Text('Done')),
      ];

  Widget _row(String label, String value, {bool bold = false}) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SizedBox(width: 100, child: Text(label, style: const TextStyle(color: AppColors.muted))),
          Expanded(child: Text(value, style: TextStyle(fontWeight: bold ? FontWeight.w700 : FontWeight.w500))),
        ]),
      );
}

/// Why ZRA or Smart-Factor refused the invoice, in plain words (docs/ui-mockup.html, "Rejected").
class _Rejected extends StatelessWidget {
  const _Rejected({required this.error});

  final FinancingException error;

  static const _labels = {'gross_amount': 'the total', 'buyer_tpin': "the buyer's TPIN", 'vat_amount': 'the VAT', 'issue_date': 'the date'};

  @override
  Widget build(BuildContext context) {
    final e = error;
    final (title, detail) = switch (e.code) {
      'MISMATCH' => (
          "Doesn't match the ZRA record.",
          'Check ${e.fields.map((f) => _labels[f] ?? f).join(' and ')} on your invoice, then try again.',
        ),
      'INVOICE_NOT_FOUND' => ('Mark ID not found.', e.message),
      'SIGNATURE_INVALID' => ('Signature check failed.', e.message),
      'DUPLICATE_MARK_ID' => ('Already registered.', 'This invoice is already on Smart-Factor, so it can\'t be added again.'),
      'VSDC_UNAVAILABLE' => ('ZRA is not answering.', 'Nothing was saved. Try again in a moment.'),
      _ => ("Couldn't add this invoice.", e.message),
    };
    return AppBanner(
      kind: e.code == 'VSDC_UNAVAILABLE' ? BannerKind.warn : BannerKind.bad,
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(title, style: const TextStyle(fontWeight: FontWeight.w700)),
        const SizedBox(height: 2),
        Text(detail),
      ]),
    );
  }
}
