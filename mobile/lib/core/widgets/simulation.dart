import 'package:flutter/material.dart';

import '../theme.dart';

/// Required on every screen that uses mock ZRA, Zamtel or lender data (BR-12).
class SimulationBadge extends StatelessWidget {
  const SimulationBadge({super.key});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: AppColors.simBg,
        border: Border.all(color: AppColors.simBorder),
        borderRadius: BorderRadius.circular(4),
      ),
      child: const Text(
        'SIMULATION',
        style: TextStyle(
          color: AppColors.simText,
          fontWeight: FontWeight.w700,
          fontSize: 11,
          letterSpacing: 0.4,
        ),
      ),
    );
  }
}

/// The badge placed in an AppBar's actions.
class SimulationAction extends StatelessWidget {
  const SimulationAction({super.key});

  @override
  Widget build(BuildContext context) =>
      const Padding(padding: EdgeInsets.only(right: 12), child: Center(child: SimulationBadge()));
}

/// A longer simulation notice, e.g. "SMS codes are shown in the Africa's Talking test simulator".
class SimulationNote extends StatelessWidget {
  const SimulationNote(this.message, {super.key});

  final String message;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(10, 8, 10, 8),
      decoration: const BoxDecoration(
        color: AppColors.simBg,
        borderRadius: BorderRadius.all(Radius.circular(6)),
        border: Border(left: BorderSide(color: AppColors.simBorder, width: 4)),
      ),
      child: Text.rich(
        TextSpan(children: [
          const TextSpan(text: 'SIMULATION: ', style: TextStyle(fontWeight: FontWeight.w700)),
          TextSpan(text: message),
        ]),
        style: const TextStyle(color: AppColors.simNoteText, fontSize: 13, height: 1.4),
      ),
    );
  }
}
