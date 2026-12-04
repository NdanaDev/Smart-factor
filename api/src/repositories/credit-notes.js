// SQL for the credit-note check job (docs/backend-design.md §5). Reads
// invoices and financing (002, 003); which credit notes were already handled
// is read from the audit log (004), so the job keeps no state of its own.

const LIVE_FINANCING = `('declined', 'failed', 'settled')`;

export function createCreditNoteRepository({ db }) {
  const one = async (runner, text, params) => (await runner.query(text, params)).rows[0] ?? null;

  return {
    /** Invoices with money out: financed, overdue, or already frozen (a new note still needs review). */
    candidates: async () =>
      (await db.query(
        `SELECT i.id, i.mark_id, i.status,
                i.net_ngwee::text AS net_ngwee, i.vat_ngwee::text AS vat_ngwee, i.total_ngwee::text AS total_ngwee,
                f.id AS financing_id, f.state AS financing_state, f.advance_rate_bp,
                f.advance_ngwee::text AS advance_ngwee, f.repayment_ngwee::text AS repayment_ngwee,
                f.vat_setaside_ngwee::text AS vat_setaside_ngwee
           FROM invoices i
           LEFT JOIN LATERAL (
             SELECT * FROM financing_requests WHERE invoice_id = i.id AND state NOT IN ${LIVE_FINANCING}
              ORDER BY created_at DESC LIMIT 1
           ) f ON true
          WHERE i.status IN ('financed', 'overdue', 'frozen')
          ORDER BY i.mark_id`)).rows,

    /** Credit note IDs already recorded for this Mark ID. */
    seen: async (runner, markId) =>
      new Set((await runner.query(
        `SELECT payload ->> 'credit_note_id' AS id FROM audit_events
          WHERE event_type = 'credit_note_detected' AND mark_id = $1`, [markId])).rows.map((r) => r.id)),

    lockInvoice: (client, id) => one(client, 'SELECT status FROM invoices WHERE id = $1 FOR UPDATE', [id]),

    lockFinancing: (client, id) => one(client, 'SELECT state FROM financing_requests WHERE id = $1 FOR UPDATE', [id]),
  };
}
