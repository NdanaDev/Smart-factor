/// Models for Module 3 (financing, wallets, settlement), as the API returns
/// them (api/src/services/financing.js). Amounts are decimal strings such as
/// "116000.00": every figure comes from the rules engine on the server, and
/// screens only format it, never recalculate it.
library;

/// The one list of financing states (docs/flows.md, "Financing states").
enum FinancingState {
  requested,
  pendingLenderDecision,
  referred,
  approved,
  advanceDisbursed,
  awaitingBuyerPayment,
  paymentReceived,
  settlementProcessing,
  settled,
  declined,
  failed,
  overdue,
  onHold,
  underReview;

  static FinancingState parse(String value) => switch (value) {
        'requested' => requested,
        'pending_lender_decision' => pendingLenderDecision,
        'referred' => referred,
        'approved' => approved,
        'advance_disbursed' => advanceDisbursed,
        'awaiting_buyer_payment' => awaitingBuyerPayment,
        'payment_received' => paymentReceived,
        'settlement_processing' => settlementProcessing,
        'settled' => settled,
        'declined' => declined,
        'failed' => failed,
        'overdue' => overdue,
        'on_hold' => onHold,
        'under_review' => underReview,
        _ => throw FormatException('Unknown financing state $value'),
      };

  /// What the supplier sees. The lender is never named (TD-04).
  String get label => switch (this) {
        requested || pendingLenderDecision => 'Being assessed',
        referred => 'Under review',
        approved => 'Approved',
        advanceDisbursed => 'Advance paid',
        awaitingBuyerPayment => 'Awaiting buyer payment',
        paymentReceived => 'Payment received',
        settlementProcessing => 'Settling',
        settled => 'Settled',
        declined => 'Declined',
        failed => 'Not completed',
        overdue => 'Overdue',
        onHold => 'On hold',
        underReview => 'Under review',
      };

  /// Where a state sits on the main path (requested … settled); -1 for exceptions.
  int get step => switch (this) {
        requested || pendingLenderDecision || referred => 0,
        approved => 1,
        advanceDisbursed => 2,
        awaitingBuyerPayment || overdue => 3,
        paymentReceived => 4,
        settlementProcessing => 5,
        settled => 6,
        declined || failed || onHold || underReview => -1,
      };

  bool get isFinished => this == settled || this == declined || this == failed;
}

/// The offer for an invoice (`POST /financing/quote`).
class FinancingQuote {
  const FinancingQuote({
    required this.markId,
    required this.advance,
    required this.interest,
    required this.vatSetAside,
    required this.operating,
    required this.repayment,
    required this.dueDate,
    required this.termDays,
    required this.termsNote,
    required this.consentWording,
  });

  factory FinancingQuote.fromApi(Map<String, dynamic> j) => FinancingQuote(
        markId: j['mark_id'] as String,
        advance: j['advance'] as String,
        interest: j['interest'] as String,
        vatSetAside: j['vat_set_aside'] as String,
        operating: j['operating'] as String,
        repayment: j['repayment'] as String,
        dueDate: j['due_date'] as String,
        termDays: (j['term_days'] as num).toInt(),
        termsNote: j['terms_note'] as String? ?? '',
        consentWording: j['consent_wording'] as String? ?? '',
      );

  final String markId;
  final String advance;
  final String interest;
  final String vatSetAside;
  final String operating;
  final String repayment;
  final String dueDate;
  final int termDays;
  final String termsNote;

  /// The exact text the supplier agrees to; recorded with the request.
  final String consentWording;
}

class Payout {
  const Payout({required this.leg, required this.amount, required this.state, required this.attempts});

  factory Payout.fromApi(Map<String, dynamic> j) => Payout(
        leg: j['leg'] as String,
        amount: j['amount'] as String,
        state: j['state'] as String,
        attempts: (j['attempts'] as num?)?.toInt() ?? 1,
      );

  /// `lender_repayment` or `supplier_residual`.
  final String leg;
  final String amount;

  /// `pending`, `completed` or `failed`.
  final String state;
  final int attempts;

  bool get toSupplier => leg == 'supplier_residual';
}

/// One financing (`GET /financing/{id}`).
class Financing {
  const Financing({
    required this.id,
    required this.markId,
    required this.state,
    required this.invoiceTotal,
    required this.offer,
    required this.collected,
    required this.outstanding,
    required this.payouts,
    required this.balanced,
    this.heldFrom,
    this.decisionReason,
    this.breakdown,
  });

