import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { validate } from '../src/middleware/validate.js';
import { ApiError } from '../src/middleware/errors.js';
import { startApp, tokenFor } from './helpers.js';

const invoiceBody = z.object({
  mark_id: z.string().regex(/^ZRA-MK-\d{6}$/),
  buyer_tpin: z.string().regex(/^\d{10}$/),
  gross_amount: z.string().regex(/^\d+\.\d{2}$/),
});

function mount(router) {
  router.post('/echo', validate({ body: invoiceBody }), (req, res) => res.status(201).json(req.valid.body));
  router.get('/boom', () => { throw new Error('database password is hunter2'); });
  router.get('/async-boom', async () => { throw new Error('async internals'); });
  router.get('/conflict', () => { throw new ApiError(409, 'DUPLICATE_MARK_ID', 'Already registered'); });
}

describe('error format and validation', () => {
  let api;
  const token = tokenFor('supplier');
  before(async () => { api = await startApp({ mount }); });
  after(() => api.close());

  test('valid input reaches the handler as parsed values only', async () => {
    const body = { mark_id: 'ZRA-MK-000123', buyer_tpin: '1000000002', gross_amount: '116000.00', extra: 'dropped' };
    const res = await api.request('POST', '/api/v1/echo', { token, body });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body, { mark_id: 'ZRA-MK-000123', buyer_tpin: '1000000002', gross_amount: '116000.00' });
  });

  test('invalid input: 400 VALIDATION_FAILED listing every bad field', async () => {
    const res = await api.request('POST', '/api/v1/echo', { token, body: { mark_id: 'X', buyer_tpin: '12', gross_amount: 116000 } });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_FAILED');
    assert.deepEqual(res.body.error.details.map((d) => d.path).sort(), ['buyer_tpin', 'gross_amount', 'mark_id']);
  });

  test('malformed JSON: 400 VALIDATION_FAILED, not a crash', async () => {
    const res = await api.request('POST', '/api/v1/echo', { token, rawBody: '{"mark_id": ' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_FAILED');
  });

  test('an ApiError keeps its status and code', async () => {
    const res = await api.request('GET', '/api/v1/conflict', { token });
    assert.equal(res.status, 409);
    assert.deepEqual(res.body, { error: { code: 'DUPLICATE_MARK_ID', message: 'Already registered' } });
  });

  test('an unexpected error is a plain 500 that leaks nothing', async (t) => {
    t.mock.method(console, 'error', () => {});
    for (const path of ['/api/v1/boom', '/api/v1/async-boom']) {
      const res = await api.request('GET', path, { token });
      assert.equal(res.status, 500);
      assert.deepEqual(res.body, { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
    }
  });

  test('an unknown route: 404 NOT_FOUND in the contract format', async () => {
    const res = await api.request('GET', '/nope');
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });

  test('every response carries an X-Request-Id', async () => {
    const res = await api.request('GET', '/nope');
    assert.match(res.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
  });

  test('a safe caller-supplied request ID is kept; an unsafe one is replaced', async () => {
    const kept = await api.request('GET', '/nope', { headers: { 'X-Request-Id': 'demo-123' } });
    assert.equal(kept.headers.get('x-request-id'), 'demo-123');
    const replaced = await api.request('GET', '/nope', { headers: { 'X-Request-Id': 'bad id; drop table' } });
    assert.notEqual(replaced.headers.get('x-request-id'), 'bad id; drop table');
  });

  test('the X-Powered-By header is not sent', async () => {
    const res = await api.request('GET', '/nope');
    assert.equal(res.headers.get('x-powered-by'), null);
  });
});
