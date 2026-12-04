import { createServer } from 'node:http';
import { createApp } from './app.js';

const port = Number(process.env.PORT ?? 4002);
const referralMs = Number(process.env.LENDER_REFERRAL_MS ?? 120_000);

createServer(createApp({ referralMs })).listen(port, () => {
  console.log(`Mock licensed lender (SIMULATION) listening on http://localhost:${port}`);
});
