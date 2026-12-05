import '../../../core/api/api_client.dart';

/// A screen the assistant offers as a button (`actions` in POST /assistant/ask).
class AssistantAction {
  const AssistantAction({required this.screen, required this.label, this.params = const {}});

  factory AssistantAction.fromApi(Map<String, dynamic> j) => AssistantAction(
        screen: j['screen'] as String,
        label: j['label'] as String? ?? j['screen'] as String,
        params: (j['params'] as Map?)?.cast<String, dynamic>() ?? const {},
      );

  /// home, invoices, invoice, submit_invoice, financing, wallets, payout_wallet,
  /// vat_payment, invoice_review, payments_due, notifications, insights.
  final String screen;
  final String label;
  final Map<String, dynamic> params;
}

/// One answer from the Virtual Assistant (FR-J). It explains; it never acts.
class AssistantReply {
  const AssistantReply({
    required this.answer,
    this.intent = '',
    this.details = const [],
    this.actions = const [],
    this.canAnswer = true,
    this.refused = false,
    this.referTo,
    this.estimate = false,
    this.disclaimer = '',
  });

  factory AssistantReply.fromApi(Map<String, dynamic> j) => AssistantReply(
        intent: j['intent'] as String? ?? '',
        answer: j['answer'] as String? ?? '',
        details: (j['details'] as List? ?? const []).cast<String>(),
        actions: (j['actions'] as List? ?? const [])
            .cast<Map<String, dynamic>>()
            .map(AssistantAction.fromApi)
            .toList(),
        canAnswer: j['can_answer'] as bool? ?? true,
        refused: j['refused'] as bool? ?? false,
        referTo: j['refer_to'] as String?,
        estimate: j['estimate'] as bool? ?? false,
        disclaimer: j['disclaimer'] as String? ?? '',
      );

  final String intent;
  final String answer;
  final List<String> details;
  final List<AssistantAction> actions;
  final bool canAnswer;

  /// Asked to act ("pay this for me") or to decide tax: it says no, and who can.
  final bool refused;
  final String? referTo;

  /// Built on estimates (FR-K-008).
  final bool estimate;
  final String disclaimer;
}

abstract class AssistantService {
  Future<AssistantReply> ask(String question);
}

/// [AssistantService] against POST /assistant/ask.
class HttpAssistantService implements AssistantService {
  HttpAssistantService(this._client, {required Future<String> Function() accessToken}) : _token = accessToken;

  final ApiClient _client;
  final Future<String> Function() _token;

  @override
  Future<AssistantReply> ask(String question) async => AssistantReply.fromApi(
      await _client.post('/assistant/ask', bearer: await _token(), body: {'question': question}));
}

/// Canned answers for tests and `USE_MOCK_AUTH=true`. The real rules live in the API.
class MockAssistantService implements AssistantService {
  final List<String> asked = [];

  static const _disclaimer = 'I explain your Smart-Factor records and how the app works. I cannot approve financing, '
      'make payments, change invoices or account details, or decide how much tax you owe. SIMULATION: demo data only.';

  @override
  Future<AssistantReply> ask(String question) async {
    asked.add(question);
    final q = question.toLowerCase();
    if (RegExp(r'^\s*(please\s+)?(pay|approve|release|delete)\b|can you (pay|approve)').hasMatch(q)) {
      return const AssistantReply(
        intent: 'refused_action',
        answer: "I can't do that for you. I only explain: payments and approvals are done by you on the right screen, "
            'or decided by the financing partner or ZRA.',
        refused: true,
        referTo: 'Smart-Factor support (in the app: Account > Help)',
        actions: [AssistantAction(screen: 'home', label: 'Home')],
        disclaimer: _disclaimer,
      );
    }
    if (q.contains('vat')) {
      return const AssistantReply(
        intent: 'vat',
        answer: 'Your VAT wallet has K16,000.00 (K0.00 is already on its way to ZRA). VAT set aside and not yet paid: '
            'K16,000.00. It should be paid by 2027-01-18.',
        details: ['The VAT wallet is a set-aside, not your final VAT liability.'],
        actions: [AssistantAction(screen: 'vat_payment', label: 'Pay VAT')],
        disclaimer: _disclaimer,
      );
    }
    if (q.contains('financ') || q.contains('advance')) {
      return const AssistantReply(
        intent: 'financing',
        answer: '1 invoice(s) can be financed now, for an indicative advance of about K80,000.00 (estimate, not an offer).',
        details: ['ZRA-MK-000123 (INV-2026-0042): about K80,000.00, buyer pays by 2027-01-31'],
        estimate: true,
        actions: [AssistantAction(screen: 'financing', label: 'Financing')],
        disclaimer: _disclaimer,
      );
    }
    return const AssistantReply(
      intent: 'unknown',
      answer: "Sorry, I can't answer that reliably. Try asking about an invoice (with its Mark ID), your cash, "
          'VAT or financing, or "how do I ...".',
      canAnswer: false,
      referTo: 'Smart-Factor support (in the app: Account > Help)',
      disclaimer: _disclaimer,
    );
  }
}
