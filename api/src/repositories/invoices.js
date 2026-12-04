// SQL for invoices (002_invoices.sql) and their timeline (004_audit.sql).
// The only code that touches those tables. Writes take the pg client of the
// caller's transaction; reads use the pool.

// Dates as 'YYYY-MM-DD' text and money as ngwee text, so nothing is shifted by
// the server's time zone or squeezed into a float.
const INVOICE_COLUMNS = `
  i.id, i.mark_id, i.status, i.rejection_code, i.invoice_number,
  i.supplier_business_id, s.tpin AS supplier_tpin, s.name AS supplier_name,
  i.buyer_tpin, i.buyer_business_id, i.vsdc_record ->> 'buyer_name' AS buyer_name,
  i.submitted_buyer_tpin, i.submitted_total_ngwee::text AS submitted_total_ngwee,
  to_char(i.issue_date, 'YYYY-MM-DD') AS issue_date, to_char(i.due_date, 'YYYY-MM-DD') AS due_date,
  i.net_ngwee::text AS net_ngwee, i.vat_ngwee::text AS vat_ngwee, i.total_ngwee::text AS total_ngwee,
  i.created_at, i.updated_at,
  v.simulation AS simulated,
  d.decision, d.reason AS decision_reason, d.created_at AS decided_at,
  c.committed_ngwee::text AS committed_ngwee, to_char(c.due_date, 'YYYY-MM-DD') AS committed_due_date, c.created_at AS committed_at,
  to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '|' || i.id AS cursor_key`;

const FROM = `
  FROM invoices i
  JOIN businesses s ON s.id = i.supplier_business_id
  LEFT JOIN LATERAL (
    SELECT simulation FROM invoice_verifications WHERE invoice_id = i.id ORDER BY created_at DESC LIMIT 1
  ) v ON true
  LEFT JOIN LATERAL (
    SELECT decision, reason, created_at FROM buyer_decisions WHERE invoice_id = i.id ORDER BY seq DESC LIMIT 1
  ) d ON true
  LEFT JOIN buyer_commitments c ON c.invoice_id = i.id`;

const UNREGISTERED = `('submitted', 'verification_failed')`;

// Who may see which invoices (backend-design §2, "Data scope"). $1 is the caller's business.
const SCOPE = {
  supplier: 'i.supplier_business_id = $1',
  buyer: `i.buyer_tpin = (SELECT tpin FROM businesses WHERE id = $1) AND i.status NOT IN ${UNREGISTERED}`,
  admin: 'true OR $1::uuid IS NULL',   // every invoice; $1 is named only so PostgreSQL knows its type
};

