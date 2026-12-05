/// Where the buyer's decision on an invoice stands.
enum BuyerDecision {
  /// Waiting for the buyer.
  pending,

  /// Buyer confirmed delivery but has not yet committed to pay.
  deliveryConfirmed,

  /// Buyer confirmed delivery and committed to pay on the due date.
  committed,

  /// Buyer disputed the invoice. Financing is blocked.
  disputed,

  /// Buyer asked the supplier a question. Still waiting for a decision.
  questioned;

  String get label {
    switch (this) {
      case BuyerDecision.pending:
        return 'Waiting for you';
      case BuyerDecision.deliveryConfirmed:
        return 'Delivery confirmed';
      case BuyerDecision.committed:
        return 'Committed to pay';
      case BuyerDecision.disputed:
        return 'Disputed';
      case BuyerDecision.questioned:
        return 'Question sent';
    }
  }

  /// True while the buyer still needs to act.
  bool get needsAction =>
      this == BuyerDecision.pending ||
      this == BuyerDecision.deliveryConfirmed ||
      this == BuyerDecision.questioned;
}

/// A verified Smart Invoice as the buyer sees it.
///
/// Fields follow docs/api-contract.md. Amounts are decimal strings
/// (e.g. "116000.00"); screens never recalculate them.
class BuyerInvoice {
  const BuyerInvoice({
    required this.markId,
    required this.invoiceNumber,
    required this.supplierTpin,
    required this.supplierName,
    required this.buyerTpin,
    required this.buyerName,
    required this.issueDate,
    required this.dueDate,
    required this.netAmount,
    required this.vatAmount,
    required this.grossAmount,
    this.decision = BuyerDecision.pending,
    this.decidedAt,
    this.note,
    this.status = 'verified',
  });

  /// An invoice from `GET /invoices` or `GET /invoices/{mark_id}` (api/README.md, slices 2 and 3).
  factory BuyerInvoice.fromApi(Map<String, dynamic> j) {
    final supplier = j['supplier'] as Map<String, dynamic>? ?? const {};
    final buyer = j['buyer'] as Map<String, dynamic>? ?? const {};
    final decision = j['buyer_decision'] as Map<String, dynamic>? ?? const {};
    final commitment = j['commitment'] as Map<String, dynamic>? ?? const {};
    final committed = commitment['status'] == 'committed';
    final decidedAt = committed ? commitment['committed_at'] : decision['decided_at'];
    return BuyerInvoice(
      markId: j['mark_id'] as String,
      invoiceNumber: j['invoice_number'] as String? ?? j['mark_id'] as String,
      supplierTpin: supplier['tpin'] as String? ?? '',
      supplierName: supplier['name'] as String? ?? '',
      buyerTpin: buyer['tpin'] as String? ?? '',
      buyerName: buyer['name'] as String? ?? '',
      issueDate: j['issue_date'] as String,
      dueDate: (committed ? commitment['due_date'] : null) as String? ?? j['due_date'] as String,
      netAmount: j['net_amount'] as String,
      vatAmount: j['vat_amount'] as String,
      grossAmount: j['gross_amount'] as String,
      decision: committed ? BuyerDecision.committed : _decisionFromApi(decision['decision'] as String?),
      decidedAt: decidedAt is String ? DateTime.parse(decidedAt).toLocal() : null,
      note: decision['reason'] as String?,
      status: j['status'] as String? ?? 'verified',
    );
  }

  static BuyerDecision _decisionFromApi(String? value) => switch (value) {
        'confirmed' => BuyerDecision.deliveryConfirmed,
        'disputed' => BuyerDecision.disputed,
        'clarification_requested' => BuyerDecision.questioned,
        _ => BuyerDecision.pending,
      };

  final String markId;
  final String invoiceNumber;
  final String supplierTpin;
  final String supplierName;
  final String buyerTpin;
  final String buyerName;
  final String issueDate; // yyyy-mm-dd
  final String dueDate; // yyyy-mm-dd
  final String netAmount;
  final String vatAmount;
  final String grossAmount;

  final BuyerDecision decision;

  /// When the last decision was made.
  final DateTime? decidedAt;

  /// Dispute reason or question text.
  final String? note;

  /// The invoice status from the API (verified, buyer_confirmed, financed, overdue, frozen, settled, ...).
  final String status;

  /// Financed: the buyer pays into the Zamtel escrow on the due date (Module 3).
  /// Still payable when overdue, or frozen for review (the money waits in escrow).
  bool get payable => status == 'financed' || status == 'overdue' || status == 'frozen';

  bool get paid => status == 'settled';

  BuyerInvoice withStatus(String status) => BuyerInvoice(
        markId: markId,
        invoiceNumber: invoiceNumber,
        supplierTpin: supplierTpin,
        supplierName: supplierName,
        buyerTpin: buyerTpin,
        buyerName: buyerName,
        issueDate: issueDate,
        dueDate: dueDate,
        netAmount: netAmount,
        vatAmount: vatAmount,
        grossAmount: grossAmount,
        decision: decision,
        decidedAt: decidedAt,
        note: note,
        status: status,
      );

  BuyerInvoice withDecision(
    BuyerDecision decision, {
    required DateTime decidedAt,
    String? note,
  }) {
    return BuyerInvoice(
      markId: markId,
      invoiceNumber: invoiceNumber,
      supplierTpin: supplierTpin,
      supplierName: supplierName,
      buyerTpin: buyerTpin,
      buyerName: buyerName,
      issueDate: issueDate,
      dueDate: dueDate,
      netAmount: netAmount,
      vatAmount: vatAmount,
      grossAmount: grossAmount,
      decision: decision,
      decidedAt: decidedAt,
      note: note ?? this.note,
      status: status,
    );
  }
}

/// "116000.00" -> "K116,000.00". Formatting only; no arithmetic.
String formatKwacha(String amount) {
  final parts = amount.split('.');
  final whole = parts[0];
  final buffer = StringBuffer();
  for (var i = 0; i < whole.length; i++) {
    if (i > 0 && (whole.length - i) % 3 == 0) buffer.write(',');
    buffer.write(whole[i]);
  }
  final cents = parts.length > 1 ? '.${parts[1]}' : '';
  return 'K$buffer$cents';
}

/// "2027-01-31" -> "31 Jan 2027".
String formatDate(String isoDate) {
  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];
  final d = DateTime.parse(isoDate);
  return '${d.day} ${months[d.month - 1]} ${d.year}';
}
