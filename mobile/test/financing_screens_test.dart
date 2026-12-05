import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smart_factor/core/theme.dart';
import 'package:smart_factor/features/financing/data/financing_models.dart';
import 'package:smart_factor/features/financing/data/financing_service.dart';
import 'package:smart_factor/features/financing/data/mock_financing_service.dart';
import 'package:smart_factor/features/financing/presentation/financing_screen.dart';
import 'package:smart_factor/features/financing/presentation/offer_screen.dart';
import 'package:smart_factor/features/financing/presentation/supplier_invoices.dart';
import 'package:smart_factor/features/financing/presentation/wallets_screen.dart';

Widget _app(Widget home) => MaterialApp(theme: buildAppTheme(), home: Scaffold(body: home));

Future<void> _scrollTo(WidgetTester tester, Finder finder) async {
  await tester.scrollUntilVisible(finder, 200, scrollable: find.byType(Scrollable).first);
  await tester.pumpAndSettle();
}

/// A settled financing as the API returns it, for the worked example.
Financing _settled() => Financing.fromApi({
      'financing_id': 'f1',
      'mark_id': 'ZRA-MK-000123',
      'state': 'settled',
      'held_from': null,
      'invoice_total': '116000.00',
      'offer': {
        'advance': '80000.00', 'interest': '1600.00', 'vat_set_aside': '16000.00', 'operating': '64000.00',
        'repayment': '81600.00', 'due_date': '2027-01-31', 'term_days': 60,
        'terms_note': 'Funded by a licensed financing partner.',
      },
      'decision': {'outcome': 'approved', 'reason': null},
      'collected': '116000.00',
      'outstanding': '0.00',
      'payouts': [
        {'leg': 'lender_repayment', 'amount': '81600.00', 'state': 'completed', 'attempts': 1},
        {'leg': 'supplier_residual', 'amount': '34400.00', 'state': 'completed', 'attempts': 1},
      ],
      'reconciliation': {
        'balanced': true,
        'mismatches': [],
        'breakdown': {
          'supplier_total': '98400.00', 'vat_allocated': '16000.00', 'lender_principal': '80000.00', 'lender_interest': '1600.00',
        },
      },
    });

/// A financing in any state, as the API returns it (offer only; no payouts).
Financing _in(String state, {String? heldFrom, String? reason, String? outcome}) => Financing.fromApi({
      'financing_id': 'f2',
      'mark_id': 'ZRA-MK-000123',
      'state': state,
      'held_from': heldFrom,
      'invoice_total': '116000.00',
      'offer': {
        'advance': '80000.00', 'interest': '1600.00', 'vat_set_aside': '16000.00', 'operating': '64000.00',
        'repayment': '81600.00', 'due_date': '2027-01-31', 'term_days': 60,
        'terms_note': 'Funded by a licensed financing partner.',
      },
      'decision': outcome == null ? null : {'outcome': outcome, 'reason': reason},
      'collected': '0.00',
      'outstanding': '116000.00',
      'payouts': [],
      'reconciliation': {'balanced': true, 'mismatches': []},
    });

class _FixedService extends MockFinancingService {
  _FixedService(this.fixed);
  final Financing fixed;
  @override
  Future<Financing> financing(String id) async => fixed;
}

