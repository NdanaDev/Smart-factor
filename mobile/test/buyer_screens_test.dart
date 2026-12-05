import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smart_factor/features/buyer/data/mock_buyer_service.dart';
import 'package:smart_factor/features/buyer/presentation/buyer_home.dart';

// Acceptance test for slice 3 on the screens (V-model): the buyer opens an
// invoice, confirms delivery and commits to pay.
void main() {
  Future<void> openBuyerHome(WidgetTester tester, MockBuyerService service) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 2.6;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(home: BuyerHome(service: service, buyerName: 'Lusaka Demo Holdings Plc')));
    await tester.pumpAndSettle();
  }

  testWidgets('confirm delivery, then commit to pay', (tester) async {
    final service = MockBuyerService(buyerTpin: '1000000002');
    await openBuyerHome(tester, service);
    expect(find.text('1 invoice needs your decision'), findsOneWidget);

    await tester.tap(find.text('Kafue Demo Supplies Ltd · INV-2026-0042'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Confirm delivery'));
    await tester.pumpAndSettle();
    expect(find.text('Commit to pay'), findsOneWidget);   // the dialog title
    await tester.tap(find.text('Commit'));
    await tester.pumpAndSettle();
    expect(find.text('Committed to pay'), findsOneWidget);

    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.text('Nothing needs your action.'), findsOneWidget);
  });

  testWidgets('a refusal is shown on the screen', (tester) async {
    final service = MockBuyerService(buyerTpin: '1000000002');
    await openBuyerHome(tester, service);
    await tester.tap(find.text('Kafue Demo Supplies Ltd · INV-2026-0042'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Dispute'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Dispute'));   // no reason typed
    await tester.pumpAndSettle();
    expect(find.text('Give a reason for the dispute.'), findsOneWidget);
  });
}
