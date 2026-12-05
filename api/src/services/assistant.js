import { ApiError } from '../middleware/errors.js';
import { money } from '../lib/notify.js';
import { toNgwee } from '../../../rules-engine/src/index.js';
import {
  DISCLAIMER, FINANCING_STATE, GLOSSARY, INVOICE_STATUS, STATUS_SCREEN, SUPPORT,
  classify, findMarkId, go, nextStep, refusalFor,
} from '../lib/assistant-knowledge.js';

// The Virtual Assistant (docs/backend-design.md §3.6 POST /assistant/ask; FR-J-001 to FR-J-009).
// Rule-based: it answers from approved content (lib/assistant-knowledge.js) and from the
// caller's own records through the same services the app uses, so it sees only what the
// caller may see (FR-J-009). It only reads: it never approves, pays, changes records or
// decides tax (FR-J-008, BR-11), and says so when it can't answer (FR-J-007).
// Figures come from /insights and /invoices as they are; the assistant does no arithmetic.

const ROLES = new Set(['supplier', 'buyer']);

/** "1210000.00" -> "K1,210,000.00": formatting only, no arithmetic. */
const k = (amount) => money(toNgwee(String(amount ?? '0')));

export function createAssistantService({ insights, invoices, notifications }) {
  const reply = (intent, answer, extra = {}) => ({
    intent, answer, details: [], actions: [], sources: [],
    can_answer: true, refused: false, refer_to: null, estimate: false,
    ...extra, disclaimer: DISCLAIMER, simulated: true,
  });

  const handlers = {
    greeting(user) {
      const can = user.role === 'supplier'
        ? ['where an invoice is and what happens next', 'how much cash you can expect and when', 'financing: how it works and where a request stands',
          'VAT in your VAT wallet and when it is due', 'how to add an invoice, request financing, pay VAT or change your payout wallet']
        : ['which invoices are waiting for you to confirm', 'what you owe and when it is due', 'where an invoice stands', 'how to confirm delivery, commit and pay'];
      return reply('greeting', 'Hello! I am the Smart-Factor assistant. I can help you with:', {
        details: can, actions: [go('insights'), go(user.role === 'supplier' ? 'invoices' : 'invoice_review')],
      });
    },

    async invoice_status(user, text) {
      const markId = findMarkId(text);
      if (markId) {
        let inv;
        try {
          inv = await invoices.get(user, markId);
        } catch (err) {
          if (err instanceof ApiError && err.status === 404) {
            return reply('invoice_status', `I can't find invoice ${markId} among your invoices. Check the Mark ID on the Smart Invoice.`, {
              actions: [go('invoices')], sources: ['your invoices'],
            });
          }
          throw err;
        }
        return describeInvoice(user, inv);
      }
      const { items } = await invoices.list(user, { limit: 5 });
      if (!items.length) {
        return reply('invoice_status', user.role === 'supplier' ? 'You have no invoices on Smart-Factor yet.' : 'No invoices have been sent to you yet.', {
          actions: [go(user.role === 'supplier' ? 'submit_invoice' : 'home')], sources: ['your invoices'],
        });
      }
      return reply('invoice_status', `Your ${items.length === 1 ? 'latest invoice' : `latest ${items.length} invoices`}:`, {
        details: items.map((i) => `${i.mark_id}${i.invoice_number ? ` (${i.invoice_number})` : ''}: ${INVOICE_STATUS[i.status]?.text ?? i.status}.`),
        actions: [go(user.role === 'supplier' ? 'invoices' : 'invoice_review')],
        sources: ['your invoices'],
      });
    },

    async next_steps(user) {
      const { items } = await invoices.list(user, { limit: 20 });
      const todo = items
        .map((i) => ({ i, next: nextStep(i.status, user.role) }))
        .filter(({ next }) => next && !/^Nothing/.test(next));
      if (!todo.length) {
        return reply('next_steps', items.length ? 'Nothing needs you right now.' : (user.role === 'supplier'
          ? 'Start by adding a ZRA Smart Invoice.' : 'Nothing needs you right now: no invoices have been sent to you yet.'), {
          actions: [go(!items.length && user.role === 'supplier' ? 'submit_invoice' : 'home')], sources: ['your invoices'],
        });
      }
      return reply('next_steps', `${todo.length === 1 ? 'One invoice needs' : `${todo.length} invoices need`} you:`, {
        details: todo.slice(0, 5).map(({ i, next }) => `${i.mark_id}${i.invoice_number ? ` (${i.invoice_number})` : ''}: ${next}`),
        actions: [go(user.role === 'supplier' ? 'invoices' : 'invoice_review')], sources: ['your invoices'],
      });
    },

    async cash(user) {
      const ins = await insights.get(user);
      if (user.role === 'supplier') {
        return reply('cash', `Buyers owe you ${k(ins.receivables.owed_by_buyers)} on ${ins.receivables.invoices} invoice(s). `
          + `Your operating wallet has ${k(ins.cash.operating_wallet)}, and about ${k(ins.cash.expected_next_30_days)} is expected in the next 30 days (estimate).`, {
          details: hintLines(ins), estimate: true, actions: [go('insights'), go('wallets')], sources: [`your records as of ${ins.as_of}`, ins.cash.explanation],
        });
      }
      return reply('cash', `You have committed to pay ${k(ins.payables.committed)} on ${ins.payables.invoices} invoice(s). `
        + `${k(ins.due.overdue)} is overdue and ${k(ins.due.next_30_days)} is due in the next 30 days.`, {
        details: hintLines(ins), actions: [go('payments_due'), go('insights')], sources: [`your records as of ${ins.as_of}`],
      });
    },

    async vat(user, text) {
      if (user.role !== 'supplier') {
        return reply('vat', GLOSSARY.vat_wallet.text + ' As a buyer you pay the full invoice amount, VAT included, into escrow.', {
          actions: [go('payments_due')], sources: ['Smart-Factor help'], refer_to: SUPPORT.zra,
        });
      }
      const ins = await insights.get(user);
      const v = ins.vat;
      const due = v.due_by ? ` It should be paid by ${v.due_by}.` : '';
      return reply('vat', `Your VAT wallet has ${k(v.vat_wallet)} (${k(v.on_its_way)} is already on its way to ZRA). `
        + `VAT set aside and not yet paid: ${k(v.to_pay)}.${due}`, {
        details: [v.explanation, ...hintLines(ins, (h) => h.code.startsWith('VAT'))],
        actions: [go('vat_payment')], sources: [`your VAT wallet as of ${ins.as_of}`], refer_to: /\btax\b/i.test(text) ? SUPPORT.zra : null,
      });
    },

    async financing(user, text) {
      if (user.role !== 'supplier') {
        return reply('financing', 'Financing is between the supplier and the licensed financing partner. As a buyer, you confirm delivery, commit to a due date and pay the full amount into escrow; nothing changes for you if the invoice is financed.', {
          actions: [go('payments_due')], sources: ['Smart-Factor help'],
        });
      }
      const markId = findMarkId(text);
      if (markId) return handlers.invoice_status(user, text);
      const ins = await insights.get(user);
      const f = ins.financing;
      const answer = f.eligible_invoices.length
        ? `${f.eligible_invoices.length} invoice(s) can be financed now, for an indicative advance of about ${k(f.indicative_advance)} (estimate, not an offer).`
        : 'None of your invoices can be financed right now. An invoice can be financed once the buyer has confirmed delivery and committed to a due date.';
      return reply('financing', answer, {
        details: [...f.eligible_invoices.map((o) => `${o.mark_id}${o.number ? ` (${o.number})` : ''}: about ${k(o.indicative_advance)}, buyer pays by ${o.due_date}`), f.explanation,
          'To see where a financing request stands, ask with the invoice\'s Mark ID, e.g. "status of ZRA-MK-000123".'],
        estimate: f.eligible_invoices.length > 0, actions: [go('financing')], sources: [`your records as of ${ins.as_of}`], refer_to: SUPPORT.lender,
      });
    },

    async notifications(user) {
      const { items, unread_count: unread } = await notifications.list(user, { unread: true, limit: 3 });
      if (!items.length) return reply('notifications', 'You are up to date: no unread notifications.', { actions: [go('notifications')], sources: ['your notifications'] });
      return reply('notifications', `You have ${unread} unread notification(s). The latest:`, {
        details: items.map((n) => `${n.title}${n.body ? `: ${n.body}` : ''}`), actions: [go('notifications')], sources: ['your notifications'],
      });
    },

    payout_wallet(user) {
      return guideReply(user, 'payout_wallet', 'If you change your payout wallet, payouts due within 14 days to the new wallet are held until the Zamtel-Admin checks them. This protects you if someone else changed it. You are notified when a held payout is released.', 'payout_wallet');
    },
    settlement: (user) => guideReply(user, 'settlement', GLOSSARY.settlement.text, user.role === 'supplier' ? 'wallets' : 'payments_due'),
    credit_note: (user) => guideReply(user, 'credit_note', GLOSSARY.credit_note.text, 'invoices'),
    simulation: (user) => guideReply(user, 'simulation', GLOSSARY.simulation.text, 'home'),
  };

  function guideReply(user, intent, text, screen) {
    return reply(intent, text, { actions: [go(screen)], sources: ['Smart-Factor help'] });
  }

  function describeInvoice(user, inv) {
    const s = INVOICE_STATUS[inv.status];
    const details = [];
    if (inv.financing) details.push(`Financing: ${FINANCING_STATE[inv.financing.state] ?? inv.financing.state}.`);
    if (inv.verification?.outcome === 'verification_failed' && inv.verification.reason_message) details.push(`ZRA check: ${inv.verification.reason_message}`);
    const next = nextStep(inv.status, user.role);
    if (next) details.push(`Next: ${next}`);
    const screen = STATUS_SCREEN[inv.status]?.[user.role];
    return reply('invoice_status', `Invoice ${inv.mark_id}${inv.invoice_number ? ` (${inv.invoice_number})` : ''} ${s?.text ?? `is ${inv.status}`}.`, {
      details,
      actions: [go('invoice', { mark_id: inv.mark_id }), ...(screen ? [go(screen)] : [])],
      sources: [`invoice ${inv.mark_id}`],
      refer_to: inv.financing?.state === 'declined' ? SUPPORT.lender : inv.status === 'verification_failed' ? SUPPORT.zra : null,
    });
  }

  return {
    /** POST /assistant/ask { question } */
    async ask(user, { question }) {
      if (!ROLES.has(user.role)) throw new ApiError(403, 'FORBIDDEN', 'The assistant is for suppliers and buyers');
      if (!user.businessId) throw new ApiError(403, 'NO_BUSINESS', 'Finish sign-up and link your business first');
      const text = question.trim();

      // FR-J-008: explain, never act.
      const refusal = refusalFor(text);
      if (refusal === 'tax') {
        return reply('refused_tax', 'I can\'t tell you how much tax you owe: only your VAT return and ZRA decide that. '
          + 'I can show what is set aside in your VAT wallet and when it is due.', {
          refused: true, actions: user.role === 'supplier' ? [go('vat_payment')] : [], refer_to: SUPPORT.zra, sources: ['Smart-Factor rules'],
        });
      }
      if (refusal === 'action') {
        return reply('refused_action', 'I can\'t do that for you. I only explain: approving financing, payments and changes to invoices or '
          + 'account details are done by you on the right screen (with your PIN), or decided by the financing partner or ZRA.', {
          refused: true, actions: [go('home')], refer_to: SUPPORT.smart_factor, sources: ['Smart-Factor rules'],
        });
      }

      const { intent, guide, term, status } = classify(text, user.role);
      if (intent === 'how_to') {
        return reply('how_to', guide.title, { details: guide.steps, actions: [go(guide.screen)], sources: ['Smart-Factor help'] });
      }
      if (intent === 'status_meaning') {
        const next = nextStep(status, user.role);
        return reply('status_meaning', `"${status}" means the invoice ${INVOICE_STATUS[status].text}.`, {
          details: next ? [`Next: ${next}`] : [], actions: [go('invoices')], sources: ['Smart-Factor help'],
        });
      }
      if (intent === 'glossary') return reply('glossary', GLOSSARY[term].text, { sources: ['Smart-Factor help'] });
      if (handlers[intent]) return handlers[intent](user, text);

      // FR-J-007: say so, and point to someone who can help.
      return reply('unknown', 'Sorry, I can\'t answer that reliably. Try asking about an invoice (with its Mark ID), your cash, VAT or financing, '
        + 'or "how do I ...". For anything else, contact Smart-Factor support.', {
        can_answer: false, refer_to: SUPPORT.smart_factor, actions: [go('home')],
      });
    },
  };
}

function hintLines(ins, keep = () => true) {
  return (ins.hints ?? []).filter(keep).map((h) => `${h.message}${h.estimate ? ' (estimate)' : ''}`);
}
