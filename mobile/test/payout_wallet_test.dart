import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smart_factor/core/theme.dart';
import 'package:smart_factor/features/financing/data/financing_models.dart';
import 'package:smart_factor/features/financing/data/financing_service.dart';
import 'package:smart_factor/features/financing/data/mock_financing_service.dart';
import 'package:smart_factor/features/financing/presentation/payout_wallet_screen.dart';
import 'package:smart_factor/features/financing/presentation/wallets_screen.dart';

// Module 3: changing the payout wallet, with a step-up SMS code and the hold rule (FR-I-008).

Future<void> _open(WidgetTester tester, Widget screen) async {
  await tester.pumpWidget(MaterialApp(theme: buildAppTheme(), home: Scaffold(body: screen)));
  await tester.pumpAndSettle();
}

Future<void> _changeTo(WidgetTester tester, String number, String code) async {
  await tester.enterText(find.byKey(const Key('payout-number')), number);
  await tester.tap(find.widgetWithText(FilledButton, 'Send code'));
  await tester.pumpAndSettle();
  await tester.enterText(find.byType(TextField).first, code);
  await tester.pumpAndSettle();
}

void main() {
  group('models', () {
    test('the result of PUT /wallets/payout', () {
      final r = PayoutWalletChange.fromApi({'wallet': 'ZM-WAL-260957123456', 'status': 'held', 'payout_hold': true, 'message': 'held'});
      expect(r.held, isTrue);
      expect(r.wallet, 'ZM-WAL-260957123456');
    });

    test('a held wallet from GET /wallets', () {
      final w = Wallet.fromApi({'wallet': 'ZM-WAL-260957123456', 'balance': '64000.00', 'status': 'held', 'transactions': []});
      expect(w.held, isTrue);
    });
  });

  group('MockFinancingService', () {
    test('a wrong code changes nothing', () async {
      final s = MockFinancingService();
      await expectLater(s.changePayoutWallet('0957123456', '000000'), throwsA(isA<FinancingException>()));
    });

    test('with no payment due the change is immediate; with an advance out it is held', () async {
      final fresh = MockFinancingService();
      expect((await fresh.changePayoutWallet('0957123456', '123456')).held, isFalse);

      final financed = MockFinancingService();
      await financed.request('ZRA-MK-000123');
      final r = await financed.changePayoutWallet('0957123456', '123456');
      expect(r.held, isTrue);
      expect((await financed.wallets()).operating.held, isTrue);
    });
  });

  testWidgets('number → SMS code (dev code shown) → changed', (tester) async {
    await _open(tester, PayoutWalletScreen(service: MockFinancingService()));
    expect(find.textContaining('Not set yet'), findsOneWidget);

    await tester.enterText(find.byKey(const Key('payout-number')), '0957123456');
    await tester.tap(find.widgetWithText(FilledButton, 'Send code'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Development build: your code is 123456'), findsOneWidget);
    expect(find.textContaining("Africa's Talking"), findsOneWidget);

    await tester.enterText(find.byType(TextField).first, '123456');
    await tester.pumpAndSettle();
    expect(find.text('Your payout wallet is changed'), findsOneWidget);
    expect(find.textContaining('ZM-WAL-260957123456'), findsOneWidget);
  });

  testWidgets('a payment due soon: the change is held, and the screen says nothing is lost', (tester) async {
    final service = MockFinancingService();
    await service.request('ZRA-MK-000123');
    final wallets = await service.wallets();
    await _open(tester, PayoutWalletScreen(service: service, current: wallets.operating));
    expect(find.text('ZM-WAL-260977123456'), findsOneWidget);

    await _changeTo(tester, '0957123456', '123456');
    expect(find.textContaining('Payouts are held until Zamtel confirms'), findsOneWidget);
    expect(find.textContaining('Nothing is lost'), findsOneWidget);
  });

  testWidgets('a wrong code shows the error and stays on the code step', (tester) async {
    await _open(tester, PayoutWalletScreen(service: MockFinancingService()));
    await _changeTo(tester, '0957123456', '999999');
    expect(find.text('That code is not right'), findsOneWidget);
    expect(find.text('Change wallet'), findsOneWidget);
  });

  testWidgets('the Wallets tab offers the change, and shows a hold', (tester) async {
    final service = MockFinancingService();
    await service.request('ZRA-MK-000123');
    await service.changePayoutWallet('0957123456', '123456');
    await _open(tester, WalletsTab(service: service));
    expect(find.text('Change payout wallet'), findsOneWidget);
    expect(find.textContaining('Payouts to this wallet are on hold'), findsOneWidget);
  });
}
