import { errors } from '../middleware/errors.js';

// The only allowed state changes (docs/financing-design.md section 5).
// Every change goes through transition() below, never a direct UPDATE.

const FINANCING_OPEN = [
  'requested', 'pending_lender_decision', 'referred', 'approved', 'advance_disbursed',
  'awaiting_buyer_payment', 'payment_received', 'settlement_processing', 'overdue',
];

export const TRANSITIONS = Object.freeze({
  invoice: freeze({
    submitted: ['verified', 'verification_failed'],
    // The supplier corrects a rejected invoice and sends it again (same row: one per supplier and Mark ID).
    verification_failed: ['submitted'],
    verified: ['buyer_confirmed', 'disputed'],
    buyer_confirmed: ['financed'],
    financed: ['settled', 'overdue', 'frozen'],
    overdue: ['settled'],
    frozen: ['financed'],
  }),
  financing: freeze({
    requested: ['pending_lender_decision', 'on_hold'],
    // `failed` here covers a lender that never answers (flows.md, flow 5).
    pending_lender_decision: ['approved', 'declined', 'referred', 'failed', 'on_hold'],
    referred: ['approved', 'declined', 'on_hold'],
    approved: ['advance_disbursed', 'failed', 'on_hold'],
    advance_disbursed: ['awaiting_buyer_payment', 'on_hold'],
    awaiting_buyer_payment: ['payment_received', 'overdue', 'on_hold'],
    // A late payment still settles, as the invoice's overdue -> settled does.
    overdue: ['payment_received', 'on_hold'],
    payment_received: ['settlement_processing', 'on_hold'],
    settlement_processing: ['settled', 'on_hold'],
    // Leaving on_hold goes back to the state it came from; transition() checks that.
    on_hold: FINANCING_OPEN,
  }),
  settlement_leg: freeze({
    pending: ['completed', 'failed'],
    failed: ['pending'],
  }),
});

// Where each entity's state lives. Table names follow docs/financing-design.md section 4.
const STORAGE = Object.freeze({
  invoice: { table: 'invoices', column: 'status' },
  financing: { table: 'financing_requests', column: 'state' },
  settlement_leg: { table: 'settlement_legs', column: 'state' },
});

export function canTransition(entity, from, to) {
  const map = TRANSITIONS[entity];
  if (!map) throw new Error(`canTransition: unknown entity ${JSON.stringify(entity)}`);
  return (map[from] ?? []).includes(to);
}

/**
 * Changes one entity's state inside the caller's transaction:
 * locks the row, checks the move, updates it, records it in status_transitions
 * and writes an audit event, all or nothing.
 *
 * @param client  a pg client inside db.withTransaction
 * @param audit   the audit writer (Module 4): { write(client, event) }
 * @param change  { entity, id, to, actor: { userId | null, kind: 'user' | 'system' }, reason?, auditEvent, markId?, requestId?, fields? }
 *                `fields` are other columns set in the same UPDATE, for states the database
 *                only accepts together with their data (e.g. an invoice's ZRA fields or rejection_code).
 *                Column names come from our code, never from a request.
 *                For leaving on_hold, `to` must equal the state it was put on hold from.
 * @returns {Promise<{ from: string, to: string }>}
 */
export async function transition(client, audit, change) {
  const { entity, id, to, actor, reason = null, auditEvent, markId = null, requestId = null, fields = {} } = change;
  const storage = STORAGE[entity];
  if (!storage) throw new Error(`transition: unknown entity ${JSON.stringify(entity)}`);
  if (!auditEvent) throw new Error('transition: auditEvent is required');
  if (!actor || !['user', 'system'].includes(actor.kind)) throw new Error('transition: actor.kind must be user or system');

  const locked = await client.query(
    `SELECT ${storage.column} AS state FROM ${storage.table} WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (locked.rowCount === 0) throw errors.notFound(`No ${entity} ${id}`);
  const from = locked.rows[0].state;

  if (!canTransition(entity, from, to)) {
    throw errors.invalidTransition(`A ${entity} cannot go from ${from} to ${to}`, { entity, from, to });
  }
  if (from === 'on_hold') {
    const held = await client.query(
      `SELECT from_state FROM status_transitions
        WHERE entity_type = $1 AND entity_id = $2 AND to_state = 'on_hold'
        ORDER BY at DESC LIMIT 1`,
      [entity, id],
    );
    const heldFrom = held.rows[0]?.from_state;
    if (heldFrom !== to) {
      throw errors.invalidTransition(`This ${entity} must return to ${heldFrom ?? 'its earlier state'}, not ${to}`, { entity, from, to });
    }
  }

  const columns = Object.keys(fields);
  for (const column of columns) {
    if (!/^[a-z_]+$/.test(column) || column === storage.column) throw new Error(`transition: bad field ${JSON.stringify(column)}`);
  }
  const extra = columns.map((column, i) => `, ${column} = $${i + 3}`).join('');
  await client.query(
    `UPDATE ${storage.table} SET ${storage.column} = $2${extra} WHERE id = $1`,
    [id, to, ...columns.map((column) => fields[column])],
  );
  await client.query(
    `INSERT INTO status_transitions (entity_type, entity_id, from_state, to_state, actor_user_id, actor, reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [entity, id, from, to, actor.userId ?? null, actor.kind, reason],
  );
  await audit.write(client, {
    event_type: auditEvent,
    mark_id: markId,
    actor: actor.kind === 'system' ? 'system' : actor.userId,
    payload: { entity, id, from, to, reason },
    request_id: requestId,
  });
  return { from, to };
}

function freeze(map) {
  for (const key of Object.keys(map)) Object.freeze(map[key]);
  return Object.freeze(map);
}