export function createInvoiceRepository({ db }) {
  const one = async (runner, text, params) => (await runner.query(text, params)).rows[0] ?? null;

  return {
    business: (id) => one(db, 'SELECT id, tpin, name FROM businesses WHERE id = $1', [id]),

    businessIdByTpin: async (client, tpin) => (await one(client, 'SELECT id FROM businesses WHERE tpin = $1', [tpin]))?.id ?? null,

    /** The invoice registered (verified or later) under this Mark ID by anyone, if any. */
    registered: (markId) =>
      one(db, `SELECT id, supplier_business_id FROM invoices WHERE mark_id = $1 AND status NOT IN ${UNREGISTERED}`, [markId]),

    /** This supplier's row for the Mark ID, locked for the rest of the transaction. */
    lockOwn: (client, supplierBusinessId, markId) =>
      one(client, 'SELECT id, status FROM invoices WHERE supplier_business_id = $1 AND mark_id = $2 FOR UPDATE',
        [supplierBusinessId, markId]),

    insertSubmitted: async (client, { markId, supplierBusinessId, userId, buyerTpin, totalNgwee }) =>
      (await one(client,
        `INSERT INTO invoices (mark_id, supplier_business_id, submitted_by, submitted_buyer_tpin, submitted_total_ngwee)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [markId, supplierBusinessId, userId, buyerTpin, totalNgwee])).id,

    insertVerification: async (client, { invoiceId, record, userId }) =>
      (await one(client,
        `INSERT INTO invoice_verifications
           (invoice_id, mark_id, outcome, reason_code, reason_message, checks, invoice, simulation, actor_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [invoiceId, record.mark_id, record.outcome, record.reason_code, record.reason_message,
          JSON.stringify(record.checks), record.invoice ? JSON.stringify(record.invoice) : null, record.simulation, userId])).id,

    /**
     * One page of invoices the caller may see, newest first.
     * @param scope   'supplier' | 'buyer' | 'admin'
     * @param after   a cursor_key from the previous page, or null
     */
    async list({ scope, businessId, status = null, limit, after = null }) {
      const params = [businessId ?? null, status, limit + 1];
      let cursor = '';
      if (after) {
        const [at, id] = after;
        params.push(at, id);
        cursor = `AND (i.created_at, i.id) < (($4::timestamp AT TIME ZONE 'UTC'), $5::uuid)`;
      }
      const { rows } = await db.query(
        `SELECT ${INVOICE_COLUMNS} ${FROM}
          WHERE (${SCOPE[scope]}) AND ($2::invoice_status IS NULL OR i.status = $2) ${cursor}
          ORDER BY i.created_at DESC, i.id DESC LIMIT $3`,
        params,
      );
      return rows;
    },

    /** The invoice the caller may see under this Mark ID. Registered rows come first for buyers and admins. */
    find: ({ scope, businessId, markId }) =>
      one(db,
        `SELECT ${INVOICE_COLUMNS} ${FROM}
          WHERE (${SCOPE[scope]}) AND i.mark_id = $2
          ORDER BY (i.status IN ${UNREGISTERED}), i.created_at DESC LIMIT 1`,
        [businessId ?? null, markId]),

    timeline: async (invoiceId) =>
      (await db.query(
        `SELECT from_state, to_state, actor, reason, at FROM status_transitions
          WHERE entity_type = 'invoice' AND entity_id = $1 ORDER BY at, id`, [invoiceId])).rows,

    lastVerification: (invoiceId) =>
      one(db,
        `SELECT id, outcome, reason_code, reason_message, simulation, created_at FROM invoice_verifications
          WHERE invoice_id = $1 ORDER BY created_at DESC LIMIT 1`, [invoiceId]),

    latestFinancing: (invoiceId) =>
      one(db, 'SELECT id, state, created_at FROM financing_requests WHERE invoice_id = $1 ORDER BY created_at DESC LIMIT 1', [invoiceId]),

    // ------------------------------------------------- slice 3: the buyer acts

    /** The registered invoice under this Mark ID, locked, with what the buyer rules need. */
    lockRegistered: (client, markId) =>
      one(client,
        `SELECT id, mark_id, status, buyer_tpin, total_ngwee::text AS total_ngwee,
                to_char(issue_date, 'YYYY-MM-DD') AS issue_date, to_char(due_date, 'YYYY-MM-DD') AS due_date,
                to_char(current_date, 'YYYY-MM-DD') AS today
           FROM invoices WHERE mark_id = $1 AND status NOT IN ${UNREGISTERED} FOR UPDATE`, [markId]),

    verifiedRecordId: async (client, invoiceId) =>
      (await one(client, "SELECT id FROM invoice_verifications WHERE invoice_id = $1 AND outcome = 'verified'", [invoiceId]))?.id ?? null,

    latestDecisionRow: (client, invoiceId) =>
      one(client, 'SELECT id, decision FROM buyer_decisions WHERE invoice_id = $1 ORDER BY seq DESC LIMIT 1', [invoiceId]),

    hasCommitment: async (client, invoiceId) =>
      Boolean(await one(client, 'SELECT 1 FROM buyer_commitments WHERE invoice_id = $1', [invoiceId])),

    insertDecision: async (client, { invoiceId, verificationId, decision, reason, userId }) =>
      (await one(client,
        `INSERT INTO buyer_decisions (invoice_id, verification_id, decision, reason, delivery_confirmed, decided_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [invoiceId, verificationId, decision, reason, decision === 'confirmed', userId])).id,

    insertCommitment: async (client, { invoiceId, decisionId, verificationId, totalNgwee, dueDate, userId }) =>
      (await one(client,
        `INSERT INTO buyer_commitments (invoice_id, decision_id, verification_id, committed_ngwee, due_date, committed_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [invoiceId, decisionId, verificationId, totalNgwee, dueDate, userId])).id,

    /** What a buyer business has committed to pay and not yet settled, soonest first. */
    paymentsDue: async (buyerBusinessId) =>
      (await db.query(
        `SELECT i.mark_id, i.invoice_number, i.status, s.tpin AS supplier_tpin, s.name AS supplier_name,
                c.committed_ngwee::text AS committed_ngwee, to_char(c.due_date, 'YYYY-MM-DD') AS due_date,
                (c.due_date - current_date) AS days_left
           FROM buyer_commitments c
           JOIN invoices i ON i.id = c.invoice_id
           JOIN businesses s ON s.id = i.supplier_business_id
          WHERE i.buyer_tpin = (SELECT tpin FROM businesses WHERE id = $1) AND i.status <> 'settled'
          ORDER BY c.due_date, i.mark_id`, [buyerBusinessId])).rows,

    /** For Module 3: the facts canFinance() needs, without locking. */
    financeFacts: (markId) =>
      one(db,
        `SELECT i.status,
                (SELECT decision FROM buyer_decisions d WHERE d.invoice_id = i.id ORDER BY seq DESC LIMIT 1) AS decision,
                EXISTS (SELECT 1 FROM buyer_commitments c WHERE c.invoice_id = i.id) AS committed
           FROM invoices i WHERE i.mark_id = $1 AND i.status NOT IN ${UNREGISTERED}`, [markId]),
  };
}
