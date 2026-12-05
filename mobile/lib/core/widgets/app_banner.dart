import 'package:flutter/material.dart';

import '../theme.dart';

enum BannerKind { ok, info, warn, bad, hold }

/// Plain-language notice: every error or exception gets one (docs/ui-mockup.html, "Banner").
class AppBanner extends StatelessWidget {
  const AppBanner({super.key, required this.kind, required this.child, this.icon});

  /// A banner with plain text.
  AppBanner.text(String text, {super.key, required this.kind, this.icon}) : child = Text(text);

  final BannerKind kind;
  final Widget child;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final (bg, fg, defaultIcon) = switch (kind) {
      BannerKind.ok => (AppColors.okLight, const Color(0xFF1B5E20), Icons.check_circle_outline),
      BannerKind.info => (AppColors.infoLight, const Color(0xFF0D3C78), Icons.info_outline),
      BannerKind.warn => (AppColors.warnLight, const Color(0xFF6D4100), Icons.info_outline),
      BannerKind.bad => (AppColors.badLight, const Color(0xFF7F1D1D), Icons.error_outline),
      BannerKind.hold => (AppColors.holdLight, const Color(0xFF4A148C), Icons.pause_circle_outline),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(10)),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon ?? defaultIcon, size: 18, color: fg),
          const SizedBox(width: 8),
          Expanded(
            child: DefaultTextStyle.merge(style: TextStyle(color: fg, fontSize: 13, height: 1.45), child: child),
          ),
        ],
      ),
    );
  }
}
