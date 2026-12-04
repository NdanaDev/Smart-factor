import { toKwacha, toNgwee } from '../../../rules-engine/src/index.js';

// In-app notifications (database/migrations/008_notifications.sql). Most come
// from audit events: lib/audit.js calls fromEvent() in the same transaction as
// the event, so a notification never announces something that was rolled back.
// Each rule below says who hears about an event and what they read.
// The lender is never named (TD-04).

/** 11600000 ngwee -> "K116,000.00" */
export function money(ngwee) {
  const [whole, cents] = toKwacha(BigInt(ngwee)).split('.');
  return `K${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents}`;
}

const reasonOf = (event) => event.payload?.reason ?? '';
const adjusted = (event) => event.payload?.outcome === 'adjust';
/** "100000.00" -> "K100,000.00" */
const kwacha = (amount) => money(toNgwee(String(amount ?? '0')));

// who: 'supplier' | 'buyer' | 'role' | 'vat_payer' | 'wallet_owner' | 'account_owner';
// text(ctx, event) -> { title, body }; when(event), if given, must be true for the rule to apply.
const RULES = {
  invoice_verified: [
    { who: 'buyer', kind: 'invoice_to_review', text: (c) => ({ title: `${c.supplier_name} sent invoice ${c.number}`, body: `${money(c.total_ngwee)}. Review it and confirm delivery.` }) },
  ],
  buyer_confirmed: [
    { who: 'supplier', kind: 'buyer_confirmed', text: (c) => ({ title: `${c.buyer_name} confirmed delivery of ${c.number}`, body: 'Waiting for their commitment to pay.' }) },
  ],
  buyer_disputed: [
    { who: 'supplier', kind: 'buyer_disputed', text: (c, e) => ({ title: `${c.buyer_name} disputed ${c.number}`, body: reasonOf(e) }) },
  ],
  buyer_clarification_requested: [
    { who: 'supplier', kind: 'buyer_question', text: (c, e) => ({ title: `${c.buyer_name} has a question about ${c.number}`, body: e.payload?.reason ?? '' }) },
  ],
  buyer_committed: [
    { who: 'supplier', kind: 'buyer_committed', text: (c, e) => ({ title: `${c.buyer_name} committed to pay ${c.number}`, body: `${money(c.total_ngwee)}. ${reasonOf(e)}. You can now request financing.` }) },
  ],
  financing_approved: [
    { who: 'supplier', kind: 'financing_approved', text: (c) => ({ title: `Financing approved for ${c.number}`, body: `${money(c.advance_ngwee)} is on its way to your wallets.` }) },
  ],
  financing_declined: [
    { who: 'supplier', kind: 'financing_declined', text: (c, e) => ({ title: `Financing declined for ${c.number}`, body: reasonOf(e) }) },
  ],
  financing_referred: [
    { who: 'supplier', kind: 'financing_under_review', text: (c) => ({ title: `Financing for ${c.number} is under review`, body: 'We will let you know as soon as it is decided.' }) },
  ],
  financing_failed: [
    { who: 'supplier', kind: 'financing_failed', text: (c, e) => ({ title: `Financing for ${c.number} could not be completed`, body: `${reasonOf(e)}. You can request it again.` }) },
  ],
  advance_paid: [
    { who: 'supplier', kind: 'advance_paid', text: (c) => ({ title: `${money(c.advance_ngwee)} paid for ${c.number}`, body: `${money(c.operating_ngwee)} to your operating wallet, ${money(c.vat_setaside_ngwee)} to your VAT wallet.` }) },
  ],
  payment_received: [
    { who: 'supplier', kind: 'buyer_paid', text: (c) => ({ title: `${c.buyer_name} paid ${c.number}`, body: 'Settlement has started.' }) },
  ],
  settled: [
    { who: 'supplier', kind: 'settled', text: (c) => ({ title: `${c.number} is settled`, body: 'Your balance has been paid to your operating wallet.' }) },
    { who: 'buyer', kind: 'settled', text: (c) => ({ title: `${c.number} is settled`, body: `Your payment to ${c.supplier_name} is complete.` }) },
  ],
  invoice_frozen: [
    { who: 'supplier', kind: 'invoice_on_hold', text: (c) => ({ title: `${c.number} is on hold`, body: 'A credit note was issued after financing. ZRA will review it.' }) },
  ],
  // The review also writes invoice_unfrozen in the same transaction; this one event carries the outcome.
  credit_note_review_decided: [
    { who: 'supplier', kind: 'invoice_released', text: (c, e) => ({
      title: `${c.number} is no longer on hold`,
      body: adjusted(e)
        ? `ZRA reviewed the credit note. The buyer now pays ${kwacha(e.payload.payable)} instead of ${kwacha(e.payload.invoice_total)}.`
        : 'ZRA reviewed the credit note. Financing continues as invoiced.',
    }) },
    { who: 'buyer', kind: 'invoice_adjusted', when: adjusted, text: (c, e) => ({
      title: `${c.number} was reduced by a credit note`,
      body: `You now pay ${c.supplier_name} ${kwacha(e.payload.payable)} instead of ${kwacha(e.payload.invoice_total)}.`,
    }) },
  ],
  payout_hold_released: [
    { who: 'wallet_owner', kind: 'payout_hold_released', text: (_c, e) => ({ title: 'Your new payout wallet is confirmed', body: `Payouts to ${e.payload?.wallet} go ahead now, including any that were waiting.` }) },
  ],
  account_suspended: [
    { who: 'account_owner', kind: 'account_suspended', text: (_c, e) => ({ title: 'Your account was suspended', body: reasonOf(e) }) },
  ],
  account_reactivated: [
    { who: 'account_owner', kind: 'account_reactivated', text: () => ({ title: 'Your account is active again', body: 'You can sign in and use Smart-Factor as before.' }) },
  ],
  financing_overdue: [
    { who: 'buyer', kind: 'payment_overdue', text: (c) => ({ title: `Payment for ${c.number} is overdue`, body: `${money(c.total_ngwee)} was due ${c.due_date}. Please pay as soon as you can.` }) },
    { who: 'supplier', kind: 'payment_overdue', text: (c) => ({ title: `${c.buyer_name} has not paid ${c.number} yet`, body: `It was due ${c.due_date}. Zamtel is following up.` }) },
  ],
  vat_paid: [
    { who: 'vat_payer', kind: 'vat_paid', text: (_c, e) => ({ title: `VAT payment of K${e.payload?.amount} completed`, body: `Reference ${e.payload?.provider_ref ?? ''}`.trim() }) },
  ],
  flag_raised: [
    { who: 'role', kind: 'flag_raised', text: (_c, e) => ({ title: `New review flag: ${e.payload?.rule_code}`, body: e.mark_id ? `Invoice ${e.mark_id}` : 'Open the flags list to review it.' }) },
  ],
};

