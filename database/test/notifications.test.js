import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDatabase } from '../support/fresh-db.js';

// Migration 008: notifications. One recipient (a business or an admin role), one per
// event and recipient, append-only; read state per user.

let db;
let q;
const id = {};
const one = async (sql, params) => (await q(sql, params)).rows[0];
const add = (cols, values) =>
  one(`insert into notifications (${cols}) values (${values.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, values);

before(async () => {
  db = await freshDatabase();
  q = (sql, params) => db.client.query(sql, params);
  id.biz = (await one(`select id from businesses where tpin = '1000000001'`)).id;
  id.admin = (await one(`select id from users where role = 'zra_admin' limit 1`)).id;
  id.event = (await one(`insert into audit_events (event_type, actor) values ('test_event', 'system') returning event_id`)).event_id;
});

after(async () => {
  await db?.drop();
});

describe('notifications (008)', () => {
  test('exactly one recipient: a business or an admin role', async () => {
    id.n = (await add('recipient_business, kind, title', [id.biz, 'test_kind', 'Hello'])).id;
    await add('recipient_role, kind, title', ['zra_admin', 'test_kind', 'Hello']);
    await assert.rejects(add('kind, title', ['test_kind', 'Nobody']), /notifications_one_recipient/);
    await assert.rejects(add('recipient_business, recipient_role, kind, title', [id.biz, 'zra_admin', 'test_kind', 'Both']), /notifications_one_recipient/);
    await assert.rejects(add('recipient_role, kind, title', ['supplier', 'test_kind', 'Not an admin']), /check/);
  });

  test('one per event and recipient', async () => {
    await add('recipient_business, kind, title, event_id', [id.biz, 'test_kind', 'From an event', id.event]);
    await assert.rejects(add('recipient_business, kind, title, event_id', [id.biz, 'test_kind', 'Again', id.event]), /notifications_one_per_event_business/);
    await add('recipient_role, kind, title, event_id', ['zra_admin', 'test_kind', 'Same event, other recipient', id.event]);
    await assert.rejects(add('recipient_role, kind, title, event_id', ['zra_admin', 'test_kind', 'Again', id.event]), /notifications_one_per_event_role/);
  });

  test('append-only; read state is per user, once', async () => {
    await assert.rejects(q(`update notifications set title = 'x' where id = $1`, [id.n]), /append-only/);
    await assert.rejects(q('delete from notifications where id = $1', [id.n]), /append-only/);
    await q('insert into notification_reads (notification_id, user_id) values ($1, $2)', [id.n, id.admin]);
    await assert.rejects(q('insert into notification_reads (notification_id, user_id) values ($1, $2)', [id.n, id.admin]), /notification_reads_pkey/);
  });
});
