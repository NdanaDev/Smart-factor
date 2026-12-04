import 'package:flutter/material.dart';

import '../../../core/theme.dart';
import '../../../core/widgets/app_banner.dart';
import '../../buyer/data/buyer_invoice.dart' show formatKwacha;
import '../data/financing_models.dart';
import '../data/financing_service.dart';
import 'payout_wallet_screen.dart';
import 'vat_payment_screen.dart';

/// The supplier's two Zamtel Money wallets, kept visibly separate
/// (docs/ui-mockup.html, "Wallets"): operating (teal) and restricted VAT (slate + lock).
class WalletsTab extends StatefulWidget {
  const WalletsTab({super.key, required this.service});

  final FinancingService service;

  @override
  State<WalletsTab> createState() => _WalletsTabState();
}

class _WalletsTabState extends State<WalletsTab> {
  late Future<Wallets> _wallets = widget.service.wallets();

  Future<void> _refresh() async {
    final next = widget.service.wallets();
    setState(() {
      _wallets = next;
    });
    try {
      await _wallets;
    } catch (_) {/* shown below */}
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<Wallets>(
        future: _wallets,
        builder: (context, snap) {
          if (snap.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
          if (snap.hasError) {
            return Center(
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                Text('Could not load your wallets: ${snap.error}', textAlign: TextAlign.center),
                const SizedBox(height: 12),
                OutlinedButton(onPressed: _refresh, child: const Text('Try again')),
              ]),
            );
          }
          final w = snap.data!;
          return RefreshIndicator(
            onRefresh: _refresh,
            child: ListView(padding: const EdgeInsets.all(16), children: [
              WalletCard.operating(w.operating),
              if (w.operating.held) ...[
                const SizedBox(height: 8),
                AppBanner.text(
                  'Payouts to this wallet are on hold until Zamtel confirms your wallet change. Nothing is lost: '
                  'they wait in the Zamtel escrow.',
                  kind: BannerKind.hold,
                ),
              ],
              const SizedBox(height: 8),
              OutlinedButton.icon(
                icon: const Icon(Icons.swap_horiz, size: 18),
                label: const Text('Change payout wallet'),
                onPressed: () async {
                  await Navigator.of(context).push(MaterialPageRoute(
                      builder: (_) => PayoutWalletScreen(service: widget.service, current: w.operating.isOpen ? w.operating : null)));
                  if (mounted) await _refresh();
                },
              ),
              const SizedBox(height: 8),
              _History(wallet: w.operating),
              const SizedBox(height: 20),
              WalletCard.vat(w.vat),
              const SizedBox(height: 8),
              if (w.vat.isOpen) ...[
                OutlinedButton.icon(
                  icon: const Icon(Icons.account_balance_outlined, size: 18),
                  label: const Text('Pay VAT from this wallet'),
                  onPressed: () async {
                    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => VatPaymentScreen(service: widget.service)));
                    if (mounted) await _refresh();
                  },
                ),
                const SizedBox(height: 8),
              ],
              AppBanner.text(
                'VAT allocation is not VAT owed. This is the VAT charged on your financed invoices; '
                'what you owe ZRA is worked out in your VAT return, after input VAT and adjustments.',
                kind: BannerKind.info,
              ),
              const SizedBox(height: 8),
              _History(wallet: w.vat),
            ]),
          );
        },
      );
}

/// One wallet's balance card. Used on the home tab and the wallets tab.
class WalletCard extends StatelessWidget {
  const WalletCard({super.key, required this.title, required this.caption, required this.colors, required this.wallet, this.locked = false});

  const WalletCard.operating(this.wallet, {super.key})
      : title = 'Operating wallet',
        caption = 'Zamtel Money',
        colors = const [AppColors.teal, AppColors.tealDark],
        locked = false;

  const WalletCard.vat(this.wallet, {super.key})
      : title = 'VAT wallet',
        caption = 'Restricted · tax only',
        colors = const [Color(0xFF455A64), Color(0xFF263238)],
        locked = true;

  final String title;
  final String caption;
  final List<Color> colors;

  /// Null while loading.
  final Wallet? wallet;
  final bool locked;

  @override
  Widget build(BuildContext context) {
    final w = wallet;
    final amount = w == null ? '…' : (w.isOpen ? formatKwacha(w.balance) : 'Not open yet');
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(12),
        gradient: LinearGradient(colors: colors, begin: Alignment.topLeft, end: Alignment.bottomRight),
      ),
      child: DefaultTextStyle(
        style: const TextStyle(color: Colors.white),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Flexible(child: Text(title, style: const TextStyle(fontSize: 12, color: Colors.white70))),
            if (locked) const Padding(padding: EdgeInsets.only(left: 4), child: Icon(Icons.lock, size: 12, color: Colors.white70)),
          ]),
          const SizedBox(height: 4),
          Text(amount, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
          const SizedBox(height: 2),
          Text(w?.number ?? caption, style: const TextStyle(fontSize: 11, color: Colors.white70)),
        ]),
      ),
    );
  }
}

class _History extends StatelessWidget {
  const _History({required this.wallet});

  final Wallet wallet;

  @override
  Widget build(BuildContext context) {
    if (wallet.transactions.isEmpty) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: 8),
        child: Text('No movements yet. The wallet opens with your first advance.', style: TextStyle(color: AppColors.muted, fontSize: 13)),
      );
    }
    return Column(children: [
      for (final t in wallet.transactions)
        ListTile(
          dense: true,
          contentPadding: EdgeInsets.zero,
          title: Text('${t.label}${t.markId == null ? '' : ' · ${t.markId}'}'),
          subtitle: t.reference == null ? null : Text('ref ${t.reference}'),
          trailing: Text(
            '${t.isCredit ? '+' : '−'}${formatKwacha(t.amount)}',
            style: TextStyle(color: t.isCredit ? AppColors.ok : AppColors.ink, fontWeight: FontWeight.w600),
          ),
        ),
    ]);
  }
}
