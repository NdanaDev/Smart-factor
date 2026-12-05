import 'package:flutter/material.dart';

import '../data/buyer_invoice.dart';
import '../data/buyer_service.dart';
import 'invoice_review_screen.dart';
import 'simulation_badge.dart';

/// Buyer dashboard (Module 2): invoices suppliers have sent to this buyer.
///
/// [service] knows the signed-in buyer; [buyerName] is their business name,
/// shown as the title.
class BuyerHome extends StatefulWidget {
  const BuyerHome({
    super.key,
    required this.service,
    required this.buyerName,
    this.actions = const [],
  });

  final BuyerService service;
  final String buyerName;

  /// Extra app-bar actions after the SIMULATION badge, e.g. the account button.
  final List<Widget> actions;

  @override
  State<BuyerHome> createState() => _BuyerHomeState();
}

class _BuyerHomeState extends State<BuyerHome> {
  late Future<List<BuyerInvoice>> _invoices;

  @override
  void initState() {
    super.initState();
    _load();
  }

  void _load() {
    _invoices = widget.service.invoices();
  }

  /// Pull to refresh: suppliers add invoices at any time.
  Future<void> _refresh() async {
    setState(_load);
    try {
      await _invoices;
    } catch (_) {
      // Shown by the FutureBuilder.
    }
  }

  Future<void> _open(BuyerInvoice invoice) async {
    await Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => InvoiceReviewScreen(
        service: widget.service,
        invoice: invoice,
      ),
    ));
    if (mounted) setState(_load);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.buyerName),
        actions: [
          const Padding(
            padding: EdgeInsets.only(right: 12),
            child: Center(child: SimulationBadge()),
          ),
          ...widget.actions,
        ],
      ),
      body: FutureBuilder<List<BuyerInvoice>>(
        future: _invoices,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snapshot.hasError) {
            return Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text('Could not load invoices: ${snapshot.error}', textAlign: TextAlign.center),
                  const SizedBox(height: 12),
                  OutlinedButton(onPressed: () => setState(_load), child: const Text('Try again')),
                ],
              ),
            );
          }
          final invoices = snapshot.data!;
          if (invoices.isEmpty) {
            return const Center(child: Text('No invoices waiting for you.'));
          }
          final waiting = invoices.where((i) => i.decision.needsAction).length;
          return RefreshIndicator(
            onRefresh: _refresh,
            child: ListView(
            children: [
              Padding(
                padding: const EdgeInsets.all(16),
                child: Text(
                  waiting == 0
                      ? 'Nothing needs your action.'
                      : '$waiting invoice${waiting == 1 ? '' : 's'} need${waiting == 1 ? 's' : ''} your decision',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
              ),
              for (final invoice in invoices)
                ListTile(
                  title: Text('${invoice.supplierName} · ${invoice.invoiceNumber}'),
                  subtitle: Text(
                      '${formatKwacha(invoice.grossAmount)} · due ${formatDate(invoice.dueDate)}'),
                  trailing: Chip(label: Text(invoice.decision.label)),
                  onTap: () => _open(invoice),
                ),
            ],
            ),
          );
        },
      ),
    );
  }
}