void main() {
  group('models', () {
    test('API states map to the supplier wording, never naming the lender', () {
      expect(FinancingState.parse('pending_lender_decision').label, 'Being assessed');
      expect(FinancingState.parse('referred').label, 'Under review');
      expect(FinancingState.parse('awaiting_buyer_payment').label, 'Awaiting buyer payment');
      for (final s in FinancingState.values) {
        expect(s.label.toLowerCase(), isNot(contains('lender')));
      }
    });

    test('progress of an on-hold financing is where it was held from', () {
      expect(_in('on_hold', heldFrom: 'advance_disbursed').progressStep, 2);
      expect(_in('on_hold').progressStep, -1);
      expect(_in('awaiting_buyer_payment').progressStep, 3);
    });

    test('eligibility reasons have plain-language text', () {
      expect(reasonText('NOT_COMMITTED'), "Your buyer hasn't committed to pay yet");
      expect(reasonText('CREDIT_NOTE_ISSUED'), 'ZRA shows a credit note against this invoice');
    });

    test('settled financing parses the reconciliation breakdown', () {
      final f = _settled();
      expect(f.state, FinancingState.settled);
      expect(f.breakdown!.supplierTotal, '98400.00');
      expect(f.payouts.where((p) => p.toSupplier).single.amount, '34400.00');
    });
  });

  testWidgets('invoice list shows each state; the committed invoice is ready to finance', (tester) async {
    await tester.pumpWidget(_app(SupplierInvoices(service: MockFinancingService())));
    await tester.pumpAndSettle();
    expect(find.text('INV-2026-0042'), findsOneWidget);
    expect(find.text('Ready to get paid early'), findsOneWidget);
    expect(find.text('Waiting for buyer'), findsOneWidget);
  });

  testWidgets('offer: figures from the API, Accept only after consent, then tracking', (tester) async {
    final service = MockFinancingService();
    final invoice = (await service.invoices()).first;
    await tester.pumpWidget(_app(OfferScreen(service: service, invoice: invoice)));
    await tester.pumpAndSettle();

    expect(find.text('K80,000.00'), findsOneWidget);
    expect(find.text('K64,000.00'), findsOneWidget);
    expect(find.text('K16,000.00'), findsOneWidget);
    expect(find.text('K1,600.00'), findsOneWidget);
    expect(find.text('K81,600.00'), findsOneWidget);

    await _scrollTo(tester, find.text('Accept'));
    final accept = find.widgetWithText(FilledButton, 'Accept');
    expect(tester.widget<FilledButton>(accept).onPressed, isNull);   // no consent yet

    await tester.tap(find.byType(Checkbox));
    await tester.pumpAndSettle();
    await tester.tap(accept);
    await tester.pumpAndSettle();

    expect(find.byType(FinancingScreen), findsOneWidget);
    expect(find.text('Awaiting buyer payment'), findsWidgets);
  });

  testWidgets('offer: the interest rate is not hard-coded (the API sends the amount, not a rate)', (tester) async {
    final service = MockFinancingService();
    final invoice = (await service.invoices()).first;
    await tester.pumpWidget(_app(OfferScreen(service: service, invoice: invoice)));
    await tester.pumpAndSettle();

    expect(find.textContaining('2%'), findsNothing);
    expect(find.textContaining('Interest'), findsWidgets);
  });

  testWidgets('an invoice that is not ready shows the reasons instead of an offer', (tester) async {
    final service = MockFinancingService();
    final waiting = (await service.invoices()).last;
    await tester.pumpWidget(_app(OfferScreen(service: service, invoice: waiting)));
    await tester.pumpAndSettle();
    expect(find.text("Your buyer hasn't confirmed delivery yet"), findsOneWidget);
    expect(find.text('Accept'), findsNothing);
  });

  testWidgets('referred: the banner shows the reason the API supplies', (tester) async {
    final f = _in('referred', outcome: 'referred', reason: 'Invoice value is unusual for this supplier');
    await tester.pumpWidget(_app(FinancingScreen(service: _FixedService(f), financingId: f.id, initial: f)));
    await tester.pumpAndSettle();
    expect(find.textContaining('Invoice value is unusual for this supplier'), findsOneWidget);
  });

  testWidgets('on hold after the advance: the timeline keeps the ticks it had', (tester) async {
    final f = _in('on_hold', heldFrom: 'awaiting_buyer_payment', outcome: 'approved');
    await tester.pumpWidget(_app(FinancingScreen(service: _FixedService(f), financingId: f.id, initial: f)));
    await tester.pumpAndSettle();
    // Requested, Approved and Advance paid are done; Awaiting buyer payment is where it was held.
    expect(find.byIcon(Icons.check_circle), findsNWidgets(3));
  });

  testWidgets('settled: where the money went, with the totals check', (tester) async {
    final f = _settled();
    await tester.pumpWidget(_app(FinancingScreen(service: _FixedService(f), financingId: f.id, initial: f)));
    await tester.pumpAndSettle();
    expect(find.textContaining('Settled.'), findsOneWidget);
    expect(find.text('K98,400.00'), findsOneWidget);
    expect(find.textContaining('= K116,000.00 ✓'), findsOneWidget);
    expect(find.textContaining('Financing partner'), findsOneWidget);
  });

  testWidgets('wallets: closed before the first advance, then operating and restricted VAT', (tester) async {
    final service = MockFinancingService();
    await tester.pumpWidget(_app(WalletsTab(service: service)));
    await tester.pumpAndSettle();
    expect(find.text('Not open yet'), findsNWidgets(2));

    await service.request('ZRA-MK-000123');
    await tester.pumpWidget(_app(WalletsTab(key: UniqueKey(), service: service)));
    await tester.pumpAndSettle();
    expect(find.text('K64,000.00'), findsWidgets);
    expect(find.text('K16,000.00'), findsWidgets);
    expect(find.byIcon(Icons.lock), findsOneWidget);
  });

  testWidgets('pull to refresh reloads without errors (Wallets tab and invoice list)', (tester) async {
    final service = MockFinancingService();
    await tester.pumpWidget(_app(WalletsTab(service: service)));
    await tester.pumpAndSettle();
    expect(find.text('Not open yet'), findsNWidgets(2));

    await service.request('ZRA-MK-000123');   // the advance lands while the screen is open
    await tester.fling(find.byType(ListView), const Offset(0, 400), 1000);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.text('K64,000.00'), findsWidgets);

    await tester.pumpWidget(_app(SupplierInvoices(service: service)));
    await tester.pumpAndSettle();
    await tester.fling(find.byType(ListView), const Offset(0, 400), 1000);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.text('Awaiting buyer payment'), findsOneWidget);
  });
}
