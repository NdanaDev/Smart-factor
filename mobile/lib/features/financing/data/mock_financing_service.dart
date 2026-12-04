import 'financing_models.dart';
import 'financing_service.dart';

/// In-memory [FinancingService] for `USE_MOCK_AUTH=true`: the K116,000 worked
/// example (rules-engine/fixtures/worked-example.json). SIMULATION data only.
///
/// ZRA-MK-000123 is ready to finance; ZRA-MK-000125 is still waiting for the
/// buyer. Accepting the offer pays the advance straight away (as if Zamtel's
/// callbacks had arrived) and leaves the financing awaiting the buyer's payment.
class MockFinancingService implements FinancingService {
  MockFinancingService();

  Financing? _financing;
  final List<VatPayment> _vatPayments = [];
  final Map<String, VatPayment> _vatByKey = {};

  static const _quote = FinancingQuote(
    markId: 'ZRA-MK-000123',
    advance: '80000.00',
    interest: '1600.00',
    vatSetAside: '16000.00',
    operating: '64000.00',
    repayment: '81600.00',
    dueDate: '2027-01-31',
    termDays: 60,
    termsNote: 'Funded by a licensed financing partner.',
    consentWording:
        "I agree that Smart-Factor shares this invoice and the buyer's commitment with a licensed financing partner, to decide on this advance.",
  );

  @override
  Future<List<SupplierInvoice>> invoices() async => [
        SupplierInvoice(
          markId: 'ZRA-MK-000123',
          invoiceNumber: 'INV-2026-0042',
          buyerName: 'Lusaka Demo Holdings Plc',
          grossAmount: '116000.00',
          dueDate: '2027-01-31',
          status: _financing == null ? 'buyer_confirmed' : 'financed',
          committed: true,
          financing: _financing,
        ),
        const SupplierInvoice(
          markId: 'ZRA-MK-000125',
          invoiceNumber: 'INV-2026-0045',
          buyerName: 'Lusaka Demo Holdings Plc',
          grossAmount: '50000.00',
          dueDate: '2027-01-30',
          status: 'verified',
          committed: false,
        ),
      ];

  @override
  Future<FinancingQuote> quote(String markId) async {
    if (markId != _quote.markId) {
      throw FinancingException("This invoice can't be financed yet", code: 'NOT_ELIGIBLE', reasons: ['NOT_CONFIRMED']);
    }
    if (_financing != null) {
      throw FinancingException("This invoice can't be financed yet", code: 'NOT_ELIGIBLE', reasons: ['ALREADY_FINANCED']);
    }
    return _quote;
  }

  @override
  Future<Financing> request(String markId) async {
    await quote(markId);
    return _financing = const Financing(
      id: 'mock-financing-1',
      markId: 'ZRA-MK-000123',
      state: FinancingState.awaitingBuyerPayment,
      invoiceTotal: '116000.00',
      offer: _quote,
      collected: '0.00',
      outstanding: '116000.00',
      payouts: [],
      balanced: true,
    );
  }

  @override
  Future<Financing> financing(String id) async {
    final f = _financing;
    if (f == null || f.id != id) throw FinancingException('No such financing', code: 'NOT_FOUND');
    return f;
  }

  @override
  Future<Wallets> wallets() async {
    final open = _financing != null;
    return Wallets(
      operating: Wallet(
        number: open ? 'ZM-WAL-260977123456' : null,
        balance: open ? '64000.00' : '0.00',
        transactions: open
            ? const [WalletTransaction(direction: 'credit', amount: '64000.00', purpose: 'advance_operating', markId: 'ZRA-MK-000123')]
            : const [],
      ),
      vat: Wallet(
        number: open ? 'ZM-VAT-260977123456' : null,
        balance: open ? '16000.00' : '0.00',
        restricted: true,
        transactions: open
            ? const [WalletTransaction(direction: 'credit', amount: '16000.00', purpose: 'advance_vat', markId: 'ZRA-MK-000123')]
            : const [],
      ),
    );
  }

  /// The worked example's K16,000 VAT set-aside, due by the 18th of the next month.
  @override
  Future<VatSummary> vatSummary() async {
    final open = _financing != null;
    final paid = _vatPayments.any((p) => p.amount == '16000.00');
    return VatSummary(
      walletBalance: open && !paid ? '16000.00' : '0.00',
      onItsWay: '0.00',
      toPay: open && !paid ? '16000.00' : '0.00',
      dueBy: open && !paid ? '2027-01-18' : null,
    );
  }

  /// SIMULATION: only the whole K16,000 can be paid here; the same key returns the same payment.
  @override
  Future<VatPayment> payVat(String amount, {required String key}) async {
    final existing = _vatByKey[key];
    if (existing != null) return existing;
    final summary = await vatSummary();
    if (amount != summary.toPay || summary.nothingToPay) {
      throw FinancingException('Your VAT wallet has ${summary.walletBalance} available',
          code: 'INSUFFICIENT_VAT_BALANCE', available: summary.walletBalance);
    }
    final payment = VatPayment(id: 'mock-vat-${_vatPayments.length + 1}', amount: amount, status: 'completed', reference: 'ZMT-VAT001');
    _vatPayments.insert(0, payment);
    return _vatByKey[key] = payment;
  }

  @override
  Future<List<VatPayment>> vatPayments() async => List.unmodifiable(_vatPayments);
}
