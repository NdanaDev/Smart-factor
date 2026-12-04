import 'package:flutter/material.dart';

import '../../../core/roles.dart';
import '../../../core/theme.dart';
import '../../../core/widgets/simulation.dart';
import '../../auth/data/auth_models.dart';
import '../../home/account_button.dart';

/// Zamtel-Admin and ZRA-Admin home: the dashboard shell from docs/ui-mockup.html
/// (side menu on wide screens, drawer on phones). The pages behind each menu
/// item need their API slices first.
class AdminHome extends StatefulWidget {
  const AdminHome({super.key, required this.profile});

  final Profile profile;

  @override
  State<AdminHome> createState() => _AdminHomeState();
}

class _AdminHomeState extends State<AdminHome> {
  int _selected = 0;

  static const _zamtel = [
    (Icons.dashboard_outlined, 'Dashboard', 'Advances outstanding, interest earned, escrow balance and what needs action.'),
    (Icons.playlist_add_check, 'Lending queue', 'Approve or reject each financing request, with the terms from the rules engine.'),
    (Icons.account_balance_outlined, 'Escrow & settlement', 'Buyer payments into escrow, payout legs and reconciliation checks.'),
    (Icons.pause_circle_outline, 'Held payouts', 'Release payouts held after a wallet change, once the supplier re-verifies.'),
    (Icons.error_outline, 'Failed payments', 'Retry failed legs and follow up part payments.'),
    (Icons.manage_accounts_outlined, 'Accounts', 'Create buyer accounts; suspend or reactivate accounts with a reason.'),
    (Icons.link, 'Audit log', 'Every state change, hash-chained.'),
  ];

  static const _zra = [
    (Icons.dashboard_outlined, 'Overview', 'Oversight at a glance: verification, VAT and open reviews.'),
    (Icons.verified_user_outlined, 'TPINs & compliance', 'Confirm or reject TPINs pending review, and set supplier compliance.'),
    (Icons.receipt_outlined, 'VAT oversight', 'VAT allocated in restricted wallets against VAT paid through returns.'),
    (Icons.rate_review_outlined, 'Reviews', 'Credit notes after financing, failed verifications and unusually large invoices.'),
    (Icons.link, 'Audit log', 'Every state change, with the hash-chain check.'),
  ];

  @override
  Widget build(BuildContext context) {
    final role = widget.profile.user.role;
    final items = role == AppRole.zamtelAdmin ? _zamtel : _zra;
    final (icon, title, text) = items[_selected];
    final wide = MediaQuery.sizeOf(context).width >= 840;

    final menu = _SideMenu(
      role: role,
      items: [for (final i in items) (i.$1, i.$2)],
      selected: _selected,
      onSelect: (i) {
        setState(() => _selected = i);
        if (!wide) Navigator.of(context).maybePop();
      },
    );

    final body = Padding(
      padding: const EdgeInsets.all(24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (wide)
            Row(children: [
              Expanded(child: Text(title, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w600))),
              const SimulationBadge(),
              const SizedBox(width: 8),
              const AccountButton(),
            ]),
          if (wide) const SizedBox(height: 16),
          Expanded(
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 440),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(icon, size: 44, color: AppColors.muted),
                    const SizedBox(height: 10),
                    Text(title, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
                    const SizedBox(height: 6),
                    Text(text, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)),
                    const SizedBox(height: 6),
                    const Text('Coming in a later release.', style: TextStyle(color: AppColors.muted, fontSize: 12)),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );

    if (wide) {
      return Scaffold(body: Row(children: [menu, const VerticalDivider(width: 1), Expanded(child: body)]));
    }
    return Scaffold(
      appBar: AppBar(title: Text(title), actions: const [SimulationAction(), AccountButton()]),
      drawer: Drawer(child: menu),
      body: body,
    );
  }
}

class _SideMenu extends StatelessWidget {
  const _SideMenu({required this.role, required this.items, required this.selected, required this.onSelect});

  final AppRole role;
  final List<(IconData, String)> items;
  final int selected;
  final ValueChanged<int> onSelect;

  @override
  Widget build(BuildContext context) {
    // Material, not a coloured Container: the menu items paint their selected
    // highlight and tap ripple on it, so they stay visible.
    return SizedBox(
      width: 230,
      child: Material(
      color: const Color(0xFFFAFAFA),
      child: SafeArea(
        child: ListView(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 14),
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(10, 4, 10, 14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('Smart-Factor',
                      style: TextStyle(fontWeight: FontWeight.w700, color: AppColors.tealDark, fontSize: 16)),
                  Text(role.label, style: const TextStyle(color: AppColors.muted, fontSize: 12)),
                ],
              ),
            ),
            for (var i = 0; i < items.length; i++)
              ListTile(
                dense: true,
                selected: i == selected,
                selectedColor: AppColors.tealDark,
                selectedTileColor: AppColors.tealLight,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                leading: Icon(items[i].$1, size: 20),
                title: Text(items[i].$2, style: TextStyle(fontWeight: i == selected ? FontWeight.w600 : null)),
                onTap: () => onSelect(i),
              ),
          ],
        ),
      ),
      ),
    );
  }
}
