import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDatabase } from '../support/fresh-db.js';

// 004: status_transitions and the hash-chained audit_events. Needs the database
// from `npm run db:up`.

let db;
let q;
let userId;

async function refused(sql, params, pattern) {
  await assert.rejects(q(sql, params), (err) => {
    assert.match(err.message, pattern);
    return true;
  });
}

const audit = (type, markId = null, payload = {}) =>
  q(`insert into audit_events (event_type, mark_id, actor, payload) values ($1, $2, 'system', $3) returning *`,
    [type, markId, payload]).then((r) => r.rows[0]);

before(async () => {
  db = await freshDatabase();
  q = (sql, params) => db.client.query(sql, params);
  ({ rows: [{ id: userId }] } = await q("select id from users where role = 'zra_admin' limit 1"));
});

after(async () => {
  await db?.drop();
});

describe('status_transitions', () => {
  test('records a user or system transition', async () => {
    await q(`insert into status_transitions (entity_type, entity_id, from_state, to_state, actor_user_id, actor)
             values ('invoice', gen_random_uuid(), 'submitted', 'verified', $1, 'user')`, [userId]);
    await q(`insert into status_transitions (entity_type, entity_id, from_state, to_state, actor)
             values ('settlement_leg', gen_random_uuid(), 'pending', 'failed', 'system')`);
  });

  test('refuses an unknown entity, a non-move and a mismatched actor', async () => {
    await refused(`insert into status_transitions (entity_type, entity_id, from_state, to_state, actor)
                   values ('wallet', gen_random_uuid(), 'a', 'b', 'system')`, [], /check constraint/);
    await refused(`insert into status_transitions (entity_type, entity_id, from_state, to_state, actor)
                   values ('invoice', gen_random_uuid(), 'verified', 'verified', 'system')`, [], /check constraint/);
    await refused(`insert into status_transitions (entity_type, entity_id, from_state, to_state, actor)
                   values ('invoice', gen_random_uuid(), 'submitted', 'verified', 'user')`, [], /transitions_actor/);
    await refused(`insert into status_transitions (entity_type, entity_id, from_state, to_state, actor_user_id, actor)
                   values ('invoice', gen_random_uuid(), 'submitted', 'verified', $1, 'system')`, [userId], /transitions_actor/);
  });

  test('is append-only', async () => {
    await refused('update status_transitions set reason = $1', ['edited'], /append-only/);
    await refused('delete from status_transitions', [], /append-only/);
  });
});

describe('audit_events', () => {
  test('each event links to the one before it', async () => {
    const first = await audit('invoice_submitted', 'ZRA-MK-000123', { amount: '116000.00' });
    const second = await audit('invoice_verified', 'ZRA-MK-000123');
    assert.match(first.hash, /^[0-9a-f]{64}$/);
    assert.equal(second.prev_hash, first.hash);
    assert.notEqual(second.hash, first.hash);
  });

  test('the hash ignores anything the caller sends', async () => {
    const { rows: [e] } = await q(
      `insert into audit_events (event_type, actor, prev_hash, hash) values ('test_event', 'system', $1, $1) returning *`,
      ['0'.repeat(64)],
    );
    assert.notEqual(e.hash, '0'.repeat(64));
    const { rows: [before] } = await q('select hash from audit_events where event_id < $1 order by event_id desc limit 1', [e.event_id]);
    assert.equal(e.prev_hash, before.hash);
  });

  test('an intact chain has no break', async () => {
    const { rows } = await q('select * from audit_first_break()');
    assert.deepEqual(rows, []);
  });

  test('is append-only', async () => {
    await refused("update audit_events set actor = 'someone'", [], /append-only/);
    await refused('delete from audit_events', [], /append-only/);
  });

  test('a tampered event is found by audit_first_break', async () => {
    const victim = await audit('buyer_confirmed', 'ZRA-MK-000123');
    await audit('advance_paid', 'ZRA-MK-000123');
    // Only someone bypassing the trigger (a superuser) could do this.
    await q('alter table audit_events disable trigger audit_events_append_only');
    await q(`update audit_events set payload = '{"amount":"1.00"}' where event_id = $1`, [victim.event_id]);
    await q('alter table audit_events enable trigger audit_events_append_only');
    const { rows } = await q('select * from audit_first_break()');
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].event_id), Number(victim.event_id));
    assert.match(rows[0].problem, /hash does not match/);
  });

  test('refuses a bad event type or mark ID spelling', async () => {
    await refused("insert into audit_events (event_type, actor) values ('Invoice Verified', 'system')", [], /check constraint/);
    await refused("insert into audit_events (event_type, mark_id, actor) values ('x', 'zra-mk-1', 'system')", [], /check constraint/);
  });
});
