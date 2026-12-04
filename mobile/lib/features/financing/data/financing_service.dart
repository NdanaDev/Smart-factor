import '../../buyer/data/buyer_invoice.dart';
import 'financing_models.dart';

/// Supplier financing operations the UI depends on (Module 3).
///
/// [HttpFinancingService] uses the Smart-Factor API (api/src/routes/financing.js);
/// [MockFinancingService] works without a backend (`USE_MOCK_AUTH=true`).
/// Who the supplier is comes from the signed-in session on the server.
abstract class FinancingService {
  /// The supplier's invoices, newest first, each with its financing if there is one.
  Future<List<SupplierInvoice>> invoices();

  /// The offer for an invoice, or a [FinancingException] with the reasons it can't be financed yet.
  Future<FinancingQuote> quote(String markId);

  /// Accepts the offer and agrees to share the invoice with the financing partner.
  /// Asking twice for the same invoice returns the same financing.
  Future<Financing> request(String markId);

  Future<Financing> financing(String id);

  Future<Wallets> wallets();

  /// The VAT wallet, what is on its way, what is still to pay and by when (`GET /insights`).
  Future<VatSummary> vatSummary();

  /// Pays [amount] (e.g. "16000.00") of VAT from the VAT wallet to ZRA (SIMULATION).
  /// [key] makes it safe to retry: the same key never pays twice.
  Future<VatPayment> payVat(String amount, {required String key});

  /// Recent VAT payments, newest first.
  Future<List<VatPayment>> vatPayments();

  /// Sends the step-up code by SMS before a payout wallet change.
  Future<PayoutCode> sendPayoutCode();

  /// Changes the payout (operating) wallet to the Zamtel Money [walletNumber], with the SMS [code].
  Future<PayoutWalletChange> changePayoutWallet(String walletNumber, String code);

  /// Adds a ZRA Smart Invoice: the API checks it against the VSDC (SIMULATION) and returns
  /// the verified record, or a [FinancingException] with the reason (and the [FinancingException.fields]
  /// that don't match). [grossAmount] is like "116000.00".
  Future<BuyerInvoice> addInvoice({required String markId, required String buyerTpin, required String grossAmount});
}

/// A refusal or failure, with a message that is safe to show to the user.
class FinancingException implements Exception {
  FinancingException(this.message, {this.code, this.reasons = const [], this.available, this.fields = const []});

  final String message;

  /// The API's error code (e.g. `NOT_ELIGIBLE`, `SUPPLIER_NOT_COMPLIANT`).
  final String? code;

  /// For `NOT_ELIGIBLE`: every reason that applies (e.g. `NOT_COMMITTED`, `CREDIT_NOTE_ISSUED`).
  final List<String> reasons;

  /// For `INSUFFICIENT_VAT_BALANCE`: what the VAT wallet can still pay.
  final String? available;

  /// For `MISMATCH`: which details differ from the ZRA record (e.g. `gross_amount`, `buyer_tpin`).
  final List<String> fields;

  @override
  String toString() => message;
}

/// Plain-language text for each eligibility reason the API can give.
String reasonText(String code) => switch (code) {
      'INVOICE_NOT_VERIFIED' => 'ZRA has not verified this invoice yet',
      'NOT_CONFIRMED' => "Your buyer hasn't confirmed delivery yet",
      'NOT_COMMITTED' => "Your buyer hasn't committed to pay yet",
      'ALREADY_FINANCED' => 'This invoice is already financed',
      'CREDIT_NOTE_ISSUED' => 'ZRA shows a credit note against this invoice',
      'TERM_TOO_LONG' => 'The due date is more than 90 days away',
      'DUE_DATE_PASSED' => 'The due date has already passed',
      'SUPPLIER_NOT_COMPLIANT' || 'SUPPLIER_NON_COMPLIANT' => 'ZRA lists your business as non-compliant',
      'TPIN_REJECTED' => 'ZRA rejected your TPIN',
      'INVOICE_DISPUTED' => 'Your buyer disputed this invoice',
      'INVOICE_FROZEN' => 'This invoice is on hold for review',
      'INVOICE_OVERDUE' => 'This invoice is overdue',
      'INVOICE_SETTLED' || 'INVOICE_FINANCED' => 'This invoice is already financed',
      _ => code.replaceAll('_', ' ').toLowerCase(),
    };
