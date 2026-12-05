import 'package:flutter/material.dart';

import '../../../core/widgets/app_banner.dart';
import '../../../core/widgets/simulation.dart';
import '../data/buyer_invoice.dart';
import '../data/buyer_service.dart';

/// Buyer reviews one invoice and chooses: confirm delivery (then commit to
/// pay), dispute, or ask a question. See docs/flows.md, "3. Buyer confirms".
class InvoiceReviewScreen extends StatefulWidget {
  const InvoiceReviewScreen({
    super.key,
    required this.service,
    required this.invoice,
  });

  final BuyerService service;
  final BuyerInvoice invoice;

  @override
  State<InvoiceReviewScreen> createState() => _InvoiceReviewScreenState();
}

class _InvoiceReviewScreenState extends State<InvoiceReviewScreen> {
  late BuyerInvoice _invoice = widget.invoice;
  String? _error;
  bool _busy = false;

  /// Set once Zamtel has accepted the payment (Module 3).
  BuyerPayment? _payment;

  Future<void> _run(Future<BuyerInvoice> Function() action) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final updated = await action();
      if (mounted) setState(() => _invoice = updated);
    } on BuyerException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _confirmDelivery() async {
    await _run(() => widget.service.confirmDelivery(_invoice.markId));
    if (_invoice.decision == BuyerDecision.deliveryConfirmed) {
      await _commitToPay();
    }
  }

  Future<void> _commitToPay() async {
    if (!mounted) return;
    final yes = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Commit to pay'),
        content: Text(
          'Commit to pay ${formatKwacha(_invoice.grossAmount)} to '
          '${_invoice.supplierName} on ${formatDate(_invoice.dueDate)}?',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Not now'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Commit'),
          ),
        ],
      ),
    );
    if (yes != true) return;
    await _run(() => widget.service.commitToPay(_invoice.markId));
  }

  /// Pay into the Zamtel escrow (Module 3, SIMULATION). The amount is what the API says is owed.
  Future<void> _pay() async {
    final yes = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Pay this invoice'),
        content: Text(
          'Pay ${formatKwacha(_invoice.grossAmount)} for ${_invoice.invoiceNumber} from your Zamtel Money wallet '
          'into the Zamtel escrow? It is released to ${_invoice.supplierName} and its financing partner.',
        ),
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
      final payment = await widget.service.pay(_invoice.markId);
      if (mounted) setState(() => _payment = payment);
    } on BuyerException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _dispute() async {
    final reason = await _askText(
      title: 'Dispute this invoice',
      label: 'Reason (e.g. goods not delivered)',
      action: 'Dispute',
    );
    if (reason == null) return;
    await _run(() => widget.service.dispute(_invoice.markId, reason: reason));
  }

  Future<void> _askQuestion() async {
    final question = await _askText(
      title: 'Ask the supplier',
      label: 'Your question',
      action: 'Send',
    );
    if (question == null) return;
    await _run(() => widget.service.askQuestion(_invoice.markId, question: question));
  }

  Future<String?> _askText({
    required String title,
    required String label,
    required String action,
  }) {
    final controller = TextEditingController();
    return showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: TextField(
          controller: controller,
          autofocus: true,
          maxLines: 3,
          decoration: InputDecoration(labelText: label),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, controller.text),
            child: Text(action),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final inv = _invoice;
    final decision = inv.decision;
    final canDecide = decision == BuyerDecision.pending ||
        decision == BuyerDecision.questioned;

    return Scaffold(
      appBar: AppBar(
        title: Text(inv.invoiceNumber),
        actions: const [
          Padding(
            padding: EdgeInsets.only(right: 12),
            child: Center(child: SimulationBadge()),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          _row('Supplier', '${inv.supplierName} (TPIN ${inv.supplierTpin})'),
          _row('Buyer', '${inv.buyerName} (TPIN ${inv.buyerTpin})'),
          _row('Mark ID', inv.markId),
          _row('Issued', formatDate(inv.issueDate)),
          _row('Due', formatDate(inv.dueDate)),
          const Divider(),
          _row('Net', formatKwacha(inv.netAmount)),
          _row('VAT', formatKwacha(inv.vatAmount)),
          _row('Total', formatKwacha(inv.grossAmount), bold: true),
          const Divider(),
          _row('Status', decision.label, bold: true),
          if (inv.decidedAt != null) _row('Recorded', _time(inv.decidedAt!)),
          if (inv.note != null) _row('Note', inv.note!),
          if (_error != null) ...[
            const SizedBox(height: 12),
            Text(_error!, style: const TextStyle(color: Colors.red)),
          ],
          const SizedBox(height: 24),
          if (canDecide) ...[
            FilledButton(
              onPressed: _busy ? null : _confirmDelivery,
              child: const Text('Confirm delivery'),
            ),
            const SizedBox(height: 8),
            OutlinedButton(
              onPressed: _busy ? null : _dispute,
              child: const Text('Dispute'),
            ),
            const SizedBox(height: 8),
            TextButton(
              onPressed: _busy ? null : _askQuestion,
              child: const Text('Ask a question'),
            ),
          ],
          if (decision == BuyerDecision.deliveryConfirmed)
            FilledButton(
              onPressed: _busy ? null : _commitToPay,
              child: Text('Commit to pay ${formatKwacha(inv.grossAmount)}'),
            ),
          ..._paySection(inv),
        ],
      ),
    );
  }

  /// Module 3: paying the invoice once it's financed.
  List<Widget> _paySection(BuyerInvoice inv) {
    final payment = _payment;
    if (payment != null) {
      return [
        AppBanner.text(
          'Payment sent: ${formatKwacha(payment.amount)}${payment.reference == null ? '' : ' · ref ${payment.reference}'}. '
          'Zamtel confirms it in a few seconds.',
          kind: BannerKind.ok,
        ),
      ];
    }
    if (inv.paid) return [AppBanner.text('Paid. Thank you.', kind: BannerKind.ok)];
    if (!inv.payable) return const [];
    return [
      if (inv.status == 'overdue')
        AppBanner.text('The due date (${formatDate(inv.dueDate)}) has passed. Please pay as soon as you can.', kind: BannerKind.warn),
      const SizedBox(height: 8),
      FilledButton(
        onPressed: _busy ? null : _pay,
        child: Text('Pay ${formatKwacha(inv.grossAmount)}'),
      ),
      const SizedBox(height: 8),
      const SimulationNote('Payments go through the Zamtel Money test service. No real money moves.'),
    ];
  }

  Widget _row(String label, String value, {bool bold = false}) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(width: 90, child: Text(label)),
          Expanded(
            child: Text(
              value,
              style: bold ? const TextStyle(fontWeight: FontWeight.bold) : null,
            ),
          ),
        ],
      ),
    );
  }

  String _time(DateTime t) {
    String two(int n) => n.toString().padLeft(2, '0');
    return '${t.day}/${t.month}/${t.year} ${two(t.hour)}:${two(t.minute)}';
  }
}
