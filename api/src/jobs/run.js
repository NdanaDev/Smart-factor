// Runs one job once and exits, e.g. for a demo or after an outage:
//   npm run job -- credit-notes   (or lender-follow-up, payout-retry, overdue, audit-chain)
import { loadConfig } from '../config.js';
import { createDb } from '../lib/db.js';
import { buildServices } from '../routes/index.js';

const name = process.argv[2];
const config = loadConfig();
if (!config.databaseUrl) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const db = createDb({ connectionString: config.databaseUrl });
const { jobs } = buildServices({ db, config });

const JOBS = {
  'credit-notes': jobs.creditNotes,
  'lender-follow-up': jobs.lenderFollowUp,
  'payout-retry': jobs.payoutRetry,
  overdue: jobs.overdue,
  'audit-chain': jobs.auditChain,
  'vat-reminder': jobs.vatReminder,
};
const job = JOBS[name];
if (!job) {
  console.error(`Unknown job "${name}". Known: ${Object.keys(JOBS).join(', ')}`);
  await db.close();
  process.exit(1);
}

try {
  console.log(JSON.stringify(await job.run(), null, 2));
} finally {
  await db.close();
}