export function createNotifier() {
  async function context(client, event) {
    if (!event.mark_id) return null;
    const { rows: [c] } = await client.query(
      `SELECT coalesce(i.invoice_number, i.mark_id) AS number, i.total_ngwee::text AS total_ngwee,
              s.id AS supplier_id, s.name AS supplier_name, b.id AS buyer_id, coalesce(b.name, i.buyer_tpin) AS buyer_name,
              f.advance_ngwee::text AS advance_ngwee, f.operating_ngwee::text AS operating_ngwee,
              f.vat_setaside_ngwee::text AS vat_setaside_ngwee, to_char(f.due_date, 'YYYY-MM-DD') AS due_date
         FROM invoices i
         JOIN businesses s ON s.id = i.supplier_business_id
         LEFT JOIN businesses b ON b.tpin = i.buyer_tpin
         LEFT JOIN LATERAL (SELECT * FROM financing_requests WHERE invoice_id = i.id ORDER BY created_at DESC LIMIT 1) f ON true
        WHERE i.mark_id = $1 AND i.status NOT IN ('submitted', 'verification_failed')`, [event.mark_id]);
    return c ?? null;
  }

  async function recipient(client, who, ctx, event) {
    if (who === 'supplier') return ctx && { business: ctx.supplier_id };
    if (who === 'buyer') return ctx?.buyer_id ? { business: ctx.buyer_id } : null;
    if (who === 'role') return ['zamtel_admin', 'zra_admin'].includes(event.payload?.assigned_role) ? { role: event.payload.assigned_role } : null;
    if (who === 'vat_payer') {
      const { rows: [p] } = await client.query('SELECT business_id FROM vat_payments WHERE id = $1', [event.payload?.payment_id]);
      return p ? { business: p.business_id } : null;
    }
    if (who === 'wallet_owner') {
      const { rows: [w] } = await client.query('SELECT business_id FROM wallets WHERE id = $1', [event.payload?.wallet_id]);
      return w?.business_id ? { business: w.business_id } : null;
    }
    if (who === 'account_owner') {
      const { rows: [u] } = await client.query('SELECT business_id FROM users WHERE id = $1', [event.payload?.user_id]);
      return u?.business_id ? { business: u.business_id } : null;
    }
    return null;
  }

  const api = {
    /** Adds one notification. `to` is { business } or { role }. Returns its id, or null if it already exists. */
    async send(client, { to, kind, title, body = '', markId = null, data = {}, eventId = null }) {
      const { rows: [row] } = await client.query(
        `INSERT INTO notifications (recipient_business, recipient_role, kind, title, body, mark_id, data, event_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING RETURNING id`,
        [to.business ?? null, to.role ?? null, kind, title, body, markId, data, eventId]);
      return row?.id ?? null;
    },

    /** Called by lib/audit.js after each event, in the same transaction. */
    async fromEvent(client, event) {
      const rules = RULES[event.event_type];
      if (!rules) return;
      const ctx = await context(client, event);
      for (const rule of rules) {
        if (rule.when && !rule.when(event)) continue;
        const to = await recipient(client, rule.who, ctx, event);
        if (!to) continue;
        const { title, body } = rule.text(ctx ?? {}, event);
        await api.send(client, { to, kind: rule.kind, title, body, markId: event.mark_id ?? null, eventId: event.event_id });
      }
    },
  };
  return api;
}
