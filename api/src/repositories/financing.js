// SQL for financing, wallets, collections and settlement legs
// (003_financing.sql). The only code that touches those tables. Writes take
// the pg client of the caller's transaction; reads use the pool.
// Money leaves as ngwee text and dates as 'YYYY-MM-DD', never floats.

const FINANCING_COLUMNS = `
  f.id, f.invoice_id, f.supplier_business_id, f.requested_by, f.state, f.held_from,
  f.advance_rate_bp, f.interest_rate_bp, f.max_term_days,
  f.advance_ngwee::text AS advance_ngwee, f.interest_ngwee::text AS interest_ngwee,
  f.vat_setaside_ngwee::text AS vat_setaside_ngwee, f.operating_ngwee::text AS operating_ngwee,
  f.repayment_ngwee::text AS repayment_ngwee,
  to_char(f.requested_on, 'YYYY-MM-DD') AS requested_on, to_char(f.due_date, 'YYYY-MM-DD') AS due_date,
  f.lender_request_id, f.lender_advance_id, f.lender_decision, f.lender_reason, f.decided_at,
  f.created_at, f.updated_at,
  i.mark_id, i.status AS invoice_status, i.buyer_tpin,
  i.net_ngwee::text AS net_ngwee, i.vat_ngwee::text AS vat_ngwee, i.total_ngwee::text AS total_ngwee,
  s.tpin AS supplier_tpin, s.name AS supplier_name,
  -- What the buyer must pay: the invoice, or the ZRA-Admin's adjustment after a credit note (009).
  coalesce(a.net_ngwee, i.net_ngwee)::text AS payable_net_ngwee, coalesce(a.vat_ngwee, i.vat_ngwee)::text AS payable_vat_ngwee,
  coalesce(a.gross_ngwee, i.total_ngwee)::text AS payable_ngwee, (a.financing_id IS NOT NULL) AS adjusted,
  (SELECT coalesce(sum(amount_ngwee), 0) FROM collections c WHERE c.financing_id = f.id)::text AS collected_ngwee`;

const FROM = `
  FROM financing_requests f
  JOIN invoices i ON i.id = f.invoice_id
  JOIN businesses s ON s.id = f.supplier_business_id
  LEFT JOIN credit_note_adjustments a ON a.financing_id = f.id`;

const LIVE = `f.state NOT IN ('declined', 'failed')`;

