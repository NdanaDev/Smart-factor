import 'package:flutter/material.dart';

import '../../../core/theme.dart';
import '../../../core/widgets/status_chip.dart';
import '../../buyer/data/buyer_invoice.dart' show formatDate, formatKwacha;
import '../data/financing_models.dart';
import '../data/financing_service.dart';
import 'financing_screen.dart';
import 'offer_screen.dart';

/// The supplier's invoices with their state chips (docs/ui-mockup.html, "Dashboard").
/// A financed invoice opens its tracking; one ready to finance opens the offer;
/// anything else opens the reasons it can't be financed yet.
class SupplierInvoices extends StatefulWidget {
  const SupplierInvoices({super.key, required this.service, this.embedded = false, this.onChanged});

  final FinancingService service;

  /// Inside another scrolling list (the home tab): no own scrolling or refresh.
  final bool embedded;

  /// Called after the supplier comes back from an invoice, so wallets can refresh too.
  final Future<void> Function()? onChanged;

  @override
  State<SupplierInvoices> createState() => SupplierInvoicesState();
}

class SupplierInvoicesState extends State<SupplierInvoices> {
  late Future<List<SupplierInvoice>> _invoices = widget.service.invoices();

  Future<void> reload() async {
    final next = widget.service.invoices();
    setState(() {
      _invoices = next;
    });
    try {
      await _invoices;
    } catch (_) {/* shown below */}
  }

  Future<void> _open(SupplierInvoice invoice) async {
    final f = invoice.financing;
    final live = f != null && !(f.state == FinancingState.declined || f.state == FinancingState.failed);
    await Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => live
          ? FinancingScreen(service: widget.service, financingId: f.id, initial: f)
          : OfferScreen(service: widget.service, invoice: invoice),
    ));
    if (!mounted) return;
    if (widget.onChanged != null) {
      await widget.onChanged!();
    } else {
      await reload();
    }
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<List<SupplierInvoice>>(
        future: _invoices,
        builder: (context, snap) {
          if (snap.connectionState != ConnectionState.done) {
            return const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator()));
          }
          if (snap.hasError) {
            return Padding(
              padding: const EdgeInsets.all(16),
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                Text('Could not load your invoices: ${snap.error}', textAlign: TextAlign.center),
                const SizedBox(height: 12),
                OutlinedButton(onPressed: reload, child: const Text('Try again')),
              ]),
            );
          }
          final invoices = snap.data!;
          if (invoices.isEmpty) return const _Empty();
          final tiles = [for (final i in invoices) _InvoiceTile(invoice: i, onTap: () => _open(i))];
          if (widget.embedded) return Column(children: tiles);
          return RefreshIndicator(onRefresh: reload, child: ListView(padding: const EdgeInsets.all(8), children: tiles));
        },
      );
}

class _InvoiceTile extends StatelessWidget {
  const _InvoiceTile({required this.invoice, required this.onTap});

  final SupplierInvoice invoice;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => ListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: 4),
        leading: const Icon(Icons.receipt_long, color: AppColors.teal),
        title: Text(invoice.invoiceNumber, style: const TextStyle(fontWeight: FontWeight.w600)),
        subtitle: Text('${invoice.buyerName}${invoice.dueDate.isEmpty ? '' : ' · due ${formatDate(invoice.dueDate)}'}'),
        trailing: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            Text(formatKwacha(invoice.grossAmount), style: const TextStyle(fontWeight: FontWeight.w600)),
            const SizedBox(height: 4),
            StatusChip(invoice.label, tone: _tone(invoice)),
          ],
        ),
        onTap: onTap,
      );

  static ChipTone _tone(SupplierInvoice i) {
    final f = i.financing;
    if (f != null && !(f.state == FinancingState.declined || f.state == FinancingState.failed)) {
      return switch (f.state) {
        FinancingState.settled => ChipTone.ok,
        FinancingState.onHold => ChipTone.hold,
        FinancingState.referred || FinancingState.underReview => ChipTone.review,
        FinancingState.overdue => ChipTone.warn,
        _ => ChipTone.teal,
      };
    }
    if (i.canRequest) return ChipTone.ok;
    return switch (i.status) {
      'verification_failed' || 'disputed' => ChipTone.bad,
      'frozen' => ChipTone.hold,
      'overdue' => ChipTone.warn,
      'settled' => ChipTone.ok,
      _ => ChipTone.info,
    };
  }
}

class _Empty extends StatelessWidget {
  const _Empty();

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(vertical: 28, horizontal: 16),
        decoration: BoxDecoration(border: Border.all(color: AppColors.line), borderRadius: BorderRadius.circular(12)),
        child: const Column(children: [
          Icon(Icons.receipt_long, size: 36, color: AppColors.muted),
          SizedBox(height: 8),
          Text('No invoices yet', style: TextStyle(fontWeight: FontWeight.w600)),
          SizedBox(height: 4),
          Text(
            'Add a ZRA Smart Invoice by QR code or Mark ID. Once your buyer confirms it, you can get paid early.',
            textAlign: TextAlign.center,
            style: TextStyle(color: AppColors.muted, fontSize: 13),
          ),
        ]),
      );
}
