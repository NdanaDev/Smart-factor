import { createServer } from 'node:http';
import { createApp } from './app.js';

const port = Number(process.env.PORT ?? 4003);
const secret = process.env.ZAMTEL_CALLBACK_SECRET;
if (!secret) {
  console.error('Set ZAMTEL_CALLBACK_SECRET (the same value as in api/.env) to sign callbacks.');
  process.exit(1);
}

const app = createApp({
  secret,
  callbackUrl: process.env.ZAMTEL_CALLBACK_URL ?? 'http://localhost:4000/api/v1/callbacks/zamtel',
  processMs: Number(process.env.ZAMTEL_PROCESS_MS ?? 1000),
});

createServer(app).listen(port, () => {
  console.log(`Mock Zamtel Money (SIMULATION) listening on http://localhost:${port}`);
});
