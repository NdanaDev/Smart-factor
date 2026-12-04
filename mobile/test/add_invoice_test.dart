import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smart_factor/core/money_input.dart';
import 'package:smart_factor/core/theme.dart';
import 'package:smart_factor/features/financing/data/mock_financing_service.dart';
import 'package:smart_factor/features/supplier/presentation/add_invoice_screen.dart';

// Adding a ZRA Smart Invoice (FR-C): checked against the VSDC (SIMULATION).

Future<void> _open(WidgetTester tester, MockFinancingService service) async {
  await tester.pumpWidget(MaterialApp(theme: buildAppTheme(), home: AddInvoiceScreen(service: service)));
  await tester.pumpAndSettle();
}

Future<void> _submit(WidgetTester tester, String mark, String tpin, String total) async {
  await tester.enterText(find.byKey(const Key('mark-id')), mark);
  await tester.enterText(find.byKey(const Key('buyer-tpin')), tpin);
  await tester.enterText(find.byKey(const Key('invoice-total')), total);
  await tester.tap(find.widgetWithText(FilledButton, 'Check with ZRA'));
  await tester.pumpAndSettle();
}

void main() {
  test('amounts typed in are formatted, never calculated', () {
    expect(normaliseAmountInput('69600'), '69600.00');
    expect(normaliseAmountInput('69,600.5'), '69600.50');
    expect(normaliseAmountInput('0'), isNull);
    expect(normaliseAmountInput('1.234'), isNull);
  });

  testWidgets('verified: every value from the ZRA record, then it is in the invoice list', (tester) async {
    final service = MockFinancingService();
    await _open(tester, service);
    await _submit(tester, 'zra-mk-000126', '1000000002', '69,600');

    expect(find.text('Invoice found'), findsOneWidget);
    expect(find.textContaining('Verified with ZRA'), findsOneWidget);
    expect(find.text('INV-2026-0046'), findsOneWidget);
    expect(find.text('K9,600.00'), findsOneWidget);
    expect(find.text('K69,600.00'), findsOneWidget);
    expect((await service.invoices()).map((i) => i.markId), contains('ZRA-MK-000126'));
  });

  testWidgets("a total that doesn't match names the field, not the ZRA value", (tester) async {
    await _open(tester, MockFinancingService());
    await _submit(tester, 'ZRA-MK-000126', '1000000002', '96000');
    expect(find.text("Doesn't match the ZRA record."), findsOneWidget);
    expect(find.textContaining('Check the total on your invoice'), findsOneWidget);
    expect(find.textContaining('69,600'), findsNothing);
  });

  testWidgets('unknown Mark ID, bad signature and duplicate each get a clear reason', (tester) async {
    await _open(tester, MockFinancingService());
    await _submit(tester, 'ZRA-MK-999999', '1000000002', '1000');
    expect(find.text('Mark ID not found.'), findsOneWidget);

    await _submit(tester, 'ZRA-MK-000129', '1000000002', '23200');
    expect(find.text('Signature check failed.'), findsOneWidget);

    await _submit(tester, 'ZRA-MK-000123', '1000000002', '116000');
    expect(find.text('Already registered.'), findsOneWidget);
  });

  testWidgets('missing or malformed input is caught before asking ZRA', (tester) async {
    await _open(tester, MockFinancingService());
    await _submit(tester, 'ZRA-MK-000126', '12345', '69600');
    expect(find.text("The buyer's TPIN is 10 digits"), findsOneWidget);
    await _submit(tester, 'ZRA-MK-000126', '1000000002', 'abc');
    expect(find.textContaining('Enter the invoice total'), findsOneWidget);
  });
}
