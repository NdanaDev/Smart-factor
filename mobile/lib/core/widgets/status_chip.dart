import 'package:flutter/material.dart';

import '../theme.dart';

enum ChipTone { ok, info, teal, warn, bad, hold, review, grey }

/// Small rounded state label (docs/ui-mockup.html, "States & shared components").
class StatusChip extends StatelessWidget {
  const StatusChip(this.label, {super.key, required this.tone});

  final String label;
  final ChipTone tone;

  /// Account state after the TPIN check: Verified or Pending review.
  factory StatusChip.tpin(String tpinStatus) => switch (tpinStatus) {
        'verified' => const StatusChip('Verified', tone: ChipTone.ok),
        'rejected' => const StatusChip('Rejected', tone: ChipTone.bad),
        _ => const StatusChip('Pending review', tone: ChipTone.warn),
      };

  /// Supplier compliance, set by the ZRA-Admin.
  factory StatusChip.compliance(String complianceStatus) => switch (complianceStatus) {
        'compliant' => const StatusChip('Compliant', tone: ChipTone.ok),
        'non_compliant' => const StatusChip('Non-compliant', tone: ChipTone.bad),
        _ => const StatusChip('Unknown', tone: ChipTone.grey),
      };

  @override
  Widget build(BuildContext context) {
    final (bg, fg) = switch (tone) {
      ChipTone.ok => (AppColors.okLight, AppColors.ok),
      ChipTone.info => (AppColors.infoLight, AppColors.info),
      ChipTone.teal => (AppColors.tealLight, AppColors.tealDark),
      ChipTone.warn => (AppColors.warnLight, AppColors.warn),
      ChipTone.bad => (AppColors.badLight, AppColors.bad),
      ChipTone.hold => (AppColors.holdLight, AppColors.hold),
      ChipTone.review => (AppColors.reviewLight, AppColors.review),
      ChipTone.grey => (const Color(0xFFEEEEEE), const Color(0xFF555555)),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(10)),
      child: Text(label, style: TextStyle(color: fg, fontSize: 11.5, fontWeight: FontWeight.w600)),
    );
  }
}
