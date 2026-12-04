import '../../../core/api/api_client.dart';
import '../../buyer/data/buyer_invoice.dart';
import 'financing_models.dart';
import 'financing_service.dart';

/// [FinancingService] against the Smart-Factor API.
///
/// [accessToken] is [AuthController.accessToken]: it refreshes the session
/// when the access token is about to expire.
class HttpFinancingService implements FinancingService {
  HttpFinancingService(this._client, {required Future<String> Function() accessToken}) : _token = accessToken;

  final ApiClient _client;
  final Future<String> Function() _token;

  static const _pageSize = 100;

  @override
  Future<List<SupplierInvoice>> invoices() => _call(() async {
        final token = await _token();
        // Financing per invoice: a supplier has few, so one list call is enough.
        final financed = <String, Financing>{};
        final list = await _client.get('/financing?limit=$_pageSize', bearer: token);
        for (final f in (list['items'] as List).cast<Map<String, dynamic>>().map(Financing.fromApi)) {
          financed.putIfAbsent(f.markId, () => f);   // newest first: the live one wins
        }
        final all = <SupplierInvoice>[];
        String? cursor;
        do {
          final query = 'limit=$_pageSize${cursor == null ? '' : '&cursor=${Uri.encodeQueryComponent(cursor)}'}';
          final page = await _client.get('/invoices?$query', bearer: token);
          for (final j in (page['items'] as List).cast<Map<String, dynamic>>()) {
            all.add(SupplierInvoice.fromApi(j, financing: financed[j['mark_id']]));
          }
          cursor = page['next_cursor'] as String?;
        } while (cursor != null);
        return all;
      });

  @override
  Future<FinancingQuote> quote(String markId) => _call(() async =>
      FinancingQuote.fromApi(await _client.post('/financing/quote', bearer: await _token(), body: {'mark_id': markId})));

  @override
  Future<Financing> request(String markId) => _call(() async => Financing.fromApi(await _client.post('/financing',
      bearer: await _token(), body: {'mark_id': markId, 'accept': true, 'consent': true})));

  @override
  Future<Financing> financing(String id) =>
      _call(() async => Financing.fromApi(await _client.get('/financing/${Uri.encodeComponent(id)}', bearer: await _token())));

  @override
  Future<Wallets> wallets() => _call(() async => Wallets.fromApi(await _client.get('/wallets', bearer: await _token())));

  @override
  Future<VatSummary> vatSummary() => _call(() async {
        final insights = await _client.get('/insights', bearer: await _token());
        return VatSummary.fromApi(insights['vat'] as Map<String, dynamic>);
      });

  @override
  Future<VatPayment> payVat(String amount, {required String key}) => _call(() async => VatPayment.fromApi(
      await _client.post('/vat/payments', bearer: await _token(), body: {'amount': amount}, headers: {'Idempotency-Key': key})));

  @override
  Future<List<VatPayment>> vatPayments() => _call(() async {
        final page = await _client.get('/vat/payments', bearer: await _token());
        return (page['items'] as List).cast<Map<String, dynamic>>().map(VatPayment.fromApi).toList();
      });

  @override
  Future<PayoutCode> sendPayoutCode() =>
      _call(() async => PayoutCode.fromApi(await _client.post('/wallets/payout/code', bearer: await _token(), body: const {})));

  @override
  Future<PayoutWalletChange> changePayoutWallet(String walletNumber, String code) => _call(() async =>
      PayoutWalletChange.fromApi(await _client.put('/wallets/payout',
          bearer: await _token(), body: {'wallet_number': walletNumber.trim(), 'otp': code.trim()})));

  @override
  Future<BuyerInvoice> addInvoice({required String markId, required String buyerTpin, required String grossAmount}) =>
      _call(() async => BuyerInvoice.fromApi(await _client.post('/invoices',
          bearer: await _token(),
          body: {'mark_id': markId.trim().toUpperCase(), 'buyer_tpin': buyerTpin.trim(), 'gross_amount': grossAmount})));

  /// API errors already carry a plain-language message; screens show it as is.
  Future<T> _call<T>(Future<T> Function() request) async {
    try {
      return await request();
    } on ApiException catch (e) {
      final reasons = (e.details?['reasons'] as List?)?.cast<String>() ?? const <String>[];
      final fields = (e.details?['fields'] as List?)?.cast<String>() ?? const <String>[];
      throw FinancingException(e.message, code: e.code, reasons: reasons, available: e.details?['available'] as String?, fields: fields);
    }
  }
}