  factory Financing.fromApi(Map<String, dynamic> j) {
    final offer = j['offer'] as Map<String, dynamic>;
    final decision = j['decision'] as Map<String, dynamic>?;
    final reconciliation = j['reconciliation'] as Map<String, dynamic>? ?? const {};
    final breakdown = reconciliation['breakdown'] as Map<String, dynamic>?;
    return Financing(
      id: j['financing_id'] as String,
      markId: j['mark_id'] as String,
      state: FinancingState.parse(j['state'] as String),
      heldFrom: j['held_from'] as String?,
      invoiceTotal: j['invoice_total'] as String,
      offer: FinancingQuote(
        markId: j['mark_id'] as String,
        advance: offer['advance'] as String,
        interest: offer['interest'] as String,
        vatSetAside: offer['vat_set_aside'] as String,
        operating: offer['operating'] as String,
        repayment: offer['repayment'] as String,
        dueDate: offer['due_date'] as String,
        termDays: (offer['term_days'] as num).toInt(),
        termsNote: offer['terms_note'] as String? ?? '',
        consentWording: '',
      ),
      decisionReason: decision?['reason'] as String?,
      collected: j['collected'] as String,
      outstanding: j['outstanding'] as String,
      payouts: (j['payouts'] as List? ?? const []).cast<Map<String, dynamic>>().map(Payout.fromApi).toList(),
      balanced: reconciliation['balanced'] as bool? ?? true,
      breakdown: breakdown == null ? null : SettlementBreakdown.fromApi(breakdown),
    );
  }

  final String id;
  final String markId;
  final FinancingState state;
  final String? heldFrom;
  final String invoiceTotal;
  final FinancingQuote offer;

  /// Why the request was declined or referred; may be shown, the lender is never named.
  final String? decisionReason;

  /// Where the financing sits on the main path. While it is on hold (or under review) that is
  /// where it was held from, so the timeline keeps its ticks; -1 when that is not known.
  int get progressStep {
    final held = heldFrom;
    if (state.step >= 0 || held == null) return state.step;
    try {
      return FinancingState.parse(held).step;
    } on FormatException {
      return -1;
    }
  }
  final String collected;
  final String outstanding;
  final List<Payout> payouts;

  /// The rules engine's reconciliation of the stored records.
  final bool balanced;

  /// Where the invoice money went; present once the buyer has paid in full.
  final SettlementBreakdown? breakdown;
}

/// `reconcile()`'s breakdown: supplier total + VAT allocation + interest = invoice.
class SettlementBreakdown {
  const SettlementBreakdown({
    required this.supplierTotal,
    required this.vatAllocated,
    required this.principal,
    required this.interest,
  });

  factory SettlementBreakdown.fromApi(Map<String, dynamic> j) => SettlementBreakdown(
        supplierTotal: j['supplier_total'] as String,
        vatAllocated: j['vat_allocated'] as String,
        principal: j['lender_principal'] as String,
        interest: j['lender_interest'] as String,
      );

  final String supplierTotal;
  final String vatAllocated;
  final String principal;
  final String interest;
}

/// An invoice as its supplier sees it (`GET /invoices`), with its financing if there is one.
class SupplierInvoice {
  const SupplierInvoice({
    required this.markId,
    required this.invoiceNumber,
    required this.buyerName,
    required this.grossAmount,
    required this.dueDate,
    required this.status,
    required this.committed,
    this.financing,
  });

  factory SupplierInvoice.fromApi(Map<String, dynamic> j, {Financing? financing}) {
    final buyer = j['buyer'] as Map<String, dynamic>? ?? const {};
    final commitment = j['commitment'] as Map<String, dynamic>? ?? const {};
    final committed = commitment['status'] == 'committed';
    return SupplierInvoice(
      markId: j['mark_id'] as String,
      invoiceNumber: j['invoice_number'] as String? ?? j['mark_id'] as String,
      buyerName: buyer['name'] as String? ?? buyer['tpin'] as String? ?? '',
      grossAmount: j['gross_amount'] as String? ?? '0.00',
      dueDate: (committed ? commitment['due_date'] : null) as String? ?? j['due_date'] as String? ?? '',
      status: j['status'] as String,
      committed: committed,
      financing: financing,
    );
  }

  final String markId;
  final String invoiceNumber;
  final String buyerName;
  final String grossAmount;
  final String dueDate;

  /// The invoice status (submitted, verified, buyer_confirmed, financed, settled, ...).
  final String status;
  final bool committed;

  /// The live (or latest) financing of this invoice, if any.
  final Financing? financing;

  /// Ready for "Get paid early": the buyer confirmed and committed, nothing live yet.
  bool get canRequest =>
      status == 'buyer_confirmed' && committed && (financing == null || financing!.state.isFinished && financing!.state != FinancingState.settled);

  String get label {
    final f = financing;
    if (f != null && !(f.state == FinancingState.declined || f.state == FinancingState.failed)) return f.state.label;
    return switch (status) {
      'submitted' => 'Checking with ZRA',
      'verification_failed' => 'Rejected',
      'verified' => 'Waiting for buyer',
      'buyer_confirmed' => committed ? 'Ready to get paid early' : 'Waiting for buyer',
      'disputed' => 'Disputed',
      'financed' => 'Financed',
      'frozen' => 'On hold',
      'overdue' => 'Overdue',
      'settled' => 'Settled',
      _ => status,
    };
  }
}

