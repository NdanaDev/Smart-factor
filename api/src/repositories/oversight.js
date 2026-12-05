// SQL for the ZRA-Admin's oversight dashboard (docs/backend-design.md §3.5):
// totals across invoices, financing, VAT, compliance and flags, and VAT per
// supplier. Read-only. Money leaves as ngwee text.

export function createOversightRepository({ db }) {
  const one = async (text, params) => (await db.query(text, params)).rows[0];
  const all = async (text, params) => (await db.query(text, params)).rows;
  const counts = async (text) => Object.fromEntries((await all(text)).map((r) => [r.k, r.n]));

  return {
    async overview() {
      const invoices = await counts(
        `SELECT status::text AS k, count(*)::int AS n FROM invoices
          WHERE status NOT IN ('submitted', 'verification_failed') GROUP BY status`);
      const invoiceValue = await one(
        `SELECT coalesce(sum(total_ngwee), 0)::text AS registered_ngwee,
                coalesce(sum(total_ngwee) FILTER (WHERE status IN ('financed', 'frozen', 'overdue')), 0)::text AS financed_ngwee
           FROM invoices WHERE status NOT IN ('submitted', 'verification_failed')`);
      const financing = await counts('SELECT state::text AS k, count(*)::int AS n FROM financing_requests GROUP BY state');
      const vat = await one(
        `SELECT (SELECT coalesce(sum(t.amount_ngwee), 0) FROM wallet_transactions t JOIN wallets w ON w.id = t.wallet_id
                  WHERE w.kind = 'supplier_vat' AND t.direction = 'credit')::text AS allocated_ngwee,
                (SELECT coalesce(sum(amount_ngwee), 0) FROM vat_payments WHERE status = 'completed')::text AS paid_ngwee,
                (SELECT coalesce(sum(amount_ngwee), 0) FROM vat_payments WHERE status = 'pending')::text AS pending_ngwee`);
      const businesses = await one(
        `SELECT count(*) FILTER (WHERE tpin_status = 'pending_review')::int AS tpin_pending_review,
                count(*) FILTER (WHERE tpin_status = 'rejected')::int AS tpin_rejected,
                count(*) FILTER (WHERE compliance_status = 'non_compliant')::int AS non_compliant
           FROM businesses`);
      const flagsOpen = await all(
        `SELECT rule_code, assigned_role::text AS assigned_role, count(*)::int AS n FROM flags
          WHERE status = 'open' GROUP BY rule_code, assigned_role ORDER BY rule_code, assigned_role`);
      const flagTotals = await one(
        `SELECT count(*) FILTER (WHERE status = 'open')::int AS open,
                count(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS raised_30_days,
                count(*) FILTER (WHERE status = 'resolved' AND resolved_at >= now() - interval '30 days')::int AS resolved_30_days
           FROM flags`);
      const audit = await one('SELECT count(*)::int AS events, max(created_at) AS last_event_at FROM audit_events');
      return { invoices, invoiceValue, financing, vat, businesses, flagsOpen, flagTotals, audit };
    },

    /** Every business with a VAT wallet, with its balance and VAT payments. */
    vatSuppliers: () =>
      all(
        `SELECT b.id, b.tpin, b.name, b.tpin_status, b.compliance_status, w.id AS wallet_id,
                (SELECT coalesce(sum(CASE t.direction WHEN 'credit' THEN t.amount_ngwee ELSE -t.amount_ngwee END), 0)
                   FROM wallet_transactions t WHERE t.wallet_id = w.id)::text AS balance_ngwee,
                (SELECT coalesce(sum(amount_ngwee), 0) FROM vat_payments p WHERE p.wallet_id = w.id AND p.status = 'completed')::text AS paid_ngwee,
                (SELECT coalesce(sum(amount_ngwee), 0) FROM vat_payments p WHERE p.wallet_id = w.id AND p.status = 'pending')::text AS pending_ngwee,
                (SELECT max(completed_at) FROM vat_payments p WHERE p.wallet_id = w.id AND p.status = 'completed') AS last_paid_at
           FROM wallets w JOIN businesses b ON b.id = w.business_id
          WHERE w.kind = 'supplier_vat' AND w.status <> 'closed'
          ORDER BY b.name`),

    /** VAT set aside into each VAT wallet, oldest first, with the invoice it came from. */
    vatAllocations: () =>
      all(
        `SELECT t.wallet_id, t.amount_ngwee::text AS amount_ngwee, to_char(t.created_at, 'YYYY-MM-DD') AS on_date, i.mark_id
           FROM wallet_transactions t
           JOIN wallets w ON w.id = t.wallet_id
           LEFT JOIN financing_requests f ON f.id = t.financing_id
           LEFT JOIN invoices i ON i.id = f.invoice_id
          WHERE w.kind = 'supplier_vat' AND t.direction = 'credit'
          ORDER BY t.created_at, t.id`),
  };
}
