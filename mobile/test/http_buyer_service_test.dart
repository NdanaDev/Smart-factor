import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:smart_factor/core/api/api_client.dart';
import 'package:smart_factor/features/buyer/data/buyer_invoice.dart';
import 'package:smart_factor/features/buyer/data/buyer_service.dart';
import 'package:smart_factor/features/buyer/data/http_buyer_service.dart';

/// An invoice as GET /invoices/{mark_id} returns it (api/README.md, slices 2 and 3).
Map<String, dynamic> invoiceJson({
  Map<String, dynamic> decision = const {'decision': 'pending'},
  Map<String, dynamic> commitment = const {'status': 'none'},
  String status = 'verified',
}) =>
    {
      'mark_id': 'ZRA-MK-000123',
      'status': status,
      'invoice_number': 'INV-2026-0042',
      'supplier': {'tpin': '1000000001', 'name': 'Kafue Demo Supplies Ltd'},
      'buyer': {'tpin': '1000000002', 'name': 'Lusaka Demo Holdings Plc'},
      'issue_date': '2026-12-02',
      'due_date': '2027-01-31',
      'net_amount': '100000.00',
      'vat_amount': '16000.00',
      'gross_amount': '116000.00',
      'simulated': true,
      'buyer_decision': decision,
      'commitment': commitment,
      'timeline': [],
    };

void main() {
  late List<http.Request> sent;
  late List<http.Response> replies;
  var tokenCalls = 0;

  HttpBuyerService service() {
    sent = [];
    tokenCalls = 0;
    return HttpBuyerService(
      ApiClient(
        baseUrl: 'http://api.test/api/v1',
        httpClient: MockClient((req) async {
          sent.add(req);
          return replies.removeAt(0);
        }),
      ),
      accessToken: () async {
        tokenCalls++;
        return 'acc-$tokenCalls';
      },
    );
  }

  http.Response json(int status, Object body) =>
      http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});

  test('invoices() reads every page with a fresh access token', () async {
    replies = [
      json(200, {'items': [invoiceJson()], 'next_cursor': 'abc+/='}),
      json(200, {'items': [invoiceJson(decision: {'decision': 'disputed', 'reason': 'Short delivery'})], 'next_cursor': null}),
    ];
    final list = await service().invoices();
    expect(list.length, 2);
    expect(sent[0].url.toString(), 'http://api.test/api/v1/invoices?limit=100');
    expect(sent[1].url.queryParameters['cursor'], 'abc+/=');
    expect(sent[0].headers['Authorization'], 'Bearer acc-1');
    expect(sent[1].headers['Authorization'], 'Bearer acc-2');
    expect(list[1].decision, BuyerDecision.disputed);
    expect(list[1].note, 'Short delivery');
  });

  test('confirming sends the decision with delivery confirmed, and nothing about who the buyer is', () async {
    replies = [json(200, invoiceJson(decision: {'decision': 'confirmed', 'decided_at': '2026-12-04T10:00:00.000Z'}))];
    final inv = await service().confirmDelivery('ZRA-MK-000123');
    expect(sent.single.method, 'POST');
    expect(sent.single.url.path, '/api/v1/invoices/ZRA-MK-000123/decision');
    expect(jsonDecode(sent.single.body), {'decision': 'confirmed', 'delivery_confirmed': true});
    expect(inv.decision, BuyerDecision.deliveryConfirmed);
    expect(inv.decidedAt, DateTime.utc(2026, 12, 4, 10).toLocal());
  });

  test('dispute and question send the trimmed reason', () async {
    replies = [json(200, invoiceJson()), json(200, invoiceJson())];
    final s = service();
    await s.dispute('ZRA-MK-000123', reason: '  Goods not delivered ');
    await s.askQuestion('ZRA-MK-000123', question: 'Which delivery note?');
    expect(jsonDecode(sent[0].body), {'decision': 'disputed', 'reason': 'Goods not delivered'});
    expect(jsonDecode(sent[1].body), {'decision': 'clarification_requested', 'reason': 'Which delivery note?'});
  });

  test('committing uses the ZRA due date and shows the invoice as committed', () async {
    replies = [
      json(200, invoiceJson(
        status: 'buyer_confirmed',
        decision: {'decision': 'confirmed'},
        commitment: {'status': 'committed', 'amount': '116000.00', 'due_date': '2027-01-31', 'committed_at': '2026-12-04T10:05:00.000Z'},
      )),
    ];
    final inv = await service().commitToPay('ZRA-MK-000123');
    expect(sent.single.url.path, '/api/v1/invoices/ZRA-MK-000123/commitment');
    expect(jsonDecode(sent.single.body), <String, dynamic>{});
    expect(inv.decision, BuyerDecision.committed);
    expect(inv.dueDate, '2027-01-31');
  });

  test("the API's refusal reaches the screen as a BuyerException with its message and code", () async {
    replies = [
      json(409, {'error': {'code': 'ALREADY_COMMITTED', 'message': 'You have already committed to pay this invoice'}}),
    ];
    await expectLater(
      service().dispute('ZRA-MK-000123', reason: 'Too late'),
      throwsA(isA<BuyerException>()
          .having((e) => e.code, 'code', 'ALREADY_COMMITTED')
          .having((e) => e.message, 'message', 'You have already committed to pay this invoice')),
    );
  });

  test('no connection is a BuyerException too', () async {
    final offline = HttpBuyerService(
      ApiClient(baseUrl: 'http://api.test/api/v1', httpClient: MockClient((_) async => throw http.ClientException('down'))),
      accessToken: () async => 'acc',
    );
    await expectLater(offline.invoices(), throwsA(isA<BuyerException>().having((e) => e.code, 'code', 'NETWORK_ERROR')));
  });

  group('pay() Idempotency-Key', () {
    final ok = {'status': 'pending', 'collection_id': 'c1', 'reference': 'ZMT-1', 'amount': '58000.00', 'simulated': true};
    String keyOf(int i) => sent[i].headers['Idempotency-Key']!;

    test('is reused after a lost response (the outcome is unknown, so a retry is a replay)', () async {
      sent = [];
      // First attempt: no response at all.
      final lost = HttpBuyerService(
        ApiClient(
          baseUrl: 'http://api.test/api/v1',
          httpClient: MockClient((req) async {
            sent.add(req);
            if (sent.length == 1) throw http.ClientException('down');
            return json(202, ok);
          }),
        ),
        accessToken: () async => 'acc',
      );
      await expectLater(lost.pay('ZRA-MK-000123'), throwsA(isA<BuyerException>()));
      await lost.pay('ZRA-MK-000123');
      expect(keyOf(1), keyOf(0));
    });

    test('is renewed after the API refused the payment (the backend answers a reused key with IDEMPOTENCY_CONFLICT)', () async {
      final s = service();
      replies = [
        json(503, {'error': {'code': 'ZAMTEL_UNAVAILABLE', 'message': 'Nothing was taken: try again shortly'}}),
        json(202, ok),
      ];
      await expectLater(s.pay('ZRA-MK-000123'), throwsA(isA<BuyerException>()));
      await s.pay('ZRA-MK-000123');
      expect(keyOf(1), isNot(keyOf(0)));
    });

    test('is renewed after a payment was accepted, so a later part payment is a new payment', () async {
      final s = service();
      replies = [json(202, ok), json(202, ok)];
      await s.pay('ZRA-MK-000123');
      await s.pay('ZRA-MK-000123');
      expect(keyOf(1), isNot(keyOf(0)));
    });
  });
}
