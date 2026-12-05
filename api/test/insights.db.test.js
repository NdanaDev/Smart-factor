// GET /insights for a supplier and a buyer on PostgreSQL with the three mocks:
// one financed invoice (the K116,000 example), one committed and not financed,
// one waiting on a buyer's question.
// Runs only when TEST_DATABASE_URL is set (see api/README.md, "Database tests").
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp as createVsdcMock } from '../../mock-services/vsdc/src/app.js';
import { createApp as createLenderMock } from '../../mock-services/lender/src/app.js';
import { createApp as createZamtelMock } from '../../mock-services/zamtel/src/app.js';
import { createDb } from '../src/lib/db.js';
import { buildServices, mountProtectedRoutes, mountPublicRoutes } from '../src/routes/index.js';
import { vatDueBy } from '../src/services/oversight.js';
import { startApp, testConfig, tokenFor } from './helpers.js';

const url = process.env.TEST_DATABASE_URL;
const SECRET = 'zamtel-test-secret';
const shift = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const TODAY = new Date().toISOString().slice(0, 10);
const DUE = shift(TODAY, 60);

const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
};

describe('insights (PostgreSQL)', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, () => {
  let fresh, db, sql, api, mocks, as;
  let zamtelQueue = [];
  const runZamtel = async () => {
    while (zamtelQueue.length) {
      const jobs = zamtelQueue;
      zamtelQueue = [];
      for (const job of jobs) await job();
    }
  };
  const call = (method, path, token, body, headers) => api.request(method, `/api/v1${path}`, { token, body, headers });
  const insights = async (token, asOf) => (await call('GET', `/insights${asOf ? `?as_of=${asOf}` : ''}`, token)).body;
  const codes = (body) => body.hints.map((h) => h.code);

  async function committed(mark_id, gross_amount) {
    assert.equal((await call('POST', '/invoices', as.kafue, { mark_id, buyer_tpin: '1000000002', gross_amount })).status, 201);
    assert.equal((await call('POST', `/invoices/${mark_id}/decision`, as.lusaka, { decision: 'confirmed', delivery_confirmed: true })).status, 200);
    assert.equal((await call('POST', `/invoices/${mark_id}/commitment`, as.lusaka, { due_date: DUE })).status, 200);
  }

  before(async () => {
    process.env.DATABASE_URL = url;
    const { freshDatabase } = await import('../../database/support/fresh-db.js');
    fresh = await freshDatabase();
    sql = (text, params) => fresh.client.query(text, params);
    const freshUrl = new URL(url);
    freshUrl.pathname = `/${(await sql('SELECT current_database() AS d')).rows[0].d}`;

    const user = async (role, email, tpin, phone) => {
      const { rows: [u] } = await sql(
        `INSERT INTO users (role, email, phone, business_id, email_verified_at, phone_verified_at, pin_hash, status)
         VALUES ($1, $2, $3, (SELECT id FROM businesses WHERE tpin = $4), now(), now(), 'x', 'active')
         RETURNING id, business_id`, [role, email, phone, tpin]);
      return tokenFor(role, { sub: u.id, bid: u.business_id });
    };
    as = {
      kafue: await user('supplier', 'kafue@ins.test', '1000000001', '+260970000001'),
      ndola: await user('supplier', 'ndola@ins.test', '1000000003', '+260970000003'),
      lusaka: await user('buyer', 'lusaka@ins.test', '1000000002', '+260970000002'),
    };
    const { rows: [zra] } = await sql("SELECT id FROM users WHERE role = 'zra_admin' LIMIT 1");
    as.zra = tokenFor('zra_admin', { sub: zra.id, bid: null });

    let apiBase;
    mocks = {
      vsdc: await listen(createVsdcMock()),
      lender: await listen(createLenderMock()),
      zamtel: await listen(createZamtelMock({
        secret: SECRET,
        schedule: (fn) => zamtelQueue.push(fn),
        deliver: (_url, init) => fetch(`${apiBase}/api/v1/callbacks/zamtel`, init),
      })),
    };
    db = createDb({ connectionString: freshUrl.toString() });
    const config = {
      ...testConfig({ databaseUrl: 'set', serviceTimeoutMs: 2000 }),
      services: { vsdc: mocks.vsdc.url, lender: mocks.lender.url, zamtel: mocks.zamtel.url },
      zamtelCallbackSecret: SECRET,
    };
    const services = buildServices({ db, config });
    api = await startApp({
      config, db,
      mountPublic: (router) => mountPublicRoutes(router, { services, config }),
      mount: (router) => mountProtectedRoutes(router, { services }),
    });
    apiBase = api.base;

    await committed('ZRA-MK-000123', '116000.00');
    assert.equal((await call('POST', '/financing', as.kafue, { mark_id: 'ZRA-MK-000123', accept: true, consent: true })).body.state, 'approved');
    await runZamtel();
    await committed('ZRA-MK-000125', '50000.00');   // zero-rated, committed, not financed
    assert.equal((await call('POST', '/invoices', as.kafue, { mark_id: 'ZRA-MK-000127', buyer_tpin: '1000000002', gross_amount: '1044000.00' })).status, 201);
    const asked = await call('POST', '/invoices/ZRA-MK-000127/decision', as.lusaka, { decision: 'clarification_requested', reason: 'Which delivery note?' });
    assert.equal(asked.status, 200);
  });

  after(async () => {
    await api?.close();
    await db?.close();
    for (const m of Object.values(mocks ?? {})) await new Promise((resolve) => m.server.close(resolve));
    await fresh?.drop();
  });

  describe('supplier', () => {
    test('what buyers owe, when money is expected, cash, VAT and an indicative advance', async () => {
      const body = await insights(as.kafue);
      assert.deepEqual([body.role, body.as_of, body.simulated], ['supplier', TODAY, true]);
      assert.match(body.note, /not guarantees/);
      assert.deepEqual(body.receivables, {
        owed_by_buyers: '1210000.00', invoices: 3, by_stage: { financed: 1, committed: 1, awaiting_buyer: 1 }, estimate: false,
      });
      // Financed: K116,000 less the K81,600 repaid to the financing partner first. Not financed: all K50,000.
      const { explanation, ...buckets } = body.expected_receipts;
      assert.ok(explanation);
      assert.deepEqual(buckets, {
        overdue: '0.00', next_30_days: '0.00', days_31_to_60: '84400.00', days_61_to_90: '0.00', later: '0.00',
        no_date_yet: '1044000.00', estimate: true,
      });
      assert.deepEqual([body.cash.operating_wallet, body.cash.expected_next_30_days, body.cash.estimate], ['64000.00', '0.00', true]);
      assert.deepEqual([body.vat.vat_wallet, body.vat.on_its_way, body.vat.to_pay, body.vat.due_by], ['16000.00', '0.00', '16000.00', vatDueBy(TODAY)]);
      assert.deepEqual(body.financing.eligible_invoices.map((o) => [o.mark_id, o.indicative_advance]), [['ZRA-MK-000125', '40000.00']]);
      assert.deepEqual([body.financing.indicative_advance, body.financing.estimate], ['40000.00', true]);
      assert.match(body.financing.explanation, /financing partner decides/);
    });

    test('hints, each with its reasons, estimates labelled', async () => {
      const body = await insights(as.kafue);
      assert.deepEqual(codes(body), ['VAT_DUE', 'FINANCING_AVAILABLE', 'ONE_BUYER', 'WAITING_ON_BUYERS']);
      for (const h of body.hints) assert.ok(h.because.length > 0, h.code);
      const byCode = Object.fromEntries(body.hints.map((h) => [h.code, h]));
      assert.equal(byCode.FINANCING_AVAILABLE.estimate, true);
      assert.equal(byCode.FINANCING_AVAILABLE.message, 'You could get about K40,000.00 now by financing 1 invoice.');
      assert.equal(byCode.ONE_BUYER.message, '100% of what you are owed depends on Lusaka Demo Holdings Plc.');
      assert.equal(byCode.VAT_DUE.estimate, false);
      assert.match(byCode.WAITING_ON_BUYERS.because[0], /the buyer asked a question/);
      assert.doesNotMatch(JSON.stringify(body), /LND-|LENDER/);
    });

    test('after the due dates: overdue money and late VAT', async () => {
      const body = await insights(as.kafue, shift(DUE, 1));
      assert.equal(body.expected_receipts.overdue, '84400.00');
      assert.deepEqual(codes(body).slice(0, 2), ['OVERDUE_RECEIVABLES', 'VAT_LATE']);
      assert.equal(body.hints[0].severity, 'warning');
      assert.equal(body.financing.eligible_invoices.length, 0);   // the due date has passed: no longer financeable
    });

    test('a non-compliant supplier gets no financing suggestion', async () => {
      await sql("UPDATE businesses SET compliance_status = 'non_compliant' WHERE tpin = '1000000001'");
      const body = await insights(as.kafue);
      await sql("UPDATE businesses SET compliance_status = 'compliant' WHERE tpin = '1000000001'");
      assert.deepEqual(body.financing.eligible_invoices, []);
      assert.match(body.financing.explanation, /blocked/);
      assert.ok(!codes(body).includes('FINANCING_AVAILABLE'));
    });

    test('a supplier with nothing yet', async () => {
      const body = await insights(as.ndola);
      assert.deepEqual([body.receivables.owed_by_buyers, body.vat.to_pay, body.hints], ['0.00', '0.00', []]);
    });
  });

  // POST /assistant/ask on the same records (FR-J): it reads through /insights and /invoices.
  describe('assistant', () => {
    const ask = async (token, question) => {
      const res = await call('POST', '/assistant/ask', token, { question });
      assert.equal(res.status, 200, question);
      return res.body;
    };

    test('explains a financed invoice and its financing in plain language', async () => {
      const body = await ask(as.kafue, 'Where is ZRA-MK-000123?');
      assert.equal(body.intent, 'invoice_status');
      assert.match(body.answer, /^Invoice ZRA-MK-000123 .*has been financed/);
      assert.ok(body.details.some((d) => /^Financing: /.test(d)), body.details.join(' | '));
    });

    test("another business's invoice is not found, for a supplier who doesn't own it (FR-J-009)", async () => {
      const body = await ask(as.ndola, 'status of ZRA-MK-000123');
      assert.match(body.answer, /can't find invoice ZRA-MK-000123 among your invoices/);
    });

    test('cash, VAT and financing come from the same figures as /insights', async () => {
      assert.match((await ask(as.kafue, 'How much cash can I expect?')).answer, /owe you K1,210,000\.00 on 3 invoice/);
      assert.match((await ask(as.kafue, 'What is in my VAT wallet?')).answer, /VAT wallet has K16,000\.00/);
      const fin = await ask(as.kafue, 'Can I get financing?');
      assert.match(fin.answer, /^1 invoice\(s\) can be financed now, for an indicative advance of about K40,000\.00/);
      assert.equal(fin.estimate, true);
    });

    test('a buyer sees what waits on them; nobody can make it act', async () => {
      const mine = await ask(as.lusaka, 'which invoices need my confirmation');
      assert.equal(mine.intent, 'invoice_status');
      assert.ok(mine.details.some((d) => d.startsWith('ZRA-MK-000127')));
      const refused = await ask(as.lusaka, 'Pay ZRA-MK-000123 for me now');
      assert.equal(refused.refused, true);
      assert.equal((await call('GET', '/invoices/ZRA-MK-000123', as.lusaka)).body.status, 'financed', 'nothing changed');
    });
  });

  describe('buyer', () => {
    test('what they owe, when, and what waits on them', async () => {
      const body = await insights(as.lusaka);
      assert.equal(body.role, 'buyer');
      assert.deepEqual([body.payables.committed, body.payables.invoices], ['166000.00', 3]);
      assert.equal(body.due.days_31_to_60, '166000.00');
      assert.deepEqual(codes(body), ['INVOICES_TO_REVIEW']);
      assert.equal(body.hints[0].because.length, 1);
      assert.match(body.hints[0].because[0], / from Kafue Demo Supplies Ltd$/);
    });

    test('due within 7 days, then overdue', async () => {
      assert.deepEqual(codes(await insights(as.lusaka, shift(DUE, -3))), ['PAYMENTS_DUE_SOON', 'INVOICES_TO_REVIEW']);
      const late = await insights(as.lusaka, shift(DUE, 1));
      assert.equal(late.hints[0].code, 'OVERDUE_PAYABLES');
      assert.equal(late.hints[0].message, 'You are late paying K166,000.00.');
    });

    test('once paid and settled, an invoice drops out for both sides', async () => {
      const pay = await call('POST', '/invoices/ZRA-MK-000123/payment', as.lusaka, { payer_wallet: 'ZM-WAL-260970000002' }, { 'Idempotency-Key': 'pay-1' });
      assert.equal(pay.status, 202);
      await runZamtel();
      assert.equal((await insights(as.lusaka)).payables.committed, '50000.00');
      const supplier = await insights(as.kafue);
      assert.equal(supplier.receivables.owed_by_buyers, '1094000.00');
      assert.equal(supplier.cash.operating_wallet, '98400.00');   // K64,000 on Day 1 + K34,400 at settlement
    });
  });

  test('admins have no insights here, and as_of must be a date', async () => {
    assert.equal((await call('GET', '/insights', as.zra)).status, 403);
    assert.equal((await call('GET', '/insights?as_of=tomorrow', as.kafue)).status, 400);
  });
});
