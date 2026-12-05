// GET /audit and GET /audit/verify on PostgreSQL, with real events from slice 2.
// Runs only when TEST_DATABASE_URL is set (see api/README.md, "Database tests").
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startInvoiceWorld } from './invoice-world.js';
import { tokenFor } from './helpers.js';

const url = process.env.TEST_DATABASE_URL;

describe('audit log (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let world, as;
  const get = (path, token) => world.api.request('GET', `/api/v1${path}`, { token });

  before(async () => {
    world = await startInvoiceWorld(url);
    ({ as } = world);
    const { rows: [zamtel] } = await world.sql("SELECT id FROM users WHERE role = 'zamtel_admin' LIMIT 1");
    as.zamtel = tokenFor('zamtel_admin', { sub: zamtel.id, bid: null });
    // Real events: two invoices submitted and verified, one confirmed by the buyer.
    assert.equal((await world.submit(as.kafue, { mark_id: 'ZRA-MK-000123', buyer_tpin: '1000000002', gross_amount: '116000.00' })).status, 201);
    assert.equal((await world.submit(as.kafue, { mark_id: 'ZRA-MK-000125', buyer_tpin: '1000000002', gross_amount: '50000.00' })).status, 201);
    const decided = await world.api.request('POST', '/api/v1/invoices/ZRA-MK-000123/decision', {
      token: as.lusaka, body: { decision: 'confirmed', delivery_confirmed: true },
    });
    assert.equal(decided.status, 200);
  });

  after(async () => {
    await world?.close();
  });

  test('both admin roles read it, newest first, with the chain hashes', async () => {
    for (const token of [as.zra, as.zamtel]) {
      const res = await get('/audit', token);
      assert.equal(res.status, 200);
      const ids = res.body.items.map((e) => e.event_id);
      assert.ok(ids.length >= 3);
      assert.deepEqual(ids, [...ids].sort((a, b) => b - a));
      const [newest] = res.body.items;
      assert.equal(newest.event_type, 'buyer_confirmed');
      assert.match(newest.hash, /^[0-9a-f]{64}$/);
      assert.equal(newest.prev_hash, res.body.items[1].hash);
    }
  });

  test('suppliers and buyers can not read it', async () => {
    assert.equal((await get('/audit', as.kafue)).status, 403);
    assert.equal((await get('/audit/verify', as.lusaka)).status, 403);
  });

  test('filters by Mark ID, event type and date', async () => {
    const byMark = (await get('/audit?mark_id=zra-mk-000125', as.zra)).body.items;
    assert.ok(byMark.length > 0);
    assert.ok(byMark.every((e) => e.mark_id === 'ZRA-MK-000125'));

    const byType = (await get('/audit?event_type=buyer_confirmed', as.zra)).body.items;
    assert.deepEqual(byType.map((e) => e.mark_id), ['ZRA-MK-000123']);

    const today = new Date().toISOString().slice(0, 10);
    assert.ok((await get(`/audit?from=${today}&to=${today}`, as.zra)).body.items.length >= 3);
    assert.equal((await get('/audit?to=2020-01-01', as.zra)).body.items.length, 0);
    assert.equal((await get('/audit?event_type=Bad-Type', as.zra)).status, 400);
  });

  test('pages with the cursor', async () => {
    const all = (await get('/audit?limit=200', as.zra)).body.items.map((e) => e.event_id);
    const seen = [];
    let cursor = null;
    do {
      const res = await get(`/audit?limit=2${cursor ? `&cursor=${cursor}` : ''}`, as.zra);
      seen.push(...res.body.items.map((e) => e.event_id));
      cursor = res.body.next_cursor;
    } while (cursor);
    assert.deepEqual(seen, all);
    assert.equal((await get('/audit?cursor=not-a-cursor', as.zra)).status, 400);
  });

  test('verify: an untouched chain is valid', async () => {
    const res = await get('/audit/verify', as.zamtel);
    assert.equal(res.status, 200);
    const { rows: [{ n }] } = await world.sql('SELECT count(*)::int AS n FROM audit_events');
    assert.deepEqual(res.body, { valid: true, checked: n });
  });

  test('verify: a tampered event is found', async () => {
    // Only possible by switching off the append-only trigger, as an attacker with database access would.
    const { rows: [target] } = await world.sql("SELECT event_id FROM audit_events WHERE event_type = 'buyer_confirmed'");
    await world.sql('ALTER TABLE audit_events DISABLE TRIGGER audit_events_append_only');
    await world.sql(`UPDATE audit_events SET payload = payload || '{"amount": "1.00"}' WHERE event_id = $1`, [target.event_id]);
    await world.sql('ALTER TABLE audit_events ENABLE TRIGGER audit_events_append_only');

    const res = await get('/audit/verify', as.zra);
    assert.equal(res.body.valid, false);
    assert.equal(res.body.first_break.event_id, Number(target.event_id));
    assert.equal(res.body.first_break.problem, 'hash does not match the event contents');
    const { rows: [{ n }] } = await world.sql('SELECT count(*)::int AS n FROM audit_events WHERE event_id < $1', [target.event_id]);
    assert.equal(res.body.checked, n);
  });
});
