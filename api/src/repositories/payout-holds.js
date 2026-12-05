// SQL for payout holds (FR-I-008): supplier payout wallets held after a change
// close to settlement, what is waiting on them, and releasing them.

export function createPayoutHoldRepository({ db }) {
  const one = async (runner, text, params) => (await runner.query(text, params)).rows[0] ?? null;
  const all = async (runner, text, params) => (await runner.query(text, params)).rows;

  const WAITING = `
    (SELECT coalesce(json_agg(json_build_object(
              'leg_id', l.id, 'leg', l.leg, 'state', l.state, 'mark_id', i.mark_id, 'amount_ngwee', l.amount_ngwee::text)
            ORDER BY l.created_at), '[]'::json)
       FROM settlement_legs l JOIN collections c ON c.id = l.collection_id JOIN invoices i ON i.id = c.invoice_id
      WHERE l.destination_wallet_id = w.id AND l.state IN ('pending', 'failed')) AS legs,
    (SELECT coalesce(json_agg(json_build_object('financing_id', f.id, 'mark_id', i.mark_id, 'amount_ngwee', f.operating_ngwee::text)
            ORDER BY f.created_at), '[]'::json)
       FROM financing_requests f JOIN invoices i ON i.id = f.invoice_id
      WHERE f.supplier_business_id = w.business_id AND f.state = 'approved' AND f.operating_ngwee > 0) AS day_one`;

  return {
    /** Every held supplier payout wallet, oldest change first, with the change and what waits on it. */
    held: () =>
      all(db,
        `SELECT w.id, w.provider_wallet_ref, w.changed_at, b.id AS business_id, b.tpin, b.name,
                (SELECT a.payload FROM audit_events a
                  WHERE a.event_type = 'payout_wallet_changed' AND a.payload ->> 'wallet_id' = w.id::text
                  ORDER BY a.event_id DESC LIMIT 1) AS last_change,
                ${WAITING}
           FROM wallets w JOIN businesses b ON b.id = w.business_id
          WHERE w.kind = 'supplier_operating' AND w.status = 'held'
          ORDER BY w.changed_at, w.id`),

    lockWallet: (client, id) =>
      one(client,
        `SELECT w.id, w.kind, w.status, w.provider_wallet_ref, w.business_id, ${WAITING}
           FROM wallets w WHERE w.id = $1 FOR UPDATE OF w`, [id]),

    activate: (client, id) => client.query("UPDATE wallets SET status = 'active' WHERE id = $1", [id]),

    /** Open wallet-change flags about this wallet, locked. */
    openWalletFlags: (client, walletId) =>
      all(client,
        `SELECT id, mark_id FROM flags
          WHERE rule_code = 'WALLET_CHANGED_BEFORE_SETTLEMENT' AND status = 'open' AND details ->> 'wallet_id' = $1
          FOR UPDATE`, [walletId]),

    resolveFlag: (client, id, { outcome, notes, resolvedBy }) =>
      client.query(
        `UPDATE flags SET status = 'resolved', outcome = $2, notes = $3, resolved_by = $4, resolved_at = now() WHERE id = $1`,
        [id, outcome, notes, resolvedBy]),

    /** A leg to send again, with its destination as it is now. */
    leg: (runner, id) =>
      one(runner,
        `SELECT l.id, l.leg, l.state, l.amount_ngwee::text AS amount_ngwee, l.idempotency_key, w.provider_wallet_ref AS destination_ref,
                w.status AS destination_status, i.mark_id
           FROM settlement_legs l JOIN wallets w ON w.id = l.destination_wallet_id
           JOIN collections c ON c.id = l.collection_id JOIN invoices i ON i.id = c.invoice_id
          WHERE l.id = $1`, [id]),
  };
}
