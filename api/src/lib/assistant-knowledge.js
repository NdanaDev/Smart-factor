// The Virtual Assistant's approved knowledge (FR-J-001 to FR-J-009; docs/flows.md "Helper flows").
// Rule-based on purpose: every answer comes from this file or from the caller's own records,
// so the assistant can be tested and can never invent a figure, approve, pay or decide tax.
// No model, no outside service, no cost.

export const SUPPORT = Object.freeze({
  smart_factor: 'Smart-Factor support (in the app: Account > Help)',
  zra: 'ZRA (Zambia Revenue Authority): your tax office or the ZRA contact centre',
  lender: 'the financing partner, through the Financing screen',
});

export const DISCLAIMER = 'I explain your Smart-Factor records and how the app works. I cannot approve financing, make payments, '
  + 'change invoices or account details, or decide how much tax you owe. Figures marked as estimates are not guarantees. SIMULATION: demo data only.';

/** Screens the app can open; the app maps each key to its own screen. */
export const SCREENS = Object.freeze({
  home: 'Home',
  invoices: 'My invoices',
  invoice: 'Invoice details',
  submit_invoice: 'Add an invoice',
  financing: 'Financing',
  wallets: 'Wallets',
  payout_wallet: 'Payout wallet',
  vat_payment: 'Pay VAT',
  invoice_review: 'Invoices to review',
  payments_due: 'Payments due',
  notifications: 'Notifications',
  insights: 'Business health',
});

export const go = (screen, params = {}) => ({ screen, label: SCREENS[screen], ...(Object.keys(params).length ? { params } : {}) });

const MARK_ID = /\bZRA-?MK-?\d{3,}\b/i;
export const findMarkId = (text) => {
  const m = text.match(MARK_ID);
  return m ? m[0].toUpperCase().replace(/^ZRA-?MK-?/, 'ZRA-MK-') : null;
};

// ---------------------------------------------------------------- refusals (FR-J-008)

const ACTION = '(approve|accept|pay|send|transfer|move|release|withdraw|finance|disburse|change|update|edit|amend|delete|remove|cancel|reverse|refund|unfreeze|verify|confirm|submit|reject|dispute)';
const ASKING_ME = new RegExp(`(^|\\b)(please\\s+)?${ACTION}\\b.*\\b(for me|now|right now|immediately)\\b`, 'i');
const COMMAND = new RegExp(`^\\s*(please\\s+|kindly\\s+)?${ACTION}\\b`, 'i');
const YOU_DO = new RegExp(`\\b(can|could|will|would)\\s+you\\s+(please\\s+)?${ACTION}\\b`, 'i');
const HOW_TO = /\b(how\s+(do|can|should|would)\s+i|how\s+to|what\s+(do|should)\s+i|where\s+(do|can)\s+i|steps?\s+to|help\s+me\s+(to\s+)?understand)\b/i;
// A question the user asks about their own next move ("Should I confirm it now?", "When do I pay?") is not a command.
const SELF_QUESTION = /^\s*(should|shall|can|could|may|must|do|does|did|is|are|was|has|have|when|why|what|which|who|where)\b(?!\s+you\b)/i;
// "Update me on …", "Send me my balance", "Show me …" ask for information, not for an action.
const TELL_ME = /^\s*(please\s+|kindly\s+)?(update|send|show|give|tell)\s+me\b(?!\s+(k\s*\d|\d|money|the\s+money|my\s+money|the\s+advance|my\s+advance|cash))/i;
const TAX_DECISION = /\b(how\s+much|what)\b.*\b(tax|vat)\b.*\b(owe|liab|payable\s+to\s+zra|must\s+i\s+pay)\b|\b(tax|vat)\s+liabilit/i;

/** A request for the assistant to act, rather than to explain. How-to questions are not refused. */
export function refusalFor(text) {
  if (TAX_DECISION.test(text)) return 'tax';
  if (HOW_TO.test(text)) return null;
  if (YOU_DO.test(text)) return 'action';
  if (SELF_QUESTION.test(text) || TELL_ME.test(text)) return null;
  if (COMMAND.test(text) || ASKING_ME.test(text)) return 'action';
  return null;
}

// ---------------------------------------------------------------- intents

