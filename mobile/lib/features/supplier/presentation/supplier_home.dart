import 'package:flutter/material.dart';

import '../../../core/theme.dart';
import '../../../core/widgets/app_banner.dart';
import '../../../core/widgets/simulation.dart';
import '../../auth/data/auth_models.dart';
import '../../financing/data/financing_models.dart';
import '../../financing/data/financing_service.dart';
import '../../financing/presentation/supplier_invoices.dart';
import '../../financing/presentation/wallets_screen.dart';
import '../../home/account_button.dart';
import 'add_invoice_screen.dart';

/// Supplier home (docs/ui-mockup.html, "Dashboard"): the two wallets kept
/// visibly separate, then the invoices, each with its state. An invoice the
/// buyer has committed to pay opens "Get paid early" (Module 3).
class SupplierHome extends StatefulWidget {
  const SupplierHome({super.key, required this.profile, required this.financing});

  final Profile profile;

  /// Invoices, financing and wallets for the signed-in supplier.
  final FinancingService financing;

  @override
  State<SupplierHome> createState() => _SupplierHomeState();
}

class _SupplierHomeState extends State<SupplierHome> {
  int _tab = 0;

  @override
  Widget build(BuildContext context) {
    final business = widget.profile.business;
    final pages = [
      _HomeTab(business: business, service: widget.financing),
      SupplierInvoices(service: widget.financing),
      WalletsTab(service: widget.financing),
      const _ComingSoon(
          icon: Icons.chat_bubble_outline,
          title: 'Assistant',
          text: 'Ask about an invoice, your wallets or your next VAT return.'),
    ];
    return Scaffold(
      appBar: AppBar(
        title: Text(business?.name ?? 'Supplier'),
        actions: const [SimulationAction(), AccountButton()],
      ),
      body: pages[_tab],
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab,
        onDestinationSelected: (i) => setState(() => _tab = i),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.home_outlined), selectedIcon: Icon(Icons.home), label: 'Home'),
          NavigationDestination(icon: Icon(Icons.receipt_long_outlined), selectedIcon: Icon(Icons.receipt_long), label: 'Invoices'),
          NavigationDestination(
              icon: Icon(Icons.account_balance_wallet_outlined),
              selectedIcon: Icon(Icons.account_balance_wallet),
              label: 'Wallets'),
          NavigationDestination(icon: Icon(Icons.chat_bubble_outline), selectedIcon: Icon(Icons.chat_bubble), label: 'Assistant'),
        ],
      ),
    );
  }
}

class _HomeTab extends StatefulWidget {
  const _HomeTab({required this.business, required this.service});

  final Business? business;
  final FinancingService service;

  @override
  State<_HomeTab> createState() => _HomeTabState();
}

class _HomeTabState extends State<_HomeTab> {
  late Future<Wallets> _wallets = widget.service.wallets();
  final _invoices = GlobalKey<SupplierInvoicesState>();

  Future<void> _refresh() async {
    final next = widget.service.wallets();
    setState(() {
      _wallets = next;
    });
    await _invoices.currentState?.reload();
  }

  @override
  Widget build(BuildContext context) {
    final b = widget.business;
    return RefreshIndicator(
      onRefresh: _refresh,
      child: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if (b != null && !b.isVerified) ...[
          const AppBanner(
            kind: BannerKind.warn,
            child: Text.rich(TextSpan(children: [
              TextSpan(text: 'Your account is '),
              TextSpan(text: 'Pending review', style: TextStyle(fontWeight: FontWeight.w700)),
              TextSpan(text: ' until a ZRA-Admin checks your TPIN. You can add invoices, but not request financing.'),
            ])),
          ),
          const SizedBox(height: 12),
        ] else if (b != null && !b.isCompliant) ...[
          AppBanner.text(
            "ZRA lists your business as non-compliant, so you can't request new financing. "
            'Contact ZRA to resolve it.',
            kind: BannerKind.bad,
          ),
          const SizedBox(height: 12),
        ],
        FutureBuilder<Wallets>(
          future: _wallets,
          builder: (context, snap) {
            final w = snap.data;
            return Row(children: [
              Expanded(child: WalletCard.operating(snap.hasError ? null : w?.operating)),
              const SizedBox(width: 8),
              Expanded(child: WalletCard.vat(snap.hasError ? null : w?.vat)),
            ]);
          },
        ),
        const SizedBox(height: 12),
        AppBanner.text(
          'The VAT wallet holds an allocation; what you owe is set by your VAT return.',
          kind: BannerKind.info,
          icon: Icons.event_outlined,
        ),
        const SizedBox(height: 16),
        Row(
          children: [
            const Expanded(child: Text('Invoices', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15))),
            FilledButton.icon(
              style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8)),
              onPressed: () async {
                final added = await Navigator.of(context).push<bool>(
                    MaterialPageRoute(builder: (_) => AddInvoiceScreen(service: widget.service)));
                if (added == true && mounted) await _refresh();
              },
              icon: const Icon(Icons.add, size: 18),
              label: const Text('Add invoice'),
            ),
          ],
        ),
        const SizedBox(height: 8),
        SupplierInvoices(key: _invoices, service: widget.service, embedded: true, onChanged: _refresh),
      ],
      ),
    );
  }
}

class _ComingSoon extends StatelessWidget {
  const _ComingSoon({required this.icon, required this.title, required this.text});

  final IconData icon;
  final String title;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 40, color: AppColors.muted),
            const SizedBox(height: 10),
            Text(title, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
            const SizedBox(height: 6),
            Text(text, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)),
            const SizedBox(height: 6),
            const Text('Coming in a later release.', style: TextStyle(color: AppColors.muted, fontSize: 12)),
          ],
        ),
      ),
    );
  }
}
