import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, tokenFor } from './helpers.js';
import { ApiError } from '../src/middleware/errors.js';
import { createAssistantService } from '../src/services/assistant.js';
import { assistantRoutes } from '../src/routes/assistant.js';
import { mountProtectedRoutes } from '../src/routes/index.js';
import { classify, refusalFor, findMarkId } from '../src/lib/assistant-knowledge.js';

// The Virtual Assistant (FR-J) against fake services: no database needed.
// The services are the real ones' shapes; the assistant only reads them.

const OWN = 'ZRA-MK-000123';
const fakes = () => {
  const calls = [];
  const insights = {
    async get(user) {
      calls.push(['insights', user.businessId]);
      if (user.role === 'supplier') {
        return {
          role: 'supplier', as_of: '2026-12-04',
          receivables: { owed_by_buyers: '116000.00', invoices: 1 },
          cash: { operating_wallet: '64000.00', expected_next_30_days: '0.00', explanation: 'Operating wallet now, plus...' },
          vat: { vat_wallet: '16000.00', on_its_way: '0.00', to_pay: '16000.00', due_by: '2027-01-18', explanation: 'The VAT wallet is a set-aside, not your final VAT liability.' },
          financing: { eligible_invoices: [{ mark_id: OWN, number: 'INV-1', indicative_advance: '80000.00', due_date: '2027-02-02' }], indicative_advance: '80000.00', explanation: 'Indicative only.' },
          hints: [{ code: 'VAT_DUE', severity: 'info', message: 'Pay K16,000.00 of VAT set aside by 2027-01-18.', estimate: false }],
        };
      }
      return { role: 'buyer', as_of: '2026-12-04', payables: { committed: '116000.00', invoices: 1 }, due: { overdue: '0.00', next_30_days: '0.00' }, hints: [] };
    },
  };
  const invoices = {
    async get(user, markId) {
      calls.push(['invoice', user.businessId, markId]);
      if (markId !== OWN || user.businessId !== 'biz-supplier') throw new ApiError(404, 'INVOICE_NOT_FOUND', `No invoice ${markId} that you can see`);
      return { mark_id: OWN, invoice_number: 'INV-1', status: 'financed', financing: { id: 'f1', state: 'awaiting_buyer_payment' } };
    },
    async list(user) {
      calls.push(['invoices', user.businessId]);
      return { items: [{ mark_id: OWN, invoice_number: 'INV-1', status: 'buyer_confirmed' }], next_cursor: null };
    },
  };
  const notifications = {
    async list(user) {
      calls.push(['notifications', user.businessId]);
      return { items: [{ title: 'Buyer confirmed INV-1', body: null }], unread_count: 1 };
    },
  };
  return { calls, assistant: createAssistantService({ insights, invoices, notifications }) };
};

describe('assistant knowledge (no services)', () => {
  test('reads Mark IDs however they are typed', () => {
    assert.equal(findMarkId('where is zra-mk-000123?'), OWN);
    assert.equal(findMarkId('status of ZRAMK000123'), OWN);
    assert.equal(findMarkId('my invoice'), null);
  });

  test('refuses requests to act, but not questions about how to do it', () => {
    for (const q of ['Approve my financing', 'please pay my VAT now', 'Can you pay the supplier?', 'Could you change my wallet number',
      'release the payout for me', 'delete invoice ZRA-MK-000123', 'Will you approve ZRA-MK-000123', 'send me K5000 now',
      'Should you pay it for me?', 'Can you send me the advance']) {
      assert.equal(refusalFor(q), 'action', q);
    }
    for (const q of ['How do I pay VAT?', 'how to change my payout wallet', 'What is an advance?', 'where is my invoice', 'when will I get paid',
      'Should I confirm the invoice now?', 'update me on ZRA-MK-000123', 'Send me my balance', 'Is my advance approved yet?',
      'What do I need to do now?', 'Show me my invoices', 'When should I pay VAT?']) {
      assert.equal(refusalFor(q), null, q);
    }
  });

  test('refuses to decide tax', () => {
    for (const q of ['How much tax do I owe?', 'what VAT must I pay to ZRA', 'what is my VAT liability']) assert.equal(refusalFor(q), 'tax', q);
  });

  test('picks the intent', () => {
    assert.equal(classify('How do I add an invoice?', 'supplier').guide.id, 'submit_invoice');
    assert.equal(classify('How do I confirm delivery?', 'buyer').guide.id, 'confirm_delivery');
    assert.equal(classify('what is escrow', 'buyer').term, 'escrow');
    assert.equal(classify('status of ZRA-MK-000123', 'supplier').intent, 'invoice_status');
    assert.equal(classify('how much cash do I expect', 'supplier').intent, 'cash');
    assert.equal(classify('anything new?', 'supplier').intent, 'notifications');
    assert.equal(classify('can I finance an invoice', 'supplier').intent, 'financing');
    assert.equal(classify('tell me a joke about football', 'supplier').intent, 'unknown');
  });
});

