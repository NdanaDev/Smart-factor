import 'package:flutter_test/flutter_test.dart';
import 'package:smart_factor/features/buyer/data/buyer_invoice.dart';
import 'package:smart_factor/features/buyer/data/buyer_service.dart';
import 'package:smart_factor/features/buyer/data/mock_buyer_service.dart';

void main() {
  const lusaka = '1000000002'; // buyer of ZRA-MK-000123
  const kitwe = '1000000004'; // buyer of ZRA-MK-000124
  const markId = 'ZRA-MK-000123';

  group('MockBuyerService', () {
    late MockBuyerService buyer;

    setUp(() => buyer = MockBuyerService(buyerTpin: lusaka, clock: () => DateTime(2026, 12, 4, 10)));

    test('a buyer sees only invoices addressed to their TPIN', () async {
      final invoices = await buyer.invoices();
      expect(invoices.map((i) => i.markId), [markId]);
      expect(invoices.single.decision, BuyerDecision.pending);
    });

    test('confirm delivery, then commit to pay, records when', () async {
      await buyer.confirmDelivery(markId);
      final committed = await buyer.commitToPay(markId);
      expect(committed.decision, BuyerDecision.committed);
      expect(committed.decidedAt, DateTime(2026, 12, 4, 10));
    });

    test('cannot commit to pay before confirming delivery', () async {
      await expectLater(buyer.commitToPay(markId), throwsA(isA<BuyerException>()));
    });

    test("blocks a buyer acting on another buyer's invoice", () async {
      final other = MockBuyerService(buyerTpin: kitwe);
      await expectLater(other.confirmDelivery(markId), throwsA(isA<BuyerException>()));
    });

    test('dispute needs a reason and blocks further decisions', () async {
      await expectLater(buyer.dispute(markId, reason: '  '), throwsA(isA<BuyerException>()));
      final disputed = await buyer.dispute(markId, reason: 'Goods not delivered');
      expect(disputed.decision, BuyerDecision.disputed);
      expect(disputed.note, 'Goods not delivered');
      await expectLater(buyer.confirmDelivery(markId), throwsA(isA<BuyerException>()));
    });

    test('asking a question keeps the invoice open for a decision', () async {
      final asked = await buyer.askQuestion(markId, question: 'Which delivery note?');
      expect(asked.decision, BuyerDecision.questioned);
      expect(asked.decision.needsAction, isTrue);
      final confirmed = await buyer.confirmDelivery(markId);
      expect(confirmed.decision, BuyerDecision.deliveryConfirmed);
    });
  });

  group('formatting', () {
    test('formatKwacha adds thousands separators without changing the value', () {
      expect(formatKwacha('116000.00'), 'K116,000.00');
      expect(formatKwacha('1044000.00'), 'K1,044,000.00');
      expect(formatKwacha('500.00'), 'K500.00');
    });

    test('formatDate', () {
      expect(formatDate('2027-01-31'), '31 Jan 2027');
    });
  });
}
