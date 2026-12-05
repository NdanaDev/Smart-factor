// transition() and audit.write() on real PostgreSQL (migration 004).
// Runs only when TEST_DATABASE_URL points at a migrated and seeded database
// (see api/README.md, "Database tests"). Test rows use the Mark ID prefix ZRA-MK-TT.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from '../src/lib/db.js';
import { createAudit } from '../src/lib/audit.js';
import { transition } from '../src/lib/transitions.js';

const url = process.env.TEST_DATABASE_URL;

describe('transition() and the audit log (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let db, audit, supplierId, businessId;

  before(async () => {
    db = createDb({ connectionString: url });
    audit = createAudit();
    ({ rows: [{ id: businessId }] } = await db.query("SELECT id FROM businesses WHERE tpin = '1000000001'"));
    ({ rows: [{ id: supplierId }] } = await db.query(
      `INSERT INTO users (role, email, phone, business_id, email_verified_at, phone_verified_at, status, pin_hash)
       VALUES ('supplier', 'transitions@transitions.test', '+260970000099', $1, now(), now(), 'active', 'x')
       ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`, [businessId]));
  });

  after(async () => {
    await db?.close();
  });

  async function newInvoice() {
    const markId = `ZRA-MK-TT${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const { rows: [inv] } = await db.query(
      `INSERT INTO invoices (mark_id, supplier_business_id, submitted_by, submitted_buyer_tpin, submitted_total_ngwee)
       VALUES ($1, $2, $3, '1000000002', 11600000) RETURNING id`, [markId, businessId, supplierId]);
    return { id: inv.id, markId };
  }

  test('a rejection writes the state, the code, the timeline row and a chained audit event together', async () => {
    const inv = await newInvoice();
    await db.withTransaction((client) => transition(client, audit, {
      entity: 'invoice', id: inv.id, to: 'verification_failed', actor: { userId: supplierId, kind: 'user' },
      reason: 'DETAILS_MISMATCH', auditEvent: 'invoice_rejected', markId: inv.markId, requestId: 'req-tt-1',
      fields: { rejection_code: 'DETAILS_MISMATCH' },
    }));

    const { rows: [row] } = await db.query('SELECT status, rejection_code FROM invoices WHERE id = $1', [inv.id]);
    assert.deepEqual(row, { status: 'verification_failed', rejection_code: 'DETAILS_MISMATCH' });
    const { rows: timeline } = await db.query('SELECT from_state, to_state, actor FROM status_transitions WHERE entity_id = $1', [inv.id]);
    assert.deepEqual(timeline, [{ from_state: 'submitted', to_state: 'verification_failed', actor: 'user' }]);
    const { rows: [event] } = await db.query('SELECT * FROM audit_events WHERE mark_id = $1', [inv.markId]);
    assert.equal(event.event_type, 'invoice_rejected');
    assert.equal(event.actor, supplierId);
    assert.equal(event.request_id, 'req-tt-1');
    assert.match(event.hash, /^[0-9a-f]{64}$/);
    assert.deepEqual((await db.query('SELECT * FROM audit_first_break()')).rows, []);
  });

  test('a refused move changes nothing', async () => {
    const inv = await newInvoice();
    await assert.rejects(db.withTransaction((client) => transition(client, audit, {
      entity: 'invoice', id: inv.id, to: 'financed', actor: { kind: 'system' }, auditEvent: 'x', markId: inv.markId,
    })), (err) => err.code === 'INVALID_TRANSITION');
    assert.equal((await db.query('SELECT status FROM invoices WHERE id = $1', [inv.id])).rows[0].status, 'submitted');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_events WHERE mark_id = $1', [inv.markId])).rows[0].n, 0);
  });

  test('when the database refuses the new state, the timeline and audit roll back too', async () => {
    const inv = await newInvoice();
    // verified without the ZRA fields breaks invoices_verified_fields.
    await assert.rejects(db.withTransaction((client) => transition(client, audit, {
      entity: 'invoice', id: inv.id, to: 'verified', actor: { kind: 'system' }, auditEvent: 'invoice_verified', markId: inv.markId,
    })), /invoices_verified_fields/);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM status_transitions WHERE entity_id = $1', [inv.id])).rows[0].n, 0);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_events WHERE mark_id = $1', [inv.markId])).rows[0].n, 0);
  });

  test('concurrent writers keep one unbroken chain', async () => {
    await Promise.all(Array.from({ length: 10 }, (_, i) =>
      db.withTransaction((client) => audit.write(client, { event_type: 'chain_test', actor: 'system', payload: { i } }))));
    assert.deepEqual((await db.query('SELECT * FROM audit_first_break()')).rows, []);
  });
});