// Ordered: the first intent with the highest score wins. Words are matched on word boundaries.
const INTENTS = [
  { id: 'next_steps', words: ['what do i need to do', 'what should i do', 'what do i do', 'next step', 'next steps', 'what now', 'to do list', 'need my attention', 'needs my attention', 'action needed'] },
  { id: 'greeting', words: ['hi', 'hello', 'hey', 'help', 'what can you do', 'who are you', 'muli shani', 'mwapoleni'] },
  { id: 'notifications', words: ['notification', 'notifications', 'new', 'updates', 'update', 'what happened', 'anything new', 'alerts'] },
  { id: 'vat', words: ['vat', 'tax', 'vat wallet', 'zra payment', 'the 18th'] },
  { id: 'financing', words: ['financing', 'finance', 'advance', 'loan', 'credit', 'lender', 'financing partner', 'interest', 'get paid early', 'cash now'] },
  { id: 'cash', words: ['cash', 'cash flow', 'cashflow', 'expect', 'expected', 'receive', 'owed', 'owe', 'money coming', 'health', 'summary', 'how am i doing', 'insights', 'business health', 'due', 'payments due', 'my money', 'get paid', 'when will i', 'paid', 'when will the buyer', 'buyer pay', 'balance', 'how much do i have'] },
  { id: 'invoice_status', words: ['invoice', 'invoices', 'status', 'where is', 'stuck', 'mark id', 'verified', 'rejected', 'frozen', 'disputed', 'settled', 'overdue'] },
  { id: 'payout_wallet', words: ['payout wallet', 'wallet number', 'change wallet', 'change my wallet', 'payout hold', 'held payout', 'hold', 'held', 'payout'] },
  { id: 'settlement', words: ['settlement', 'settle', 'split', 'escrow', 'repaid', 'repayment', 'day 60'] },
  { id: 'credit_note', words: ['credit note', 'credit notes'] },
  { id: 'simulation', words: ['simulation', 'demo', 'real money', 'is this real', 'fake'] },
];

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const scoreOf = (text, words) => words.reduce((s, w) => s + (new RegExp(`\\b${escape(w)}\\b`, 'i').test(text) ? (w.includes(' ') ? 2 : 1) : 0), 0);

