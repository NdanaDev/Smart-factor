// SQL for the ZRA-Admin's credit-note review (docs/flows.md "Credit note after
// financing"): frozen invoices, the credit notes recorded against them, and the
// decision (009_credit_note_adjustments.sql).

export function createCreditNoteReviewRepository({ db }) {
  const one = async (runner, text, params) => (await runner.query(text, params)).rows[0] ?? null;
  const all = async (runner, text, params) => (await runner.query(text, params)).rows;

  return {
    /** Frozen invoices with their live financing, oldest first. */
    frozen: () =>
      all(db,
        `SELECT i.id AS invoice_id, i.mark_id, coalesce(i.invoice_number, i.mark_id) AS number, i.total_ngwee::text AS total_ngwee,
                s.tpin AS supplier_tpin, s.name AS supplier_name, i.buyer_tpin, coalesce(b.name, i.buyer_tpin) AS buyer_name,
                f.id AS financing_id, f.state AS financing_state, f.held_from,
                (SELECT coalesce(sum(c.amount_ngwee), 0) FROM collections c WHERE c.financing_id = f.id)::text AS collected_ngwee,
                (SELECT max(t.at) FROM status_transitions t
                  WHERE t.entity_type = 'invoice' AND t.entity_id = i.id AND t.to_state = 'frozen') AS frozen_at
           FROM invoices i
           JOIN businesses s ON s.id = i.supplier_business_id
           LEFT JOIN businesses b ON b.tpin = i.buyer_tpin
           LEFT JOIN LATERAL (SELECT * FROM financing_requests WHERE invoice_id = i.id AND state NOT IN ('declined', 'failed')
                               ORDER BY created_at DESC LIMIT 1) f ON true
          WHERE i.status = 'frozen'
          ORDER BY frozen_at, i.mark_id`),

    lockInvoice: (client, markId) =>
      one(client,
        `SELECT i.id, i.mark_id, i.status,
                (SELECT f.id FROM financing_requests f WHERE f.invoice_id = i.id AND f.state NOT IN ('declined', 'failed')
                  ORDER BY f.created_at DESC LIMIT 1) AS financing_id
           FROM invoices i
          WHERE i.mark_id = $1 AND i.status NOT IN ('submitted', 'verification_failed')
          FOR UPDATE OF i`, [markId]),

    /** The credit notes the daily check recorded for this Mark ID, oldest first. */
    creditNotes: async (runner, markId) =>
      (await all(runner,
        `SELECT payload FROM audit_events WHERE event_type = 'credit_note_detected' AND mark_id = $1 ORDER BY event_id`,
        [markId])).map((r) => ({
        credit_note_id: r.payload.credit_note_id, net_amount: r.payload.net_amount, vat_amount: r.payload.vat_amount,
        reason_code: r.payload.reason_code ?? null, issue_date: r.payload.issue_date ?? null,
      })),

    insertAdjustment: (client, { financingId, net, vat, gross, creditNotes, reason, userId }) =>
      client.query(
        `INSERT INTO credit_note_adjustments (financing_id, net_ngwee, vat_ngwee, gross_ngwee, credit_notes, reason, decided_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [financingId, net, vat, gross, JSON.stringify(creditNotes), reason, userId]),

    openFlags: (client, invoiceId) =>
      all(client,
        `SELECT id, mark_id FROM flags WHERE rule_code = 'CREDIT_NOTE_AFTER_ADVANCE' AND invoice_id = $1 AND status = 'open' FOR UPDATE`,
        [invoiceId]),

    resolveFlag: (client, id, { outcome, notes, resolvedBy }) =>
      client.query(
        `UPDATE flags SET status = 'resolved', outcome = $2, notes = $3, resolved_by = $4, resolved_at = now() WHERE id = $1`,
        [id, outcome, notes, resolvedBy]),
  };
}
