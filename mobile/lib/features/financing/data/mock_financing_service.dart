import '../../buyer/data/buyer_invoice.dart';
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
  String? _payoutWallet;
  final List<SupplierInvoice> _added = [];
  bool _payoutHeld = false;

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
        ..._added,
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
        number: open ? (_payoutWallet ?? 'ZM-WAL-260977123456') : _payoutWallet,
        status: _payoutHeld ? 'held' : 'active',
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

  /// SIMULATION: every step-up code is 123456.
  @override
  Future<PayoutCode> sendPayoutCode() async => const PayoutCode(devCode: '123456', expiresIn: 600);

  /// SIMULATION: with an advance out (a payment due), the new wallet is held, as the API does.
  @override
  Future<PayoutWalletChange> changePayoutWallet(String walletNumber, String code) async {
    if (code.trim() != '123456') throw FinancingException('That code is not right', code: 'CODE_INVALID');
    final digits = walletNumber.replaceAll(RegExp(r'\D'), '');
    if (!RegExp(r'^(0|260)?9[5-7]\d{7}$').hasMatch(digits)) {
      throw FinancingException('Enter a Zamtel Money number, like 0957123456', code: 'VALIDATION_FAILED');
    }
    final ref = 'ZM-WAL-260${digits.substring(digits.length - 9)}';
    if (ref == (_payoutWallet ?? 'ZM-WAL-260977123456')) {
      throw FinancingException('That is already your payout wallet', code: 'SAME_WALLET');
    }
    _payoutWallet = ref;
    _payoutHeld = _financing != null;
    return PayoutWalletChange(
      wallet: ref,
      held: _payoutHeld,
      message: _payoutHeld
          ? 'Your payout wallet is changed. Payouts are held until Zamtel confirms the change, because a payment is due soon'
          : 'Your payout wallet is changed',
    );
  }

  /// The supplier's other ZRA records, as in mock-services/vsdc (SIMULATION).
  static const _zra = {
    'ZRA-MK-000126': ('INV-2026-0046', '1000000002', 'Lusaka Demo Holdings Plc', '60000.00', '9600.00', '69600.00', '2027-01-24', true),
    'ZRA-MK-000127': ('INV-2026-0047', '1000000002', 'Lusaka Demo Holdings Plc', '900000.00', '144000.00', '1044000.00', '2027-02-28', true),
    'ZRA-MK-000129': ('INV-2026-0049', '1000000002', 'Lusaka Demo Holdings Plc', '20000.00', '3200.00', '23200.00', '2027-01-31', false),
  };

  @override
  Future<BuyerInvoice> addInvoice({required String markId, required String buyerTpin, required String grossAmount}) async {
    final mark = markId.trim().toUpperCase();
    if ((await invoices()).any((i) => i.markId == mark)) {
      throw FinancingException('This invoice is already registered on Smart-Factor', code: 'DUPLICATE_MARK_ID');
    }
    final r = _zra[mark];
    if (r == null) {
      throw FinancingException('ZRA has no Smart Invoice with that Mark ID. Check it and try again', code: 'INVOICE_NOT_FOUND');
    }
    final (number, tpin, buyer, net, vat, gross, due, signatureOk) = r;
    if (!signatureOk) {
      throw FinancingException('This invoice failed the ZRA signature check, so it cannot be used', code: 'SIGNATURE_INVALID');
    }
    final fields = [if (buyerTpin.trim() != tpin) 'buyer_tpin', if (grossAmount != gross) 'gross_amount'];
    if (fields.isNotEmpty) {
      throw FinancingException("Some details don't match the ZRA record", code: 'MISMATCH', fields: fields);
    }
    _added.add(SupplierInvoice(
        markId: mark, invoiceNumber: number, buyerName: buyer, grossAmount: gross, dueDate: due, status: 'verified', committed: false));
    return BuyerInvoice(
      markId: mark, invoiceNumber: number, supplierTpin: '1000000001', supplierName: 'Kafue Demo Supplies Ltd',
      buyerTpin: tpin, buyerName: buyer, issueDate: '2026-12-02', dueDate: due,
      netAmount: net, vatAmount: vat, grossAmount: gross, status: 'verified',
    );
  }
}
