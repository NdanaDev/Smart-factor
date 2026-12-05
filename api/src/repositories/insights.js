// SQL for business insights (FR-K-001: authorised invoice, payment, financing
// and VAT records). Only the caller's own business. Read-only; money leaves as
// ngwee text, dates as 'YYYY-MM-DD'.

const OPEN_INVOICE = `i.status NOT IN ('submitted', 'verification_failed', 'settled')`;

export function createInsightRepository({ db }) {
  const one = async (text, params) => (await db.query(text, params)).rows[0];
  const all = async (text, params) => (await db.query(text, params)).rows;

  const INVOICE_COLUMNS = `
    i.mark_id, coalesce(i.invoice_number, i.mark_id) AS number, i.status,
    i.net_ngwee::text AS net_ngwee, i.vat_ngwee::text AS vat_ngwee, i.total_ngwee::text AS total_ngwee,
    to_char(c.due_date, 'YYYY-MM-DD') AS committed_due_date,
    (SELECT d.decision::text FROM buyer_decisions d WHERE d.invoice_id = i.id ORDER BY d.seq DESC LIMIT 1) AS decision,
    f.state AS financing_state, f.repayment_ngwee::text AS repayment_ngwee,
    (SELECT coalesce(sum(k.amount_ngwee), 0) FROM collections k WHERE k.invoice_id = i.id)::text AS collected_ngwee`;
  const LATEST_FINANCING = `LEFT JOIN LATERAL (
      SELECT * FROM financing_requests WHERE invoice_id = i.id AND state NOT IN ('declined', 'failed')
       ORDER BY created_at DESC LIMIT 1) f ON true`;

  return {
    business: (id) => one('SELECT id, name, tpin, tpin_status, compliance_status FROM businesses WHERE id = $1', [id]),

    /** The supplier's open invoices, with buyer, commitment, latest decision and live financing. */
    supplierInvoices: (businessId) =>
      all(
        `SELECT ${INVOICE_COLUMNS}, i.buyer_tpin, coalesce(b.name, i.buyer_tpin) AS counterparty
           FROM invoices i
           LEFT JOIN businesses b ON b.tpin = i.buyer_tpin
           LEFT JOIN buyer_commitments c ON c.invoice_id = i.id
           ${LATEST_FINANCING}
          WHERE i.supplier_business_id = $1 AND ${OPEN_INVOICE}
          ORDER BY c.due_date NULLS LAST, i.mark_id`, [businessId]),

    /** The buyer's open invoices, with supplier and commitment. */
    buyerInvoices: (tpin) =>
      all(
        `SELECT ${INVOICE_COLUMNS}, s.name AS counterparty
           FROM invoices i
           JOIN businesses s ON s.id = i.supplier_business_id
           LEFT JOIN buyer_commitments c ON c.invoice_id = i.id
           ${LATEST_FINANCING}
          WHERE i.buyer_tpin = $1 AND ${OPEN_INVOICE}
          ORDER BY c.due_date NULLS LAST, i.mark_id`, [tpin]),

    /** Wallet balances, with VAT payments still on their way. */
    wallets: (businessId) =>
      one(
        `SELECT coalesce(max(b.balance_ngwee) FILTER (WHERE b.kind = 'supplier_operating'), 0)::text AS operating_ngwee,
                coalesce(max(b.balance_ngwee) FILTER (WHERE b.kind = 'supplier_vat'), 0)::text AS vat_ngwee,
                (SELECT coalesce(sum(p.amount_ngwee), 0) FROM vat_payments p
                  WHERE p.business_id = $1 AND p.status = 'pending')::text AS vat_pending_ngwee,
                (SELECT to_char(min(t.created_at), 'YYYY-MM-DD') FROM wallet_transactions t JOIN wallets w ON w.id = t.wallet_id
                  WHERE w.business_id = $1 AND w.kind = 'supplier_vat' AND t.direction = 'credit') AS first_vat_on
           FROM wallet_balances b WHERE b.business_id = $1`, [businessId]),

    /** VAT set aside into the business's VAT wallet, oldest first (for when it is due). */
    vatAllocations: (businessId) =>
      all(
        `SELECT t.amount_ngwee::text AS amount_ngwee, to_char(t.created_at, 'YYYY-MM-DD') AS on_date, i.mark_id
           FROM wallet_transactions t
           JOIN wallets w ON w.id = t.wallet_id
           LEFT JOIN financing_requests f ON f.id = t.financing_id
           LEFT JOIN invoices i ON i.id = f.invoice_id
          WHERE w.business_id = $1 AND w.kind = 'supplier_vat' AND t.direction = 'credit'
          ORDER BY t.created_at, t.id`, [businessId]),

    today: async () => (await one("SELECT to_char(current_date, 'YYYY-MM-DD') AS d")).d,
  };
}
