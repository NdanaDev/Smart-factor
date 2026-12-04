// SIMULATION of the ZRA VSDC Smart Invoice API. Not connected to ZRA.
// Endpoints follow docs/api-contract.md ("Mock service endpoints").
import { readFileSync } from 'node:fs';

const load = (name) => JSON.parse(readFileSync(new URL(`./data/${name}`, import.meta.url), 'utf8'));

const SIMULATION_HEADER = { 'X-Simulation': 'ZRA-VSDC-MOCK' };

// Fields that describe the test scenario, not the ZRA record. Never returned.
const INTERNAL_FIELDS = ['scenario', 'signature_valid'];

/**
 * @param options.demo  true (default) enables POST /vsdc/demo/credit-notes, which issues a credit note
 *                      now, so "credit note after financing" can be shown live. Not part of the ZRA API.
 * @param options.today () => 'YYYY-MM-DD', the issue date of demo credit notes
 */
export function createApp({ data = {}, slowMs = 3000, demo = true, today = () => new Date().toISOString().slice(0, 10) } = {}) {
  const invoices = data.invoices ?? load('invoices.json');
  const creditNotes = [...(data.creditNotes ?? load('credit-notes.json'))];   // demo notes are added to this copy
  let nextDemoNote = 601;
  const taxpayers = data.taxpayers ?? load('taxpayers.json');

  const invoiceById = new Map(invoices.map((i) => [i.mark_id, i]));
  const taxpayerByTpin = new Map(taxpayers.map((t) => [t.tpin, t]));

  const toPublicInvoice = (invoice) => {
    const out = { ...invoice };
    for (const f of INTERNAL_FIELDS) delete out[f];
    out.supplier_name = taxpayerByTpin.get(invoice.supplier_tpin)?.name ?? null;
    out.buyer_name = taxpayerByTpin.get(invoice.buyer_tpin)?.name ?? null;
    return out;
  };

  const routes = [
    {
      pattern: /^\/vsdc\/invoices\/([^/]+)$/,
      handle: ([markId]) => {
        const invoice = invoiceById.get(markId);
        if (!invoice) return notFound('INVOICE_NOT_FOUND', `No Smart Invoice with Mark ID ${markId}`);
        if (invoice.signature_valid === false) {
          return error(422, 'SIGNATURE_INVALID', `Smart Invoice ${markId} failed the signature check`);
        }
        return ok(toPublicInvoice(invoice));
      },
    },
    {
      pattern: /^\/vsdc\/invoices\/([^/]+)\/credit-notes$/,
      handle: ([markId]) => {
        if (!invoiceById.has(markId)) return notFound('INVOICE_NOT_FOUND', `No Smart Invoice with Mark ID ${markId}`);
        return ok(creditNotes.filter((c) => c.original_mark_id === markId));
      },
    },
    {
      // Sign-up: "Kafue Demo Supplies Ltd — is this you?" and supplier/buyer role.
      pattern: /^\/vsdc\/taxpayers\/([^/]+)$/,
      handle: ([tpin]) => {
        const taxpayer = taxpayerByTpin.get(tpin);
        if (!taxpayer) return notFound('TAXPAYER_NOT_FOUND', `No taxpayer with TPIN ${tpin}`);
        const { name, role, compliant } = taxpayer;
        return ok({ tpin, name, role, compliant });
      },
    },
    {
      pattern: /^\/vsdc\/taxpayers\/([^/]+)\/compliance$/,
      handle: ([tpin]) => {
        const taxpayer = taxpayerByTpin.get(tpin);
        if (!taxpayer) return notFound('TAXPAYER_NOT_FOUND', `No taxpayer with TPIN ${tpin}`);
        return ok({ tpin, compliant: taxpayer.compliant });
      },
    },
    {
      pattern: /^\/health$/,
      handle: () => ok({ status: 'ok', service: 'vsdc', simulation: true }),
    },
  ];

  // DEMO ONLY (not ZRA): the supplier issues a credit note in ZRA now, e.g. after the invoice was
  // financed. The amounts are checked against the invoice; all notes together never exceed it.
  function issueCreditNote(body) {
    const problems = [];
    if (!body || typeof body !== 'object') return error(400, 'VALIDATION_FAILED', 'Invalid request: body must be a JSON object');
    const invoice = invoiceById.get(body.original_mark_id);
    if (!invoice) return notFound('INVOICE_NOT_FOUND', `No Smart Invoice with Mark ID ${body.original_mark_id}`);
    for (const field of ['net_amount', 'vat_amount']) {
      if (typeof body[field] !== 'string' || !AMOUNT.test(body[field])) problems.push(`${field} must be like "10000.00"`);
    }
    if (problems.length) return error(400, 'VALIDATION_FAILED', `Invalid request: ${problems.join('; ')}`);
    const net = cents(body.net_amount);
    const vat = cents(body.vat_amount);
    if (net + vat === 0n) return error(400, 'VALIDATION_FAILED', 'Invalid request: a credit note must credit something');
    const already = creditNotes.filter((c) => c.original_mark_id === invoice.mark_id);
    const sum = (field) => already.reduce((s, c) => s + cents(c[field]), 0n);
    if (sum('net_amount') + net > cents(invoice.net_amount) || sum('vat_amount') + vat > cents(invoice.vat_amount)) {
      return error(422, 'CREDIT_NOTE_EXCEEDS_INVOICE', `Credit notes would reverse more than invoice ${invoice.mark_id}`);
    }
    const note = {
      credit_note_id: `ZRA-CN-${String(nextDemoNote++).padStart(6, '0')}`,
      original_mark_id: invoice.mark_id,
      reason_code: typeof body.reason_code === 'string' ? body.reason_code : '02',
      net_amount: body.net_amount,
      vat_amount: body.vat_amount,
      issue_date: today(),
    };
    creditNotes.push(note);
    return { status: 201, body: note };
  }

  return async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/';

    // Lets the app and QA exercise pending and failed states (IR-A-006).
    const scenario = req.headers['x-mock-scenario'];
    if (scenario === 'unavailable') {
      return send(res, error(503, 'SERVICE_UNAVAILABLE', 'Simulated VSDC outage'));
    }
    if (scenario === 'slow') await new Promise((r) => setTimeout(r, slowMs));

    if (path === '/vsdc/demo/credit-notes') {
      if (!demo) return send(res, notFound('ROUTE_NOT_FOUND', `No route for ${path}`));
      if (req.method !== 'POST') return send(res, error(405, 'METHOD_NOT_ALLOWED', `${req.method} is not supported`));
      const body = await readJson(req);
      if (body === undefined) return send(res, error(400, 'VALIDATION_FAILED', 'Invalid request: body must be JSON'));
      return send(res, issueCreditNote(body));
    }

    for (const route of routes) {
      const match = path.match(route.pattern);
      if (!match) continue;
      if (req.method !== 'GET') return send(res, error(405, 'METHOD_NOT_ALLOWED', `${req.method} is not supported`));
      return send(res, route.handle(match.slice(1)));
    }
    return send(res, notFound('ROUTE_NOT_FOUND', `No route for ${path}`));
  };
}

const AMOUNT = /^\d{1,13}\.\d{2}$/;
const cents = (amount) => BigInt(amount.replace('.', ''));

/** The request body as JSON (at most 16 KB), or undefined if it isn't JSON. */
async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 16 * 1024) return undefined;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

const ok = (body) => ({ status: 200, body });
const error = (status, code, message) => ({ status, body: { error: { code, message } } });
const notFound = (code, message) => error(404, code, message);

function send(res, { status, body }) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    ...SIMULATION_HEADER,
  });
  res.end(JSON.stringify(body));
}
