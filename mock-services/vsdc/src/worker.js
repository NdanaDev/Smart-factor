import { createApp } from './app.js';
import invoices from './data/invoices.json';
import creditNotes from './data/credit-notes.json';
import taxpayers from './data/taxpayers.json';

const handler = createApp({ data: { invoices, creditNotes, taxpayers } });

// Translates Cloudflare's request into the Node-style request/response the app expects.
async function toResponse(request) {
  const url = new URL(request.url);
  const req = {
    method: request.method,
    url: url.pathname + url.search,
    headers: Object.fromEntries(request.headers),
  };

  let status = 200;
  let headers = {};
  let body = '';

  const res = {
    writeHead(code, h) {
      status = code;
      headers = h;
    },
    end(chunk) {
      body = chunk ?? '';
    },
  };

  await handler(req, res);
  return new Response(body, { status, headers });
}

export default {
  fetch: toResponse,
};
