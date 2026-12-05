// SQL for the background jobs (docs/backend-design.md §5): which financings,
// legs and invoices each job should look at. The jobs change state only
// through transition() and the financing service, never here.

export function createJobRepository({ db }) {
  const one = async (runner, text, params) => (await runner.query(text, params)).rows[0] ?? null;
  const all = async (runner, text, params) => (await runner.query(text, params)).rows;

  return {
    // ----------------------------------------------------- lender follow-up

    /** Requests waiting on the lender: no answer yet, or referred for review. */
    waitingOnLender: () =>
      all(db,
        `SELECT f.id, f.state, f.lender_advance_id, i.mark_id,
                extract(epoch FROM now() - coalesce(
                  (SELECT max(t.at) FROM status_transitions t
                    WHERE t.entity_type = 'financing' AND t.entity_id = f.id AND t.to_state = 'pending_lender_decision'),
                  f.created_at)) AS waiting_seconds
           FROM financing_requests f JOIN invoices i ON i.id = f.invoice_id
          WHERE f.state IN ('pending_lender_decision', 'referred')
          ORDER BY f.created_at`),

    lockFinancing: (client, id) =>
      one(client, 'SELECT f.id, f.state, i.mark_id FROM financing_requests f JOIN invoices i ON i.id = f.invoice_id WHERE f.id = $1 FOR UPDATE OF f', [id]),

    // ---------------------------------------------------------- payout retry

    /** Failed settlement legs, with where they go and their invoice. */
    failedLegs: () =>
      all(db,
        `SELECT l.id, l.leg, l.amount_ngwee::text AS amount_ngwee, l.idempotency_key, l.attempts,
                w.provider_wallet_ref AS destination_ref, w.status AS destination_status,
                c.financing_id, i.id AS invoice_id, i.mark_id
           FROM settlement_legs l
           JOIN collections c ON c.id = l.collection_id
           JOIN invoices i ON i.id = c.invoice_id
           JOIN wallets w ON w.id = l.destination_wallet_id
          WHERE l.state = 'failed'
          ORDER BY l.created_at`),

    lockLeg: (client, id) => one(client, 'SELECT id, state, attempts FROM settlement_legs WHERE id = $1 FOR UPDATE', [id]),

    /** Approved financings whose Day 1 payout hasn't fully arrived, with how often Zamtel reported a failure. */
    approvedNotDisbursed: () =>
      all(db,
        `SELECT f.id, f.invoice_id, i.mark_id,
                (SELECT count(*) FROM audit_events a
                  WHERE a.event_type = 'advance_payout_failed' AND a.payload ->> 'financing_id' = f.id::text)::int AS failures
           FROM financing_requests f JOIN invoices i ON i.id = f.invoice_id
          WHERE f.state = 'approved'
          ORDER BY f.created_at`),

    // --------------------------------------------------------------- overdue

    /** Financed invoices whose buyer hasn't paid by the due date, as of a day (default today). */
    pastDue: (asOf = null) =>
      all(db,
        `SELECT f.id, f.invoice_id, i.mark_id, i.status AS invoice_status, to_char(f.due_date, 'YYYY-MM-DD') AS due_date,
                coalesce(a.gross_ngwee, i.total_ngwee)::text AS total_ngwee, i.buyer_tpin,
                (SELECT coalesce(sum(amount_ngwee), 0) FROM collections c WHERE c.financing_id = f.id)::text AS collected_ngwee
           FROM financing_requests f JOIN invoices i ON i.id = f.invoice_id
           LEFT JOIN credit_note_adjustments a ON a.financing_id = f.id
          WHERE f.state = 'awaiting_buyer_payment' AND f.due_date < coalesce($1::date, current_date)
          ORDER BY f.due_date, f.id`, [asOf]),

    // ----------------------------------------------------------- audit chain

    firstBreak: async () => one(db, 'SELECT event_id::text AS event_id, problem FROM audit_first_break()'),

    openFlag: (client, ruleCode) =>
      one(client, "SELECT id FROM flags WHERE rule_code = $1 AND status = 'open' AND invoice_id IS NULL LIMIT 1 FOR UPDATE", [ruleCode]),
  };
}
