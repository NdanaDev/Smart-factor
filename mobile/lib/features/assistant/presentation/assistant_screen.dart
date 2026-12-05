import 'package:flutter/material.dart';

import '../../../core/widgets/simulation.dart';
import '../data/assistant_service.dart';
import 'assistant_chat.dart';

/// The assistant as its own screen, for the buyer (the supplier has a tab).
/// Every answer's button leads back to the buyer's invoices, where they
/// confirm, commit and pay.
class AssistantScreen extends StatelessWidget {
  const AssistantScreen({super.key, required this.service});

  final AssistantService service;

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Assistant'), actions: const [SimulationAction()]),
        body: AssistantChat(
          service: service,
          suggestions: AssistantChat.buyerSuggestions,
          onAction: (_) => Navigator.of(context).pop(),
        ),
      );
}

/// App-bar button that opens [AssistantScreen].
class AssistantButton extends StatelessWidget {
  const AssistantButton({super.key, required this.service});

  final AssistantService service;

  @override
  Widget build(BuildContext context) => IconButton(
        tooltip: 'Assistant',
        icon: const Icon(Icons.chat_bubble_outline),
        onPressed: () =>
            Navigator.of(context).push(MaterialPageRoute(builder: (_) => AssistantScreen(service: service))),
      );
}