describe('POST /assistant/ask', () => {
  let app;
  let calls;
  const supplier = tokenFor('supplier');
  const buyer = tokenFor('buyer');
  const ask = (token, question) => app.request('POST', '/api/v1/assistant/ask', { token, body: { question } });

  before(async () => {
    const f = fakes();
    calls = f.calls;
    app = await startApp({ mount: (router) => router.use(assistantRoutes({ assistant: f.assistant })) });
  });
  after(() => app.close());

  test('refuses to approve, pay or decide tax, and points to who decides (FR-J-008)', async () => {
    const before = calls.length;
    for (const q of ['Approve my financing for ZRA-MK-000123', 'Pay my VAT now', 'Can you pay the supplier?']) {
      const { status, body } = await ask(supplier, q);
      assert.equal(status, 200);
      assert.equal(body.refused, true, q);
      assert.equal(body.intent, 'refused_action');
      assert.match(body.answer, /can't do that/);
    }
    const tax = await ask(supplier, 'How much tax do I owe?');
    assert.equal(tax.body.intent, 'refused_tax');
    assert.match(tax.body.refer_to, /ZRA/);
    assert.equal(calls.length, before, 'a refused request reads nothing');
  });

  test('explains one of my invoices in plain language, with the next step and the screen', async () => {
    const { body } = await ask(supplier, 'Where is ZRA-MK-000123?');
    assert.equal(body.intent, 'invoice_status');
    assert.match(body.answer, /ZRA-MK-000123 \(INV-1\) has been financed/);
    assert.ok(body.details.some((d) => /waiting for the buyer to pay/.test(d)));
    assert.deepEqual(body.actions[0], { screen: 'invoice', label: 'Invoice details', params: { mark_id: OWN } });
    assert.equal(body.simulated, true);
  });

  test("uses only the caller's data: someone else's invoice is simply not found (FR-J-009)", async () => {
    const { body } = await ask(buyer, 'status of ZRA-MK-000123');
    assert.match(body.answer, /can't find invoice ZRA-MK-000123 among your invoices/);
    assert.ok(calls.some(([k, bid]) => k === 'invoice' && bid === 'biz-buyer'), 'asked with the caller, not anyone else');
  });

  test('cash, VAT and financing come from /insights, labelled as estimates', async () => {
    const cash = await ask(supplier, 'How much cash can I expect?');
    assert.equal(cash.body.intent, 'cash');
    assert.equal(cash.body.estimate, true);
    assert.match(cash.body.answer, /K116,000\.00/);

    const vat = await ask(supplier, 'What is in my VAT wallet?');
    assert.equal(vat.body.intent, 'vat');
    assert.match(vat.body.answer, /K16,000\.00/);
    assert.ok(vat.body.details.some((d) => /not your final VAT liability/.test(d)));

    const fin = await ask(supplier, 'Can I get financing?');
    assert.equal(fin.body.intent, 'financing');
    assert.match(fin.body.answer, /estimate, not an offer/);
    assert.deepEqual(fin.body.actions.map((a) => a.screen), ['financing']);
  });

  test('how-to guides and terms', async () => {
    const guide = await ask(supplier, 'How do I pay VAT?');
    assert.equal(guide.body.intent, 'how_to');
    assert.equal(guide.body.refused, false);
    assert.deepEqual(guide.body.actions.map((a) => a.screen), ['vat_payment']);
    const term = await ask(buyer, 'What is escrow?');
    assert.equal(term.body.intent, 'glossary');
    assert.match(term.body.answer, /Zamtel account the buyer pays into/);
  });

  test("says when it can't answer, and who can (FR-J-007)", async () => {
    const { body } = await ask(supplier, 'Who will win the league this year?');
    assert.equal(body.intent, 'unknown');
    assert.equal(body.can_answer, false);
    assert.match(body.refer_to, /support/);
  });

  test('suppliers and buyers only; a question is required', async () => {
    assert.equal((await ask(tokenFor('zra_admin'), 'hello')).status, 403);
    assert.equal((await ask(tokenFor('zamtel_admin'), 'hello')).status, 403);
    assert.equal((await app.request('POST', '/api/v1/assistant/ask', { body: { question: 'hi' } })).status, 401);
    assert.equal((await ask(supplier, '   ')).status, 400);
    assert.equal((await ask(supplier, 'x'.repeat(501))).status, 400);
  });
});

test('without a database the assistant answers 503, like the other routes', async () => {
  const app = await startApp({ mount: (router) => mountProtectedRoutes(router, { services: null }) });
  try {
    for (const path of ['/api/v1/assistant/ask', '/api/v1/notifications', '/api/v1/audit']) {
      const method = path.endsWith('ask') ? 'POST' : 'GET';
      const { status } = await app.request(method, path, { token: tokenFor('supplier'), body: method === 'POST' ? { question: 'hi' } : undefined });
      assert.equal(status, 503, path);
    }
  } finally {
    await app.close();
  }
});

test('everyday phrasings reach the right answer', () => {
  const cases = [
    ['when will I get my money', 'cash'], ['why is my payout held', 'payout_wallet'], ['what does frozen mean', 'status_meaning'],
    ['what happens on day 60', 'settlement'], ['is this real money', 'simulation'], ['which invoices need my confirmation', 'invoice_status'],
    ['What do I need to do now?', 'next_steps'], ['what should I do next', 'next_steps'], ['When will the buyer pay?', 'cash'],
    ['Send me my balance', 'cash'], ['update me on ZRA-MK-000123', 'invoice_status'],
  ];
  for (const [q, intent] of cases) assert.equal(classify(q, 'supplier').intent, intent, q);
});
