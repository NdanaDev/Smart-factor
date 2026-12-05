// The ZRA-Admin's TPIN and compliance screen, end to end on PostgreSQL with the
// mock VSDC, and the TD-06 check Module 3 calls before financing. Runs only
// when TEST_DATABASE_URL is set (see api/README.md, "Database tests").
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startInvoiceWorld } from './invoice-world.js';
import { tokenFor } from './helpers.js';

const url = process.env.TEST_DATABASE_URL;
const BASE = '/api/v1/admin/zra/businesses';

describe('ZRA-Admin businesses (PostgreSQL + mock VSDC)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let world, as, api;
  const id = {};

  const patch = (businessId, body, token = as.zra) => api.request('PATCH', `${BASE}/${businessId}`, { token, body });
  const tpins = (res) => res.body.items.map((b) => b.tpin);

  before(async () => {
    world = await startInvoiceWorld(url);
    ({ as, api } = world);
    for (const { tpin, bid } of (await world.sql('SELECT tpin, id AS bid FROM businesses')).rows) id[tpin] = bid;
  });

  after(async () => {
    await world?.close();
  });

  test('lists every business with its stored status and what the VSDC says now', async () => {
    const res = await api.request('GET', BASE, { token: as.zra });
    assert.equal(res.status, 200);
    assert.deepEqual([...tpins(res)].sort(), ['1000000001', '1000000002', '1000000003', '1000000004', '1000000005', '1000000006', '1000000007', '1000000009']);
    const kafue = res.body.items.find((b) => b.tpin === '1000000001');
    assert.equal(kafue.name, 'Kafue Demo Supplies Ltd');
    assert.deepEqual(kafue.roles, ['supplier']);
    assert.deepEqual(kafue.vsdc, { checked: true, compliant: true, simulated: true });
    assert.ok(res.body.items.every((b) => b.needs_review === false), 'the seed agrees with the VSDC');
  });

  test('filters by compliance and TPIN status', async () => {
    const res = await api.request('GET', `${BASE}?compliance_status=non_compliant`, { token: as.zra });
    assert.deepEqual(tpins(res), ['1000000009']);
    assert.equal(res.body.items[0].vsdc.compliant, false);
    assert.deepEqual(tpins(await api.request('GET', `${BASE}?tpin_status=pending_review`, { token: as.zra })), []);
  });

  test('pages follow the cursor', async () => {
    const seen = [];
    let cursor = '';
    for (let pages = 0; pages < 5; pages += 1) {
      const res = await api.request('GET', `${BASE}?limit=2${cursor}`, { token: as.zra });
      seen.push(...tpins(res));
      if (!res.body.next_cursor) break;
      cursor = `&cursor=${res.body.next_cursor}`;
    }
    assert.equal(seen.length, 8);
    assert.equal(new Set(seen).size, 8);
  });

  test('marking a supplier non-compliant blocks new financing, is audited, and is flagged against the VSDC', async () => {
    const res = await patch(id['1000000001'], { compliance_status: 'non_compliant', reason: 'Unpaid VAT returns for 2026' });
    assert.equal(res.status, 200);
    assert.equal(res.body.compliance_status, 'non_compliant');
    assert.equal(res.body.needs_review, true);   // ZRA still says compliant

    await assert.rejects(world.services.zraAdmin.assertCanRequestFinancing(id['1000000001']),
      (err) => err.status === 422 && err.code === 'SUPPLIER_NOT_COMPLIANT');
    await world.services.zraAdmin.assertCanRequestFinancing(id['1000000003']);   // Ndola is fine

    const { rows: [event] } = await world.sql(
      "SELECT actor, payload, request_id FROM audit_events WHERE event_type = 'business_status_changed' ORDER BY event_id DESC LIMIT 1");
    assert.equal(event.request_id, res.headers.get('x-request-id'));
    assert.equal(event.payload.reason, 'Unpaid VAT returns for 2026');
    assert.deepEqual(event.payload.compliance_status, { from: 'compliant', to: 'non_compliant' });
    assert.deepEqual(event.payload.tpin_status, { from: 'verified', to: 'verified' });
    assert.deepEqual((await world.sql('SELECT * FROM audit_first_break()')).rows, []);
  });

  test('marking them compliant again lifts the block', async () => {
    assert.equal((await patch(id['1000000001'], { compliance_status: 'compliant', reason: 'Returns filed' })).status, 200);
    await world.services.zraAdmin.assertCanRequestFinancing(id['1000000001']);
  });

  test('a TPIN sent back for review shows up in the review filter', async () => {
    const res = await patch(id['1000000004'], { tpin_status: 'pending_review', reason: 'Name on the TPIN changed' });
    assert.equal(res.body.tpin_status, 'pending_review');
    assert.equal(res.body.needs_review, true);
    assert.deepEqual(tpins(await api.request('GET', `${BASE}?tpin_status=pending_review`, { token: as.zra })), ['1000000004']);
  });

  test('a rejected TPIN blocks new financing only; invoices can still be added', async () => {
    const ndola = id['1000000003'];
    assert.equal((await patch(ndola, { tpin_status: 'rejected', reason: 'TPIN belongs to another entity' })).status, 200);
    await assert.rejects(world.services.zraAdmin.assertCanRequestFinancing(ndola),
      (err) => err.status === 422 && err.code === 'TPIN_REJECTED');
    const added = await world.submit(as.ndola, { mark_id: 'ZRA-MK-000124', buyer_tpin: '1000000004', gross_amount: '29000.00' });
    assert.equal(added.status, 201);

    assert.equal((await patch(ndola, { tpin_status: 'verified', reason: 'Confirmed with ZRA' })).status, 200);
    await world.services.zraAdmin.assertCanRequestFinancing(ndola);
  });

  test('changes need a reason and an actual change', async () => {
    const noReason = await patch(id['1000000002'], { compliance_status: 'non_compliant' });
    assert.equal(noReason.status, 400);
    assert.equal((await patch(id['1000000002'], { reason: 'Nothing to set' })).status, 400);
    const same = await patch(id['1000000002'], { compliance_status: 'compliant', reason: 'Already is' });
    assert.equal(same.status, 409);
    assert.equal(same.body.error.code, 'NO_CHANGE');
    assert.equal((await patch('00000000-0000-4000-8000-000000000000', { compliance_status: 'compliant', reason: 'Unknown' })).status, 404);
    assert.equal((await patch('not-a-uuid', { compliance_status: 'compliant', reason: 'Bad id' })).status, 400);
  });

  test('only the ZRA-Admin can see or change businesses', async () => {
    const { rows: [zamtel] } = await world.sql("SELECT id FROM users WHERE role = 'zamtel_admin' LIMIT 1");
    assert.equal((await api.request('GET', BASE, { token: tokenFor('zamtel_admin', { sub: zamtel.id, bid: null }) })).status, 403);
    assert.equal((await api.request('GET', BASE, { token: as.kafue })).status, 403);
    assert.equal((await patch(id['1000000001'], { compliance_status: 'non_compliant', reason: 'Self-service' }, as.kafue)).status, 403);
  });

  test('VSDC down: the list still works and says the live check could not run', async () => {
    const res = await world.deadApi.request('GET', `${BASE}?compliance_status=non_compliant`, { token: as.zra });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.items[0].vsdc, { checked: false, reason: 'VSDC_UNAVAILABLE' });
  });
});
