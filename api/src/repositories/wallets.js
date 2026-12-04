// SQL for the supplier's wallets beyond Day 1 and settlement: changing the
// payout wallet (and its hold, FR-I-008), VAT payments (007_vat_payments.sql)
// and the supplier dashboard. Writes take the pg client of the caller's
// transaction; reads use the pool. Money leaves as ngwee text.

// Financings that still have money to move: unsettled and not declined or failed.
const OPEN_FINANCING = `f.state NOT IN ('declined', 'failed', 'settled')`;

export function createWalletRepository({ db }) {
  const one = async (runner, text, params) => (await runner.query(text, params)).rows[0] ?? null;
  const all = async (runner, text, params) => (await runner.query(text, params)).rows;

  return {
    /** The business's open wallet of a kind with its balance, locked (FOR UPDATE) when `lock`. */
    wallet: (runner, businessId, kind, lock = false) =>
      one(runner,
        `SELECT w.id, w.provider_wallet_ref, w.status, w.changed_at,
                (SELECT coalesce(sum(CASE t.direction WHEN 'credit' THEN t.amount_ngwee ELSE -t.amount_ngwee END), 0)
                   FROM wallet_transactions t WHERE t.wallet_id = w.id)::text AS balance_ngwee
           FROM wallets w
          WHERE w.business_id = $1 AND w.kind = $2 AND w.status <> 'closed'
          ${lock ? 'FOR UPDATE OF w' : ''}`, [businessId, kind]),

    walletByRef: (runner, ref) => one(runner, 'SELECT id, business_id, kind, status FROM wallets WHERE provider_wallet_ref = $1', [ref]),

    createWallet: (client, { businessId, kind, ref, status }) =>
      one(client,
        `INSERT INTO wallets (business_id, kind, provider_wallet_ref, status) VALUES ($1, $2, $3, $4)
         RETURNING id, provider_wallet_ref, status`, [businessId, kind, ref, status]),

    changePayoutWallet: (client, walletId, { ref, status }) =>
      one(client,
        `UPDATE wallets SET provider_wallet_ref = $2, status = $3, changed_at = now() WHERE id = $1
         RETURNING id, provider_wallet_ref, status, changed_at`, [walletId, ref, status]),

    /**
     * The business's open financings, nearest due date first. `near` is true when one is close
     * enough to settlement that a wallet change must be held: due within `days`, or with money
     * being paid out right now.
     */
    openFinancings: (client, businessId, days) =>
      all(client,
        `SELECT f.id, f.invoice_id, f.state, i.mark_id, to_char(f.due_date, 'YYYY-MM-DD') AS due_date,
                (f.due_date <= current_date + $2::int OR f.state IN ('approved', 'payment_received', 'settlement_processing')) AS near
           FROM financing_requests f JOIN invoices i ON i.id = f.invoice_id
          WHERE f.supplier_business_id = $1 AND ${OPEN_FINANCING}
          ORDER BY f.due_date, f.id`, [businessId, days]),

    // ---------------------------------------------------------- VAT payments

    /** Ngwee promised to VAT payments Zamtel hasn't finished yet. */
    pendingVatNgwee: async (client, walletId) =>
      BigInt((await one(client,
        "SELECT coalesce(sum(amount_ngwee), 0)::text AS n FROM vat_payments WHERE wallet_id = $1 AND status = 'pending'",
        [walletId])).n),

    vatPaymentByKey: (runner, businessId, key) =>
      one(runner, `SELECT *, amount_ngwee::text AS amount_ngwee FROM vat_payments WHERE business_id = $1 AND idempotency_key = $2`, [businessId, key]),

    vatPayment: (runner, id, lock = false) =>
      one(runner,
        `SELECT p.*, p.amount_ngwee::text AS amount_ngwee, w.provider_wallet_ref AS wallet_ref
           FROM vat_payments p JOIN wallets w ON w.id = p.wallet_id
          WHERE p.id = $1 ${lock ? 'FOR UPDATE OF p' : ''}`, [id]),

    insertVatPayment: (client, { businessId, walletId, userId, amountNgwee, key }) =>
      one(client,
        `INSERT INTO vat_payments (business_id, wallet_id, requested_by, amount_ngwee, idempotency_key)
         VALUES ($1, $2, $3, $4, $5) RETURNING *, amount_ngwee::text AS amount_ngwee`,
        [businessId, walletId, userId, amountNgwee, key]),

    retryVatPayment: (client, id) =>
      client.query("UPDATE vat_payments SET status = 'pending', reason = NULL, attempts = attempts + 1 WHERE id = $1", [id]),

    failVatPayment: (client, id, reason) =>
      client.query("UPDATE vat_payments SET status = 'failed', reason = $2 WHERE id = $1", [id, reason]),

    completeVatPayment: (client, id, providerRef) =>
      client.query("UPDATE vat_payments SET status = 'completed', provider_ref = $2, completed_at = now(), reason = NULL WHERE id = $1", [id, providerRef]),

    vatDebit: async (client, { walletId, amountNgwee, providerRef }) =>
      (await client.query(
        `INSERT INTO wallet_transactions (wallet_id, financing_id, direction, amount_ngwee, purpose, provider_ref)
         VALUES ($1, NULL, 'debit', $2, 'vat_payment', $3) ON CONFLICT (provider_ref, direction) DO NOTHING`,
        [walletId, amountNgwee, providerRef])).rowCount === 1,

    recentVatPayments: (businessId, limit = 10) =>
      all(db,
        `SELECT id, amount_ngwee::text AS amount_ngwee, status, provider_ref, reason, created_at, completed_at
           FROM vat_payments WHERE business_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`, [businessId, limit]),

    // ------------------------------------------------------------- dashboard

    /** Invoice counts per status for the supplier's own registered invoices. */
    invoiceCounts: async (businessId) =>
      Object.fromEntries((await all(db,
        `SELECT status, count(*)::int AS n FROM invoices
          WHERE supplier_business_id = $1 AND status NOT IN ('submitted', 'verification_failed')
          GROUP BY status`, [businessId])).map((r) => [r.status, r.n])),

    /** The buyer payment due soonest: committed, not yet settled, with what is still owed. */
    nextPayment: (businessId) =>
      one(db,
        `SELECT i.mark_id, to_char(c.due_date, 'YYYY-MM-DD') AS due_date, i.status,
                (i.total_ngwee - coalesce((SELECT sum(amount_ngwee) FROM collections k WHERE k.invoice_id = i.id), 0))::text AS owed_ngwee,
                b.name AS buyer_name
           FROM invoices i
           JOIN buyer_commitments c ON c.invoice_id = i.id
           LEFT JOIN businesses b ON b.tpin = i.buyer_tpin
          WHERE i.supplier_business_id = $1 AND i.status IN ('buyer_confirmed', 'financed', 'frozen', 'overdue')
          ORDER BY c.due_date, i.mark_id LIMIT 1`, [businessId]),
  };
}