export function createFinancingRepository({ db }) {
  const one = async (runner, text, params) => (await runner.query(text, params)).rows[0] ?? null;
  const all = async (runner, text, params) => (await runner.query(text, params)).rows;

  return {
    /** The supplier's registered invoice with everything the quote needs, locked when a client is given. */
    invoiceForQuote: (runner, supplierBusinessId, markId, lock = false) =>
      one(runner,
        `SELECT i.id, i.mark_id, i.status, i.buyer_tpin, i.supplier_business_id,
                i.net_ngwee::text AS net_ngwee, i.vat_ngwee::text AS vat_ngwee, i.total_ngwee::text AS total_ngwee,
                s.compliance_status, s.tpin AS supplier_tpin,
                to_char(c.due_date, 'YYYY-MM-DD') AS committed_due_date,
                to_char(current_date, 'YYYY-MM-DD') AS today
           FROM invoices i
           JOIN businesses s ON s.id = i.supplier_business_id
           LEFT JOIN buyer_commitments c ON c.invoice_id = i.id
          WHERE i.supplier_business_id = $1 AND i.mark_id = $2
            AND i.status NOT IN ('submitted', 'verification_failed')
          ${lock ? 'FOR UPDATE OF i' : ''}`,
        [supplierBusinessId, markId]),

    liveFinancingId: async (runner, invoiceId) =>
      (await one(runner, `SELECT f.id FROM financing_requests f WHERE f.invoice_id = $1 AND ${LIVE}`, [invoiceId]))?.id ?? null,

    insertConsent: async (client, { businessId, userId, invoiceId, wording }) =>
      (await one(client,
        `INSERT INTO consents (business_id, user_id, invoice_id, purpose, wording)
         VALUES ($1, $2, $3, 'share_invoice_with_lender', $4) RETURNING id`,
        [businessId, userId, invoiceId, wording])).id,

    insertFinancing: async (client, f) =>
      (await one(client,
        `INSERT INTO financing_requests
           (invoice_id, supplier_business_id, requested_by, consent_id, advance_rate_bp, interest_rate_bp, max_term_days,
            advance_ngwee, interest_ngwee, vat_setaside_ngwee, operating_ngwee, repayment_ngwee, due_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
        [f.invoiceId, f.supplierBusinessId, f.userId, f.consentId, f.advanceRateBp, f.interestRateBp, f.maxTermDays,
          f.advanceNgwee, f.interestNgwee, f.vatNgwee, f.operatingNgwee, f.repaymentNgwee, f.dueDate])).id,

    /** One financing with its invoice; locked (FOR UPDATE) when `lock` is true. */
    financing: (runner, id, lock = false) =>
      one(runner, `SELECT ${FINANCING_COLUMNS} ${FROM} WHERE f.id = $1 ${lock ? 'FOR UPDATE OF f' : ''}`, [id]),

    /** The live financing of a registered invoice, by Mark ID (for buyer payments and callbacks). */
    liveFinancingByMarkId: (runner, markId, lock = false) =>
      one(runner,
        `SELECT ${FINANCING_COLUMNS} ${FROM}
          WHERE i.mark_id = $1 AND i.status NOT IN ('submitted', 'verification_failed') AND ${LIVE}
          ${lock ? 'FOR UPDATE OF f' : ''}`,
        [markId]),

    list: (scope, businessId, limit) =>
      all(db,
        `SELECT ${FINANCING_COLUMNS} ${FROM}
          WHERE ${scope === 'admin' ? 'true OR $1::uuid IS NULL' : 'f.supplier_business_id = $1'}
          ORDER BY f.created_at DESC LIMIT $2`,
        [businessId, limit]),

    /** Rule codes of the open review flags on this invoice. A resolved flag no longer counts. */
    openFlags: async (markId) =>
      (await all(db,
        `SELECT DISTINCT rule_code FROM flags WHERE mark_id = $1 AND status = 'open' ORDER BY rule_code`,
        [markId])).map((r) => r.rule_code),

    userPhone: async (userId) => (await one(db, 'SELECT phone FROM users WHERE id = $1', [userId]))?.phone ?? null,

    businessTpin: async (businessId) => (await one(db, 'SELECT tpin FROM businesses WHERE id = $1', [businessId]))?.tpin ?? null,

    // ------------------------------------------------------------- wallets

    /** The supplier's open wallet of a kind, created on first use. */
    async ensureSupplierWallet(client, businessId, kind, providerRef) {
      const existing = await one(client,
        `SELECT id, provider_wallet_ref, status FROM wallets
          WHERE business_id = $1 AND kind = $2 AND status <> 'closed'`, [businessId, kind]);
      if (existing) return existing;
      return one(client,
        `INSERT INTO wallets (business_id, kind, provider_wallet_ref) VALUES ($1, $2, $3)
         RETURNING id, provider_wallet_ref, status`, [businessId, kind, providerRef]);
    },

    supplierWallet: (runner, businessId, kind) =>
      one(runner,
        `SELECT id, provider_wallet_ref, status FROM wallets
          WHERE business_id = $1 AND kind = $2 AND status <> 'closed'`, [businessId, kind]),

    platformWallet: (runner, kind) =>
      one(runner,
        `SELECT id, provider_wallet_ref FROM wallets WHERE business_id IS NULL AND kind = $1 AND status <> 'closed'`, [kind]),

    /** One ledger line. Returns false if this provider reference was already recorded on that side. */
    insertLedger: async (client, { walletId, financingId, direction, amountNgwee, purpose, providerRef }) =>
      (await client.query(
        `INSERT INTO wallet_transactions (wallet_id, financing_id, direction, amount_ngwee, purpose, provider_ref)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (provider_ref, direction) DO NOTHING`,
        [walletId, financingId, direction, amountNgwee, purpose, providerRef])).rowCount === 1,

    /** Which Day 1 parts (advance_operating, advance_vat) have reached the supplier. */
    disbursedPurposes: async (client, financingId) =>
      (await all(client,
        `SELECT DISTINCT purpose FROM wallet_transactions
          WHERE financing_id = $1 AND direction = 'credit' AND purpose IN ('advance_operating', 'advance_vat')`,
        [financingId])).map((r) => r.purpose),

    walletsOf: (businessId) =>
      all(db,
        `SELECT b.wallet_id, b.kind, b.provider_wallet_ref, b.balance_ngwee::text AS balance_ngwee, w.status
           FROM wallet_balances b JOIN wallets w ON w.id = b.wallet_id
          WHERE b.business_id = $1 AND w.status <> 'closed'`, [businessId]),

    /** The newest `limit` transactions of each wallet, in one query (#25), as a Map of wallet id -> rows. */
    transactionsOfMany: async (walletIds, limit = 20) => {
      const byWallet = new Map(walletIds.map((id) => [id, []]));
      if (walletIds.length === 0) return byWallet;
      const rows = await all(db,
        `SELECT wallet_id, direction, amount_ngwee, purpose, provider_ref, created_at, mark_id
           FROM (SELECT t.wallet_id, t.direction, t.amount_ngwee::text AS amount_ngwee, t.purpose, t.provider_ref,
                        t.created_at, i.mark_id, t.id,
                        row_number() OVER (PARTITION BY t.wallet_id ORDER BY t.id DESC) AS n
                   FROM wallet_transactions t
                   LEFT JOIN financing_requests f ON f.id = t.financing_id
                   LEFT JOIN invoices i ON i.id = f.invoice_id
                  WHERE t.wallet_id = ANY($1::uuid[])) recent
          WHERE n <= $2 ORDER BY id DESC`, [walletIds, limit]);
      for (const { wallet_id: id, ...t } of rows) byWallet.get(id).push(t);
      return byWallet;
    },

    // ------------------------------------------------- collections and legs

    collectionRecorded: async (client, providerRef) =>
      (await client.query('SELECT 1 FROM collections WHERE provider_ref = $1', [providerRef])).rowCount === 1,

    /** Records a buyer payment. Returns its id, or null if this provider_ref was already recorded. */
    insertCollection: async (client, { invoiceId, financingId, payerTpin, amountNgwee, providerRef, receivedAt }) =>
      (await one(client,
        `INSERT INTO collections (invoice_id, financing_id, payer_tpin, amount_ngwee, provider_ref, received_at)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (provider_ref) DO NOTHING RETURNING id`,
        [invoiceId, financingId, payerTpin, amountNgwee, providerRef, receivedAt]))?.id ?? null,

    /** Ngwee already instructed per leg kind for this financing (every state counts: a failed leg is still owed). */
    legTotals: async (client, financingId) => {
      const rows = await all(client,
        `SELECT l.leg, sum(l.amount_ngwee)::text AS total
           FROM settlement_legs l JOIN collections c ON c.id = l.collection_id
          WHERE c.financing_id = $1 GROUP BY l.leg`, [financingId]);
      return Object.fromEntries(rows.map((r) => [r.leg, BigInt(r.total)]));
    },

    insertLeg: async (client, { collectionId, leg, amountNgwee, walletId, key }) =>
      one(client,
        `INSERT INTO settlement_legs (collection_id, leg, amount_ngwee, destination_wallet_id, idempotency_key)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [collectionId, leg, amountNgwee, walletId, key]),

    /** A leg by its idempotency key, with where it goes and its financing; locked when `lock`. */
    legByKey: (runner, key, lock = false) =>
      one(runner,
        `SELECT l.id, l.leg, l.state, l.amount_ngwee::text AS amount_ngwee, l.idempotency_key, l.attempts,
                l.destination_wallet_id, w.provider_wallet_ref AS destination_ref, c.financing_id
           FROM settlement_legs l
           JOIN collections c ON c.id = l.collection_id
           JOIN wallets w ON w.id = l.destination_wallet_id
          WHERE l.idempotency_key = $1 ${lock ? 'FOR UPDATE OF l' : ''}`, [key]),

    legsOf: (runner, financingId) =>
      all(runner,
        `SELECT l.id, l.leg, l.state, l.amount_ngwee::text AS amount_ngwee, l.idempotency_key, l.attempts,
                l.provider_ref, w.provider_wallet_ref AS destination_ref, c.provider_ref AS collection_ref
           FROM settlement_legs l
           JOIN collections c ON c.id = l.collection_id
           JOIN wallets w ON w.id = l.destination_wallet_id
          WHERE c.financing_id = $1 ORDER BY l.created_at, l.leg`, [financingId]),

    /** legsOf for several financings in one query (#25): a Map of financing id -> legs, same order. */
    legsOfMany: async (runner, financingIds) => {
      const byFinancing = new Map(financingIds.map((id) => [id, []]));
      if (financingIds.length === 0) return byFinancing;
      const rows = await all(runner,
        `SELECT c.financing_id, l.id, l.leg, l.state, l.amount_ngwee::text AS amount_ngwee, l.idempotency_key, l.attempts,
                l.provider_ref, w.provider_wallet_ref AS destination_ref, c.provider_ref AS collection_ref
           FROM settlement_legs l
           JOIN collections c ON c.id = l.collection_id
           JOIN wallets w ON w.id = l.destination_wallet_id
          WHERE c.financing_id = ANY($1::uuid[]) ORDER BY l.created_at, l.leg`, [financingIds]);
      for (const { financing_id: id, ...leg } of rows) byFinancing.get(id).push(leg);
      return byFinancing;
    },

    /** The most recent buyer payment for a financing (new legs after a hold go on it). */
    latestCollection: (runner, financingId) =>
      one(runner, 'SELECT id, provider_ref FROM collections WHERE financing_id = $1 ORDER BY received_at DESC, created_at DESC LIMIT 1', [financingId]),

    /** Every buyer payment for a financing, oldest first, and whether payout legs were already instructed on it. */
    collectionsInOrder: (runner, financingId) =>
      all(runner,
        `SELECT c.id, c.provider_ref, c.amount_ngwee::text AS amount_ngwee,
                EXISTS (SELECT 1 FROM settlement_legs l WHERE l.collection_id = c.id) AS has_legs
           FROM collections c WHERE c.financing_id = $1 ORDER BY c.received_at, c.created_at, c.id`, [financingId]),

    collectionsOf: (runner, financingId) =>
      all(runner,
        `SELECT provider_ref, amount_ngwee::text AS amount_ngwee, received_at
           FROM collections WHERE financing_id = $1 ORDER BY received_at`, [financingId]),

    // ------------------------------------------------- payment requests (010)

    paymentRequestByKey: (client, key) =>
      one(client,
        `SELECT id, financing_id, status, amount_ngwee::text AS amount_ngwee, provider_ref
           FROM payment_requests WHERE idempotency_key = $1`, [key]),

    /** The pending request for a financing, with how long ago it was made. */
    pendingPaymentRequest: (client, financingId) =>
      one(client,
        `SELECT id, provider_ref, created_at, extract(epoch FROM now() - created_at) AS age_seconds
           FROM payment_requests WHERE financing_id = $1 AND status = 'pending'`, [financingId]),

    insertPaymentRequest: (client, { financingId, userId, key, amountNgwee }) =>
      one(client,
        `INSERT INTO payment_requests (financing_id, requested_by, idempotency_key, amount_ngwee)
         VALUES ($1, $2, $3, $4) RETURNING id, financing_id, status, amount_ngwee::text AS amount_ngwee, provider_ref`,
        [financingId, userId, key, amountNgwee]),

    /** Moves a request on; a request that already ended stays as it is. */
    endPaymentRequest: (runner, id, status) =>
      runner.query("UPDATE payment_requests SET status = $2 WHERE id = $1 AND status = 'pending'", [id, status]),

    setPaymentRequestRef: (runner, id, providerRef) =>
      runner.query('UPDATE payment_requests SET provider_ref = $2 WHERE id = $1 AND provider_ref IS NULL', [id, providerRef]),

    /** A collection was recorded: the request with its reference, else the pending one, is received. */
    paymentReceived: async (client, financingId, providerRef) => {
      const byRef = await client.query(
        "UPDATE payment_requests SET status = 'received' WHERE provider_ref = $1 AND status IN ('pending', 'expired')", [providerRef]);
      if (byRef.rowCount) return;
      await client.query(
        "UPDATE payment_requests SET status = 'received', provider_ref = $2 WHERE financing_id = $1 AND status = 'pending'",
        [financingId, providerRef]);
    },

    /** Money Zamtel received that can't be applied. Returns its id, or null for a repeated callback. */
    insertUnmatched: async (client, { providerRef, markId, financingId, payerTpin, amountNgwee, reason, event, receivedAt }) =>
      (await one(client,
        `INSERT INTO unmatched_collections (provider_ref, mark_id, financing_id, payer_tpin, amount_ngwee, reason, event, received_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (provider_ref) DO NOTHING RETURNING id`,
        [providerRef, markId, financingId, payerTpin, amountNgwee, reason, event, receivedAt]))?.id ?? null,
  };
}