/** Picks what the question is about. How-to guides and glossary terms are checked first. */
export function classify(text, role) {
  const guide = howToFor(text, role);
  if (guide) return { intent: 'how_to', guide };
  // "What is escrow?" is a definition; "what is in my VAT wallet?" is about the caller's records.
  const term = HOW_TO.test(text) || /\b(my|me|i|mine)\b/i.test(text) ? null : termFor(text);
  let best = { intent: 'unknown', score: 0 };
  for (const { id, words } of INTENTS) {
    const score = scoreOf(text, words);
    if (score > best.score) best = { intent: id, score };
  }
  if (findMarkId(text) && !['vat', 'financing', 'settlement', 'credit_note'].includes(best.intent)) return { intent: 'invoice_status' };
  const status = text.match(/\bwhat\s+(does|is)\s+(an?\s+)?["']?(\w+)["']?\s*(invoice\s+)?(status\s+)?mean/i)?.[3]?.toLowerCase();
  if (status && INVOICE_STATUS[status]) return { intent: 'status_meaning', status };
  if (term && (best.score <= 1 || /^\s*(what\s+(is|are|does)|define|meaning\s+of|explain)\b/i.test(text))) return { intent: 'glossary', term };
  return { intent: best.intent };
}

// ---------------------------------------------------------------- how-to guides (FR-J-003, FR-J-006)

const GUIDES = [
  {
    id: 'submit_invoice', roles: ['supplier'], words: /\b(submit|add|upload|register|scan|enter|capture)\b.*\binvoice|\binvoice\b.*\b(submit|add|upload|register|scan)/i,
    title: 'Adding an invoice',
    steps: [
      'Open "Add an invoice".',
      'Scan the QR code on your ZRA Smart Invoice, or type its Mark ID (like ZRA-MK-000123).',
      "Enter the buyer's TPIN and the total amount exactly as on the invoice.",
      'Smart-Factor checks it with ZRA (SIMULATION). If the details match, it is sent to your buyer to confirm delivery.',
    ],
    screen: 'submit_invoice',
  },
  {
    id: 'confirm_delivery', roles: ['buyer'], words: /\b(confirm|accept|approve|review)\b.*\b(delivery|invoice|goods)|\bdispute\b/i,
    title: 'Confirming delivery',
    steps: [
      'Open "Invoices to review" and pick the invoice.',
      'Check the goods or services were delivered as invoiced.',
      'Choose Confirm, Dispute (with a reason), or Ask a question.',
      'After confirming, commit to pay on a due date: that is what lets the supplier get financing.',
    ],
    screen: 'invoice_review',
  },
  {
    id: 'commit', roles: ['buyer'], words: /\b(commit|commitment|due date|promise to pay)\b/i,
    title: 'Committing to pay',
    steps: [
      'After you confirm delivery, choose a due date (up to 90 days) and commit.',
      'On the due date you pay into the Zamtel escrow account; Smart-Factor splits it automatically.',
      'You pay the invoice amount only. Any financing is between the supplier and the financing partner.',
    ],
    screen: 'invoice_review',
  },
  {
    id: 'request_financing', roles: ['supplier'], words: /\b(request|apply|get|ask)\b.*\b(financ|advance|loan|paid early)|\bhow\b.*\b(financ|advance)/i,
    title: 'Requesting financing',
    steps: [
      'An invoice can be financed once the buyer has confirmed delivery and committed to a due date.',
      'Open Financing, pick the invoice and look at the quote: advance, interest and the VAT set-aside.',
      'Give your consent and send it. The licensed financing partner decides; Smart-Factor cannot approve it.',
      'If approved, the advance goes to your operating wallet and the VAT share to your VAT wallet.',
    ],
    screen: 'financing',
  },
  {
    id: 'pay_vat', roles: ['supplier'], words: /\b(pay|remit|send)\b.*\bvat\b|\bvat\b.*\b(pay|payment|remit)/i,
    title: 'Paying VAT from your VAT wallet',
    steps: [
      'Open "Pay VAT". The VAT wallet holds the VAT share set aside from your financed invoices.',
      'Choose the amount and confirm with your PIN. The payment goes to ZRA (SIMULATION).',
      'VAT set aside in a month is due by the 18th of the next month. Your VAT return decides what you actually owe.',
    ],
    screen: 'vat_payment',
  },
  {
    id: 'change_wallet', roles: ['supplier'], words: /\b(change|update|new|switch)\b.*\b(wallet|payout|account|number)/i,
    title: 'Changing your payout wallet',
    steps: [
      'Open "Payout wallet" and enter the new Zamtel Money number, then confirm with your PIN.',
      'For your protection, payouts due within the next 14 days to a newly changed wallet are held until the Zamtel-Admin checks them.',
      'You will get a notification when a held payout is released.',
    ],
    screen: 'payout_wallet',
  },
  {
    id: 'buyer_pay', roles: ['buyer'], words: /\b(pay|make payment|settle)\b.*\b(invoice|supplier|bill)|\bhow\b.*\bpay\b/i,
    title: 'Paying an invoice',
    steps: [
      'Open "Payments due" and pick the invoice.',
      'Pay into the Zamtel escrow account from your Zamtel Money wallet (SIMULATION).',
      'Smart-Factor splits the payment automatically: the financing partner is repaid first, then the supplier.',
    ],
    screen: 'payments_due',
  },
];

function howToFor(text, role) {
  if (!HOW_TO.test(text) && !/^\s*(steps|guide)\b/i.test(text)) return null;
  return GUIDES.find((g) => g.roles.includes(role) && g.words.test(text)) ?? null;
}

// ---------------------------------------------------------------- glossary (FR-J-004)

export const GLOSSARY = {
  mark_id: { words: ['mark id', 'markid'], text: 'The Mark ID is the unique number ZRA gives every Smart Invoice (like ZRA-MK-000123). Smart-Factor uses it to check the invoice with ZRA and to stop the same invoice being financed twice.' },
  tpin: { words: ['tpin'], text: 'TPIN is your Taxpayer Identification Number from ZRA. Smart-Factor uses it to link your business and to check who the buyer on an invoice is.' },
  advance: { words: ['advance', 'advance rate'], text: 'An advance is the part of an invoice the financing partner pays you early, on Day 1. In the demo it is 80% of the net amount (before VAT); the rest reaches you when the buyer pays.' },
  interest: { words: ['interest', 'fee'], text: 'Interest is what the financing partner charges for the advance (2% in the demo). It is repaid from the buyer\'s payment, before your share is paid out.' },
  vat_wallet: { words: ['vat wallet', 'set aside', 'set-aside', 'ring-fenced'], text: 'The VAT wallet is a ring-fenced wallet that holds the VAT share of a financed invoice so it is ready for ZRA. It is a set-aside, not your final VAT liability: your VAT return decides what you owe.' },
  escrow: { words: ['escrow'], text: 'Escrow is the Zamtel account the buyer pays into on the due date. Smart-Factor then splits the money automatically: the financing partner first, then the supplier.' },
  settlement: { words: ['settlement', 'split'], text: 'Settlement is the automatic split of the buyer\'s payment: the financing partner is repaid (advance plus interest) and the rest goes to the supplier\'s wallet.' },
  credit_note: { words: ['credit note'], text: 'A credit note reduces an invoice after it was issued. If one appears on a financed invoice, Smart-Factor freezes the invoice, recalculates and lets the ZRA-Admin review it. Nothing is blocked silently.' },
  commitment: { words: ['commitment', 'commit'], text: 'A payment commitment is the buyer\'s promise, after confirming delivery, to pay the invoice on a chosen due date. Financing is only possible after it.' },
  simulation: { words: ['simulation'], text: 'SIMULATION means the ZRA, Zamtel Money and financing-partner connections are mock services for the demo. No real money, taxpayer data or credentials are used.' },
  financing_partner: { words: ['financing partner', 'lender'], text: 'The financing partner is a licensed bank or non-bank lender that decides on and funds advances. Smart-Factor and Zamtel do not lend.' },
};

function termFor(text) {
  let best = null;
  for (const [id, t] of Object.entries(GLOSSARY)) {
    const score = scoreOf(text, t.words);
    if (score && (!best || score > best.score)) best = { id, score };
  }
  return best?.id ?? null;
}

// ---------------------------------------------------------------- statuses in plain language (FR-J-005)

export const INVOICE_STATUS = {
  submitted: { text: 'has been received and is being checked with ZRA', next: 'Wait a moment and look again.' },
  verified: { text: 'matches ZRA\'s record and is waiting for the buyer to confirm delivery', next: { supplier: 'Nothing to do: the buyer has been notified.', buyer: 'Review it and confirm delivery, dispute it or ask a question.' } },
  verification_failed: { text: 'could not be verified with ZRA', next: { supplier: 'Check the Mark ID, buyer TPIN and amount against the Smart Invoice and add it again. If it still fails, contact ZRA.', buyer: null } },
  buyer_confirmed: { text: 'has been confirmed by the buyer, with a commitment to pay on the due date', next: { supplier: 'You can request financing on it now, or wait for the buyer to pay.', buyer: 'Pay into escrow on the due date.' } },
  disputed: { text: 'was disputed by the buyer', next: { supplier: 'Talk to the buyer. It cannot be financed while disputed.', buyer: 'The supplier has been told. Contact them to resolve it.' } },
  financed: { text: 'has been financed: the advance was paid to the supplier', next: { supplier: 'Nothing to do until the buyer pays on the due date.', buyer: 'Pay the full amount into escrow on the due date.' } },
  frozen: { text: 'is frozen because a credit note appeared after it was financed', next: 'The ZRA-Admin is reviewing it. You will be notified of the outcome; payments into escrow are kept safe meanwhile.' },
  overdue: { text: 'is past its due date and has not been fully paid', next: { supplier: 'The buyer has been reminded. Contact them if needed.', buyer: 'Please pay into escrow as soon as possible.' } },
  settled: { text: 'is fully paid and settled', next: 'Nothing left to do.' },
};

export const FINANCING_STATE = {
  requested: 'the request was received',
  pending_lender_decision: 'the financing partner is deciding (usually a few minutes)',
  referred: 'the financing partner is taking a closer look; this can take longer',
  approved: 'the financing partner approved it and the advance is being paid',
  advance_disbursed: 'the advance was paid to the supplier\'s wallets',
  awaiting_buyer_payment: 'it is waiting for the buyer to pay on the due date',
  payment_received: 'the buyer\'s payment arrived in escrow',
  settlement_processing: 'the buyer\'s payment is being split',
  settled: 'it is fully repaid and settled',
  declined: 'the financing partner declined it. Only the partner can explain why',
  failed: 'the request could not be completed (for example no answer in time). You can request it again',
  overdue: 'the buyer\'s payment is late',
  on_hold: 'it is on hold while a credit note is reviewed',
  under_review: 'it is under review by the ZRA-Admin',
};

export const nextStep = (status, role) => {
  const n = INVOICE_STATUS[status]?.next;
  return (n && typeof n === 'object' ? n[role] : n) ?? null;
};

export const STATUS_SCREEN = { verified: { buyer: 'invoice_review' }, buyer_confirmed: { supplier: 'financing', buyer: 'payments_due' }, overdue: { buyer: 'payments_due' } };