class WalletTransaction {
  const WalletTransaction({required this.direction, required this.amount, required this.purpose, this.markId, this.reference});

  factory WalletTransaction.fromApi(Map<String, dynamic> j) => WalletTransaction(
        direction: j['direction'] as String,
        amount: j['amount'] as String,
        purpose: j['purpose'] as String,
        markId: j['mark_id'] as String?,
        reference: j['reference'] as String?,
      );

  final String direction;
  final String amount;
  final String purpose;
  final String? markId;
  final String? reference;

  bool get isCredit => direction == 'credit';

  String get label => switch (purpose) {
        'advance_operating' => 'Advance',
        'advance_vat' => 'VAT allocation',
        'supplier_residual' => 'Balance at settlement',
        'vat_payment' => 'VAT payment',
        _ => purpose,
      };
}

class Wallet {
  const Wallet({required this.number, required this.balance, required this.transactions, this.restricted = false, this.status});

  factory Wallet.fromApi(Map<String, dynamic> j) => Wallet(
        number: j['wallet'] as String?,
        balance: j['balance'] as String? ?? '0.00',
        restricted: j['restricted'] as bool? ?? false,
        status: j['status'] as String?,
        transactions:
            (j['transactions'] as List? ?? const []).cast<Map<String, dynamic>>().map(WalletTransaction.fromApi).toList(),
      );

  /// Null until the first advance opens the wallet.
  final String? number;
  final String balance;
  final bool restricted;
  final List<WalletTransaction> transactions;

  bool get isOpen => number != null;

  /// `active`, or `held` after a payout wallet change close to a settlement:
  /// no payout goes to it until the Zamtel-Admin confirms the change.
  final String? status;

  bool get held => status == 'held';
}

class Wallets {
  const Wallets({required this.operating, required this.vat});

  factory Wallets.fromApi(Map<String, dynamic> j) => Wallets(
        operating: Wallet.fromApi(j['operating'] as Map<String, dynamic>),
        vat: Wallet.fromApi(j['vat'] as Map<String, dynamic>),
      );

  final Wallet operating;
  final Wallet vat;
}

/// The VAT section of `GET /insights` (supplier): every figure from the API.
class VatSummary {
  const VatSummary({required this.walletBalance, required this.onItsWay, required this.toPay, this.dueBy});

  factory VatSummary.fromApi(Map<String, dynamic> j) => VatSummary(
        walletBalance: j['vat_wallet'] as String? ?? '0.00',
        onItsWay: j['on_its_way'] as String? ?? '0.00',
        toPay: j['to_pay'] as String? ?? '0.00',
        dueBy: j['due_by'] as String?,
      );

  /// What is in the restricted VAT wallet now.
  final String walletBalance;

  /// VAT payments sent but not yet confirmed by Zamtel.
  final String onItsWay;

  /// VAT set aside that hasn't been paid yet (the oldest allocations first).
  final String toPay;

  /// When the oldest unpaid allocation is due (the 18th of the next month), or null.
  final String? dueBy;

  bool get nothingToPay => toPay == '0.00';
}

/// One VAT payment from the VAT wallet to ZRA (`POST /vat/payments`, SIMULATION).
class VatPayment {
  const VatPayment({required this.id, required this.amount, required this.status, this.reference, this.reason});

  factory VatPayment.fromApi(Map<String, dynamic> j) => VatPayment(
        id: j['payment_id'] as String,
        amount: j['amount'] as String,
        status: j['status'] as String,
        reference: j['reference'] as String?,
        reason: j['reason'] as String?,
      );

  final String id;
  final String amount;

  /// `pending` until Zamtel confirms it, then `completed` or `failed`.
  final String status;
  final String? reference;
  final String? reason;

  String get label => switch (status) {
        'completed' => 'Paid to ZRA',
        'failed' => 'Failed',
        _ => 'On its way',
      };
}

/// A step-up code was sent by SMS (Africa's Talking sandbox: SIMULATION).
class PayoutCode {
  const PayoutCode({this.devCode, this.expiresIn});

  factory PayoutCode.fromApi(Map<String, dynamic> j) =>
      PayoutCode(devCode: j['dev_code'] as String?, expiresIn: (j['expires_in'] as num?)?.toInt());

  /// Only in a development build (AUTH_DEV_CODES): the code itself, so it can be tested without SMS.
  final String? devCode;
  final int? expiresIn;
}

/// The result of `PUT /wallets/payout`.
class PayoutWalletChange {
  const PayoutWalletChange({required this.wallet, required this.held, required this.message});

  factory PayoutWalletChange.fromApi(Map<String, dynamic> j) => PayoutWalletChange(
        wallet: j['wallet'] as String,
        held: j['payout_hold'] as bool? ?? false,
        message: j['message'] as String? ?? 'Your payout wallet is changed',
      );

  final String wallet;

  /// True when a payment is due soon: payouts wait until the Zamtel-Admin confirms the change.
  final bool held;
  final String message;
}
