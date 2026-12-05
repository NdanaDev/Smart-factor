import 'package:flutter/material.dart';

import '../../core/theme.dart';
import '../../core/widgets/status_chip.dart';
import '../auth/data/auth_controller.dart';

/// App-bar button that opens the signed-in account and the Sign out action.
class AccountButton extends StatelessWidget {
  const AccountButton({super.key});

  @override
  Widget build(BuildContext context) {
    return IconButton(
      key: const Key('account'),
      tooltip: 'Account',
      icon: const Icon(Icons.account_circle_outlined),
      onPressed: () => showModalBottomSheet<void>(
        context: context,
        showDragHandle: true,
        builder: (_) => const AccountSheet(),
      ),
    );
  }
}

class AccountSheet extends StatelessWidget {
  const AccountSheet({super.key});

  @override
  Widget build(BuildContext context) {
    final session = AuthScope.of(context).session;
    if (session == null) return const SizedBox.shrink();
    final user = session.user;
    final business = session.business;

    Widget row(String label, String? value) => value == null
        ? const SizedBox.shrink()
        : Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Row(children: [
              Text(label, style: const TextStyle(color: AppColors.muted)),
              const Spacer(),
              Flexible(child: Text(value, textAlign: TextAlign.right, overflow: TextOverflow.ellipsis)),
            ]),
          );

    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(business?.name ?? user.role.label,
                style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
            const SizedBox(height: 4),
            Text(user.role.label, style: const TextStyle(color: AppColors.muted)),
            const SizedBox(height: 12),
            row('Email', user.email),
            row('Phone', user.phone),
            if (business != null) ...[
              row('TPIN', business.tpin),
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Row(children: [
                  const Text('Account', style: TextStyle(color: AppColors.muted)),
                  const Spacer(),
                  StatusChip.tpin(business.tpinStatus),
                  const SizedBox(width: 6),
                  StatusChip.compliance(business.complianceStatus),
                ]),
              ),
            ],
            const SizedBox(height: 20),
            OutlinedButton.icon(
              key: const Key('sign-out'),
              style: OutlinedButton.styleFrom(
                foregroundColor: AppColors.bad,
                side: const BorderSide(color: AppColors.bad),
              ),
              icon: const Icon(Icons.logout),
              label: const Text('Sign out'),
              onPressed: () => confirmSignOut(context),
            ),
          ],
        ),
      ),
    );
  }
}

/// Asks, then signs out on the server and on this device.
Future<void> confirmSignOut(BuildContext context) async {
  final auth = AuthScope.read(context);
  final navigator = Navigator.of(context);
  final yes = await showDialog<bool>(
    context: context,
    builder: (dialogContext) => AlertDialog(
      title: const Text('Sign out?'),
      content: const Text("You'll need your PIN to sign in again."),
      actions: [
        TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Cancel')),
        FilledButton(
          key: const Key('confirm-sign-out'),
          onPressed: () => Navigator.pop(dialogContext, true),
          child: const Text('Sign out'),
        ),
      ],
    ),
  );
  if (yes != true) return;
  navigator.popUntil((r) => r.isFirst);
  await auth.logout();
}
