import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smart_factor/core/theme.dart';
import 'package:smart_factor/features/financing/data/financing_models.dart';
import 'package:smart_factor/features/financing/data/financing_service.dart';
import 'package:smart_factor/features/financing/data/mock_financing_service.dart';
import 'package:smart_factor/features/financing/presentation/vat_payment_screen.dart';
import 'package:smart_factor/features/financing/presentation/wallets_screen.dart';

// Module 3: paying VAT from the restricted VAT wallet to ZRA (SIMULATION).

Future<MockFinancingService> _afterDayOne() async {
  final service = MockFinancingService();
  await service.request('ZRA-MK-000123');   // Day 1: K16,000 set aside in the VAT wallet
  return service;
}

Future<void> _open(WidgetTester tester, Widget screen) async {
  await tester.pumpWidget(MaterialApp(theme: buildAppTheme(), home: Scaffold(body: screen)));
  await tester.pumpAndSettle();
}

void main() {
  group('models', () {
    test('the VAT section of /insights', () {
      final s = VatSummary.fromApi({'vat_wallet': '16000.00', 'on_its_way': '0.00', 'to_pay': '16000.00', 'due_by': '2027-01-18'});
      expect(s.toPay, '16000.00');
      expect(s.dueBy, '2027-01-18');
      expect(s.nothingToPay, isFalse);
    });

    test('a VAT payment from POST /vat/payments', () {
      final p = VatPayment.fromApi({'payment_id': 'p1', 'amount': '16000.00', 'status': 'pending', 'reference': null});
      expect(p.label, 'On its way');
    });

    test('amounts are formatted, never calculated', () {
      expect(normaliseVatAmount('16000'), '16000.00');
      expect(normaliseVatAmount('16,000.5'), '16000.50');
      expect(normaliseVatAmount('0.00'), isNull);
      expect(normaliseVatAmount('12.345'), isNull);
      expect(normaliseVatAmount('abc'), isNull);
    });
  });

  group('MockFinancingService', () {
    test('the same key never pays twice', () async {
      final service = await _afterDayOne();
      final first = await service.payVat('16000.00', key: 'k1');
      final again = await service.payVat('16000.00', key: 'k1');
      expect(again.id, first.id);
      expect(await service.vatPayments(), hasLength(1));
    });

    test('more than the wallet holds is refused with what is available', () async {
      final service = await _afterDayOne();
      await expectLater(
        service.payVat('20000.00', key: 'k2'),
        throwsA(isA<FinancingException>().having((e) => e.available, 'available', '16000.00')),
      );
    });
  });

  testWidgets('the Wallets tab offers Pay VAT once the VAT wallet is open', (tester) async {
    await _open(tester, WalletsTab(service: MockFinancingService()));
    expect(find.text('Pay VAT from this wallet'), findsNothing);

    await _open(tester, WalletsTab(key: UniqueKey(), service: await _afterDayOne()));
    expect(find.text('Pay VAT from this wallet'), findsOneWidget);
  });

  testWidgets('pay the VAT due: prefilled from the API, confirm, sent, nothing left to pay', (tester) async {
    final service = await _afterDayOne();
    await _open(tester, VatPaymentScreen(service: service));

    expect(find.textContaining('Pay K16,000.00 of VAT set aside by 18 Jan 2027'), findsOneWidget);
    expect(tester.widget<TextField>(find.byKey(const Key('vat-amount'))).controller!.text, '16000.00');
    expect(find.textContaining('VAT allocation is not VAT owed'), findsOneWidget);

    final pay = find.widgetWithText(FilledButton, 'Pay VAT to ZRA');
    await tester.scrollUntilVisible(pay, 200, scrollable: find.byType(Scrollable).first);
    await tester.tap(pay);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Pay'));
    await tester.pumpAndSettle();

    expect(find.textContaining('Payment sent: K16,000.00 to ZRA'), findsOneWidget);
    expect(find.text('No VAT set aside is waiting to be paid.'), findsOneWidget);
    expect(find.text('Paid to ZRA'), findsOneWidget);
  });

  testWidgets('too much: the API\'s available amount is shown', (tester) async {
    await _open(tester, VatPaymentScreen(service: await _afterDayOne()));
    await tester.enterText(find.byKey(const Key('vat-amount')), '20000');
    final pay = find.widgetWithText(FilledButton, 'Pay VAT to ZRA');
    await tester.scrollUntilVisible(pay, 200, scrollable: find.byType(Scrollable).first);
    await tester.tap(pay);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Pay'));
    await tester.pumpAndSettle();
    expect(find.textContaining('only has K16,000.00 available'), findsOneWidget);
  });
}
