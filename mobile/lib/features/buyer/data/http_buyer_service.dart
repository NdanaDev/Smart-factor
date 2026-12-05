import 'dart:math';

import '../../../core/api/api_client.dart';
import 'buyer_invoice.dart';
import 'buyer_service.dart';

/// [BuyerService] against the Smart-Factor API (api/README.md, slices 2 and 3).
///
/// [accessToken] is [AuthController.accessToken]: it refreshes the session
/// when the access token is about to expire.
class HttpBuyerService implements BuyerService {
  HttpBuyerService(this._client, {required Future<String> Function() accessToken, this.payerWallet = 'ZM-WAL-BUYER'})
      : _token = accessToken;

  final ApiClient _client;
  final Future<String> Function() _token;

  /// The buyer's Zamtel Money wallet the payment comes from (SIMULATION).
  final String payerWallet;

  /// One key per payment attempt: a retry after a lost response reuses it, so Zamtel takes the payment once
  /// (backend-design rule 5). Dropped as soon as the API answers.
  final Map<String, String> _paymentKeys = {};

  /// The API returns at most 100 per page; a buyer's list is read to the end.
  static const _pageSize = 100;

  @override
  Future<List<BuyerInvoice>> invoices() => _call(() async {
        final all = <BuyerInvoice>[];
        String? cursor;
        do {
          final query = 'limit=$_pageSize${cursor == null ? '' : '&cursor=${Uri.encodeQueryComponent(cursor)}'}';
          final page = await _client.get('/invoices?$query', bearer: await _token());
          all.addAll((page['items'] as List).cast<Map<String, dynamic>>().map(BuyerInvoice.fromApi));
          cursor = page['next_cursor'] as String?;
        } while (cursor != null);
        return all;
      });

  @override
  Future<BuyerInvoice> confirmDelivery(String markId) =>
      _decide(markId, {'decision': 'confirmed', 'delivery_confirmed': true});

  @override
  Future<BuyerInvoice> dispute(String markId, {required String reason}) =>
      _decide(markId, {'decision': 'disputed', 'reason': reason.trim()});

  @override
  Future<BuyerInvoice> askQuestion(String markId, {required String question}) =>
      _decide(markId, {'decision': 'clarification_requested', 'reason': question.trim()});

  /// The due date is left out, so the API uses the one on the ZRA invoice.
  @override
  Future<BuyerInvoice> commitToPay(String markId) => _call(() async => BuyerInvoice.fromApi(
      await _client.post('/invoices/${Uri.encodeComponent(markId)}/commitment', bearer: await _token(), body: {})));

  Future<BuyerInvoice> _decide(String markId, Map<String, dynamic> body) => _call(() async => BuyerInvoice.fromApi(
      await _client.post('/invoices/${Uri.encodeComponent(markId)}/decision', bearer: await _token(), body: body)));

  @override
  Future<BuyerPayment> pay(String markId) async {
    final key = _paymentKeys.putIfAbsent(markId, () => 'pay-$markId-${_random()}');
    try {
      final payment = await _call(() async => BuyerPayment.fromApi(await _client.post('/invoices/${Uri.encodeComponent(markId)}/payment',
          bearer: await _token(), body: {'payer_wallet': payerWallet}, headers: {'Idempotency-Key': key})));
      _paymentKeys.remove(markId);   // answered: a later (part) payment is a new payment
      return payment;
    } on BuyerException catch (e) {
      // No answer at all: the payment may have gone through, so the retry must replay the same key.
      // Any answer from the API, a refusal included, ends this attempt: the backend answers a used key
      // with IDEMPOTENCY_CONFLICT, so the next attempt needs a new one.
      if (e.code != ApiException.networkError) _paymentKeys.remove(markId);
      rethrow;
    }
  }

  static String _random() {
    final r = Random.secure();
    return List.generate(12, (_) => r.nextInt(36).toRadixString(36)).join();
  }

  /// API errors already carry a plain-language message; screens show it as is.
  Future<T> _call<T>(Future<T> Function() request) async {
    try {
      return await request();
    } on ApiException catch (e) {
      throw BuyerException(e.message, code: e.code);
    }
  }
}
