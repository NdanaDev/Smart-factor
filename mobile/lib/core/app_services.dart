import 'package:flutter/widgets.dart';

import '../features/assistant/data/assistant_service.dart';
import '../features/auth/data/auth_models.dart';
import '../features/buyer/data/buyer_service.dart';
import '../features/financing/data/financing_service.dart';
import '../features/financing/data/mock_financing_service.dart';

/// The data services screens use, chosen once in main.dart: the real API,
/// or the in-memory mocks with `--dart-define=USE_MOCK_AUTH=true`.
class AppServices extends InheritedWidget {
  const AppServices({
    super.key,
    required this.buyerServiceFor,
    this.financingServiceFor = _mockFinancing,
    this.assistantServiceFor = _mockAssistant,
    required super.child,
  });

  /// The buyer service for the signed-in buyer.
  final BuyerService Function(Profile profile) buyerServiceFor;

  /// Invoices, financing and wallets for the signed-in supplier (Module 3).
  final FinancingService Function(Profile profile) financingServiceFor;

  /// The Virtual Assistant for the signed-in supplier or buyer (FR-J).
  final AssistantService Function(Profile profile) assistantServiceFor;

  static AppServices of(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<AppServices>();
    assert(scope != null, 'No AppServices above this widget');
    return scope!;
  }

  @override
  bool updateShouldNotify(AppServices oldWidget) =>
      buyerServiceFor != oldWidget.buyerServiceFor ||
      financingServiceFor != oldWidget.financingServiceFor ||
      assistantServiceFor != oldWidget.assistantServiceFor;
}

FinancingService _mockFinancing(Profile profile) => MockFinancingService();

AssistantService _mockAssistant(Profile profile) => MockAssistantService();
