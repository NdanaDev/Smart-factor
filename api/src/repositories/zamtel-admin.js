// SQL for the Zamtel-Admin dashboard (docs/backend-design.md §3.4): the
// lending queue, escrow and settlement, and user accounts. Mostly reads; the
// writes are an account's status and a new buyer account. Money leaves as
// ngwee text.

const CURSOR_KEY = (alias) =>
  `to_char(${alias}.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '|' || ${alias}.id AS cursor_key`;
const AFTER = (alias, at, id) => `(${alias}.created_at, ${alias}.id) < ((${at}::timestamp AT TIME ZONE 'UTC'), ${id}::uuid)`;

// Money reached the supplier on Day 1, and the buyer's payment hasn't settled it yet.
const DISBURSED = `EXISTS (SELECT 1 FROM wallet_transactions t
   WHERE t.financing_id = f.id AND t.direction = 'credit' AND t.purpose IN ('advance_operating', 'advance_vat'))`;

export function createZamtelAdminRepository({ db }) {
  const one = async (runner, text, params) => (await runner.query(text, params)).rows[0] ?? null;
  const all = async (runner, text, params) => (await runner.query(text, params)).rows;

  return {
    // ------------------------------------------------------------- dashboard

    async dashboard() {
      const totals = await one(db,
        `SELECT coalesce(sum(f.advance_ngwee), 0)::text AS advances_ngwee,
                coalesce(sum(f.interest_ngwee), 0)::text AS interest_ngwee,
                count(*)::int AS financings
           FROM financing_requests f
          WHERE f.state <> 'settled' AND ${DISBURSED}`);
      const states = Object.fromEntries((await all(db,
        'SELECT state, count(*)::int AS n FROM financing_requests GROUP BY state')).map((r) => [r.state, r.n]));
      const escrow = await one(db,
        "SELECT balance_ngwee::text AS balance_ngwee FROM wallet_balances WHERE kind = 'zamtel_collection' AND business_id IS NULL");
      const counts = await one(db,
        `SELECT (SELECT count(*) FROM settlement_legs WHERE state = 'failed')::int AS failed_legs,
                (SELECT count(*) FROM wallets WHERE status = 'held')::int AS held_wallets,
                (SELECT count(*) FROM flags WHERE assigned_role = 'zamtel_admin' AND status = 'open')::int AS open_flags`);
      const recent = await all(db,
        `SELECT f.id, i.mark_id, s.name AS supplier_name, f.state, f.advance_ngwee::text AS advance_ngwee, f.created_at
           FROM financing_requests f JOIN invoices i ON i.id = f.invoice_id JOIN businesses s ON s.id = f.supplier_business_id
          ORDER BY f.created_at DESC, f.id DESC LIMIT 5`);
      return { totals, states, escrow, counts, recent };
    },

    // ---------------------------------------------------------- lending queue

    lendingQueue: ({ states = null, limit, after = null }) => {
      const params = [states, limit + 1];
      if (after) params.push(after[0], after[1]);
      return all(db,
        `SELECT f.id, f.state, f.held_from, f.created_at, f.decided_at, f.lender_decision, f.lender_reason,
                f.advance_ngwee::text AS advance_ngwee, f.interest_ngwee::text AS interest_ngwee,
                f.repayment_ngwee::text AS repayment_ngwee, to_char(f.due_date, 'YYYY-MM-DD') AS due_date,
                i.mark_id, i.total_ngwee::text AS total_ngwee, i.buyer_tpin,
                s.tpin AS supplier_tpin, s.name AS supplier_name, b.name AS buyer_name,
                (SELECT coalesce(array_agg(DISTINCT fl.rule_code ORDER BY fl.rule_code), '{}')
                   FROM flags fl WHERE fl.mark_id = i.mark_id AND fl.status = 'open') AS open_flags,
                ${CURSOR_KEY('f')}
           FROM financing_requests f
           JOIN invoices i ON i.id = f.invoice_id
           JOIN businesses s ON s.id = f.supplier_business_id
           LEFT JOIN businesses b ON b.tpin = i.buyer_tpin
          WHERE ($1::financing_state[] IS NULL OR f.state = ANY ($1))
            ${after ? `AND ${AFTER('f', '$3', '$4')}` : ''}
          ORDER BY f.created_at DESC, f.id DESC LIMIT $2`, params);
    },

    // ------------------------------------------------------ escrow and legs

    collections: ({ limit, after = null }) => {
      const params = [limit + 1];
      if (after) params.push(after[0], after[1]);
      return all(db,
        `SELECT c.id, c.financing_id, c.payer_tpin, c.amount_ngwee::text AS amount_ngwee, c.provider_ref, c.received_at,
                i.mark_id, f.state AS financing_state,
                (SELECT coalesce(json_agg(json_build_object(
                          'id', l.id, 'leg', l.leg, 'amount_ngwee', l.amount_ngwee::text, 'state', l.state, 'attempts', l.attempts)
                        ORDER BY l.leg), '[]'::json)
                   FROM settlement_legs l WHERE l.collection_id = c.id) AS legs,
                ${CURSOR_KEY('c')}
           FROM collections c
           JOIN invoices i ON i.id = c.invoice_id
           JOIN financing_requests f ON f.id = c.financing_id
          ${after ? `WHERE ${AFTER('c', '$2', '$3')}` : ''}
          ORDER BY c.created_at DESC, c.id DESC LIMIT $1`, params);
    },

    collectionsOf: (financingId) =>
      all(db,
        `SELECT c.id, c.payer_tpin, c.amount_ngwee::text AS amount_ngwee, c.provider_ref, c.received_at,
                (SELECT coalesce(json_agg(json_build_object(
                          'id', l.id, 'leg', l.leg, 'amount_ngwee', l.amount_ngwee::text, 'state', l.state, 'attempts', l.attempts)
                        ORDER BY l.leg), '[]'::json)
                   FROM settlement_legs l WHERE l.collection_id = c.id) AS legs
           FROM collections c WHERE c.financing_id = $1 ORDER BY c.received_at, c.id`, [financingId]),

    /** A leg with where it goes, locked when `lock`. */
    leg: (runner, id, lock = false) =>
      one(runner,
        `SELECT l.id, l.leg, l.state, l.amount_ngwee::text AS amount_ngwee, l.idempotency_key, l.attempts,
                w.provider_wallet_ref AS destination_ref, w.status AS destination_status,
                c.financing_id, i.mark_id
           FROM settlement_legs l
           JOIN collections c ON c.id = l.collection_id
           JOIN invoices i ON i.id = c.invoice_id
           JOIN wallets w ON w.id = l.destination_wallet_id
          WHERE l.id = $1 ${lock ? 'FOR UPDATE OF l' : ''}`, [id]),

    // ---------------------------------------------------------------- users

    users: ({ role = null, status = null, email = null, limit, after = null }) => {
      const params = [role, status, email, limit + 1];
      if (after) params.push(after[0], after[1]);
      return all(db,
        `SELECT u.id, u.role, u.email, u.phone, u.status, u.created_at, u.business_id,
                b.tpin AS business_tpin, b.name AS business_name, ${CURSOR_KEY('u')}
           FROM users u LEFT JOIN businesses b ON b.id = u.business_id
          WHERE ($1::user_role IS NULL OR u.role = $1)
            AND ($2::user_status IS NULL OR u.status = $2)
            AND ($3::text IS NULL OR u.email LIKE '%' || $3 || '%')
            ${after ? `AND ${AFTER('u', '$5', '$6')}` : ''}
          ORDER BY u.created_at DESC, u.id DESC LIMIT $4`, params);
    },

    user: (runner, id, lock = false) =>
      one(runner,
        `SELECT u.id, u.role, u.email, u.phone, u.status, u.pin_hash IS NOT NULL AS has_pin, u.created_at, u.business_id,
                b.tpin AS business_tpin, b.name AS business_name
           FROM users u LEFT JOIN businesses b ON b.id = u.business_id
          WHERE u.id = $1 ${lock ? 'FOR UPDATE OF u' : ''}`, [id]),

    emailTaken: async (client, email) => (await client.query('SELECT 1 FROM users WHERE email = $1', [email])).rowCount > 0,

    upsertBusiness: async (client, { tpin, name, tpinStatus, complianceStatus }) => {
      await client.query(
        `INSERT INTO businesses (tpin, name, tpin_status, compliance_status) VALUES ($1, $2, $3, $4)
         ON CONFLICT (tpin) DO NOTHING`, [tpin, name, tpinStatus, complianceStatus]);
      return one(client, 'SELECT id, tpin, name FROM businesses WHERE tpin = $1', [tpin]);
    },

    /** A pending buyer: they finish sign-up themselves (email code, phone code, PIN). */
    /** A pending admin: no business, no phone; they set a PIN with an email code (auth steps 1, 2 and 7). */
    createAdmin: (client, { email, role }) =>
      one(client, "INSERT INTO users (role, email, status) VALUES ($1, $2, 'pending') RETURNING id", [role, email]),

    createBuyer: (client, { email, businessId }) =>
      one(client,
        "INSERT INTO users (role, email, business_id, status) VALUES ('buyer', $1, $2, 'pending') RETURNING id", [email, businessId]),

    setStatus: (client, id, status) => client.query('UPDATE users SET status = $2 WHERE id = $1', [id, status]),

    revokeSessions: (client, userId) =>
      client.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]),
  };
}
