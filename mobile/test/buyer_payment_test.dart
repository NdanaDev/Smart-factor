import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smart_factor/core/theme.dart';
import 'package:smart_factor/features/buyer/data/buyer_invoice.dart';
import 'package:smart_factor/features/buyer/data/buyer_service.dart';
import 'package:smart_factor/features/buyer/data/mock_buyer_service.dart';
import 'package:smart_factor/features/buyer/presentation/invoice_review_screen.dart';

// Module 3 on the buyer's side: paying a financed invoice into the Zamtel escrow.

const _lusaka = '1000000002';
const _mark = 'ZRA-MK-000123';

Future<MockBuyerService> _committed() async {
  final buyer = MockBuyerService(buyerTpin: _lusaka);
  await buyer.confirmDelivery(_mark);
  await buyer.commitToPay(_mark);
  return buyer;
}

Future<void> _open(WidgetTester tester, BuyerService service, BuyerInvoice invoice) async {
  await tester.pumpWidget(MaterialApp(theme: buildAppTheme(), home: InvoiceReviewScreen(service: service, invoice: invoice)));
  await tester.pumpAndSettle();
}

void main() {
  group('model', () {
    test('only a financed, overdue or frozen invoice can be paid', () {
      const base = BuyerInvoice(
        markId: _mark, invoiceNumber: 'INV', supplierTpin: '1', supplierName: 'S', buyerTpin: _lusaka, buyerName: 'B',
        issueDate: '2026-12-02', dueDate: '2027-01-31', netAmount: '100000.00', vatAmount: '16000.00', grossAmount: '116000.00',
      );
      expect(base.payable, isFalse);
      for (final s in ['financed', 'overdue', 'frozen']) {
        expect(base.withStatus(s).payable, isTrue, reason: s);
      }
      expect(base.withStatus('settled').paid, isTrue);
      expect(base.withStatus('settled').payable, isFalse);
    });

    test('the API status is read from GET /invoices', () {
      final inv = BuyerInvoice.fromApi({
        'mark_id': _mark, 'status': 'financed', 'issue_date': '2026-12-02', 'due_date': '2027-01-31',
        'net_amount': '100000.00', 'vat_amount': '16000.00', 'gross_amount': '116000.00',
      });
      expect(inv.status, 'financed');
      expect(inv.payable, isTrue);
    });
  });

  group('MockBuyerService.pay', () {
    test('a committed invoice can be paid once', () async {
      final buyer = await _committed();
      final payment = await buyer.pay(_mark);
      expect(payment.amount, '116000.00');
      await expectLater(buyer.pay(_mark), throwsA(isA<BuyerException>()));
    });

    test('an invoice that is not financed cannot be paid', () async {
      final buyer = MockBuyerService(buyerTpin: _lusaka);
      await expectLater(buyer.pay(_mark), throwsA(isA<BuyerException>()));
    });
  });

  testWidgets('no Pay button before the invoice is financed', (tester) async {
    final buyer = MockBuyerService(buyerTpin: _lusaka);
    await _open(tester, buyer, (await buyer.invoices()).first);
    expect(find.textContaining('Pay K'), findsNothing);
  });

  testWidgets('a financed invoice: Pay, confirm, then the payment is shown and the button goes', (tester) async {
    final buyer = await _committed();
    final invoice = (await buyer.invoices()).firstWhere((i) => i.markId == _mark);
    await _open(tester, buyer, invoice);

    final pay = find.widgetWithText(FilledButton, 'Pay K116,000.00');
    await tester.scrollUntilVisible(pay, 200, scrollable: find.byType(Scrollable).first);
    expect(find.textContaining('SIMULATION'), findsWidgets);
    await tester.tap(pay);
    await tester.pumpAndSettle();
    expect(find.text('Pay this invoice'), findsOneWidget);

    await tester.tap(find.widgetWithText(FilledButton, 'Pay'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Payment sent: K116,000.00'), findsOneWidget);
    expect(find.widgetWithText(FilledButton, 'Pay K116,000.00'), findsNothing);
  });
}
