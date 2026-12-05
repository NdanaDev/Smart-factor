import 'buyer_invoice.dart';
import 'buyer_service.dart';

/// In-memory buyer service for development. SIMULATION: uses the same
/// synthetic invoices and TPINs as mock-services/vsdc. Stores nothing
/// permanently.
///
/// [buyerTpin] is the signed-in buyer's business TPIN, as the API takes it
/// from the session token.
class MockBuyerService implements BuyerService {
  MockBuyerService({required this.buyerTpin, List<BuyerInvoice>? invoices, DateTime Function()? clock})
      : _clock = clock ?? DateTime.now {
    for (final invoice in invoices ?? sampleInvoices) {
      _invoices[invoice.markId] = invoice;
    }
  }

  final String buyerTpin;
  final DateTime Function() _clock;
  final Map<String, BuyerInvoice> _invoices = {};

  /// Matches ZRA-MK-000123 and ZRA-MK-000124 in mock-services/vsdc.
  static const sampleInvoices = [
    BuyerInvoice(
      markId: 'ZRA-MK-000123',
      invoiceNumber: 'INV-2026-0042',
      supplierTpin: '1000000001',
      supplierName: 'Kafue Demo Supplies Ltd',
      buyerTpin: '1000000002',
      buyerName: 'Lusaka Demo Holdings Plc',
      issueDate: '2026-12-02',
      dueDate: '2027-01-31',
      netAmount: '100000.00',
      vatAmount: '16000.00',
      grossAmount: '116000.00',
    ),
    BuyerInvoice(
      markId: 'ZRA-MK-000124',
      invoiceNumber: 'NDE-2026-0310',
      supplierTpin: '1000000003',
      supplierName: 'Ndola Demo Engineering Ltd',
      buyerTpin: '1000000004',
      buyerName: 'Kitwe Demo Mining Services Ltd',
      issueDate: '2026-11-20',
      dueDate: '2027-01-19',
      netAmount: '25000.00',
      vatAmount: '4000.00',
      grossAmount: '29000.00',
    ),
  ];

  @override
  Future<List<BuyerInvoice>> invoices() async {
    final list = _invoices.values.where((i) => i.buyerTpin == buyerTpin).toList()
      ..sort((a, b) => b.issueDate.compareTo(a.issueDate));
    return list;
  }

  @override
  Future<BuyerInvoice> confirmDelivery(String markId) async {
    final invoice = _ownInvoice(markId);
    _requireOpen(invoice);
    return _save(invoice.withDecision(
      BuyerDecision.deliveryConfirmed,
      decidedAt: _clock(),
    ));
  }

  @override
  Future<BuyerInvoice> commitToPay(String markId) async {
    final invoice = _ownInvoice(markId);
    if (invoice.decision != BuyerDecision.deliveryConfirmed) {
      throw BuyerException('Confirm delivery before committing to pay.');
    }
    // In mock mode nobody finances the invoice, so a commitment is treated as
    // financed straight away: that lets the Pay button be tried without a backend.
    return _save(invoice.withDecision(
      BuyerDecision.committed,
      decidedAt: _clock(),
    ).withStatus('financed'));
  }

  /// SIMULATION: the payment is accepted and settles at once.
  @override
  Future<BuyerPayment> pay(String markId) async {
    final invoice = _ownInvoice(markId);
    if (!invoice.payable) {
      throw BuyerException(invoice.paid ? 'This invoice is already paid.' : "This invoice can't be paid yet.");
    }
    _save(invoice.withStatus('settled'));
    return BuyerPayment(status: 'pending', amount: invoice.grossAmount, reference: 'ZMT-MOCK01');
  }

  @override
  Future<BuyerInvoice> dispute(String markId, {required String reason}) async {
    final invoice = _ownInvoice(markId);
    _requireOpen(invoice);
    if (reason.trim().isEmpty) {
      throw BuyerException('Give a reason for the dispute.');
    }
    return _save(invoice.withDecision(
      BuyerDecision.disputed,
      decidedAt: _clock(),
      note: reason.trim(),
    ));
  }

  @override
  Future<BuyerInvoice> askQuestion(String markId, {required String question}) async {
    final invoice = _ownInvoice(markId);
    _requireOpen(invoice);
    if (question.trim().isEmpty) {
      throw BuyerException('Type your question.');
    }
    return _save(invoice.withDecision(
      BuyerDecision.questioned,
      decidedAt: _clock(),
      note: question.trim(),
    ));
  }

  /// Blocks a buyer acting on an invoice addressed to another TPIN.
  BuyerInvoice _ownInvoice(String markId) {
    final invoice = _invoices[markId];
    if (invoice == null) {
      throw BuyerException('Invoice $markId was not found.');
    }
    if (invoice.buyerTpin != buyerTpin) {
      throw BuyerException(
          'This invoice is addressed to a different buyer TPIN.');
    }
    return invoice;
  }

  void _requireOpen(BuyerInvoice invoice) {
    if (invoice.decision == BuyerDecision.committed ||
        invoice.decision == BuyerDecision.disputed) {
      throw BuyerException(
          'You already decided on this invoice (${invoice.decision.label}).');
    }
  }

  BuyerInvoice _save(BuyerInvoice invoice) =>
      _invoices[invoice.markId] = invoice;
}
