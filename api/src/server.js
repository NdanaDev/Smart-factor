import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './lib/db.js';
import { buildServices, mountProtectedRoutes, mountPublicRoutes } from './routes/index.js';
import { scheduleDaily, scheduleEvery } from './jobs/scheduler.js';

const config = loadConfig();
const db = config.databaseUrl ? createDb({ connectionString: config.databaseUrl }) : null;
const services = buildServices({ db, config });

// Feature routes are registered in routes/index.js.
const app = createApp({
  config,
  db,
  mountPublic: (router) => mountPublicRoutes(router, { services, config }),
  mount: (router) => mountProtectedRoutes(router, { services }),
});

app.listen(config.port, () => {
  console.log(`Smart-Factor API on http://localhost:${config.port}/api/v1 (database ${db ? 'configured' : 'not configured'})`);
  if (config.devCodes) console.log('AUTH_DEV_CODES is on: sign-up codes are included in API responses (development only)');
});

// Scheduled jobs (docs/backend-design.md §5). Set JOBS_ENABLED=false to run them only by
// hand, e.g. npm run job -- credit-notes (see api/README.md, "Scheduled jobs").
if (services && config.jobs.enabled) {
  const { jobs } = services;
  const j = config.jobs;
  scheduleEvery({ name: 'lender-follow-up', everyMs: j.lenderFollowUpMinutes * 60_000, run: () => jobs.lenderFollowUp.run() });
  scheduleEvery({ name: 'payout-retry', everyMs: j.payoutRetryMinutes * 60_000, run: () => jobs.payoutRetry.run() });
  scheduleDaily({ name: 'overdue', at: j.overdueAt, run: () => jobs.overdue.run() });
  scheduleDaily({ name: 'credit-notes', at: j.creditNotesAt, run: () => jobs.creditNotes.run() });
  scheduleDaily({ name: 'audit-chain', at: j.auditChainAt, run: () => jobs.auditChain.run() });
  scheduleDaily({ name: 'vat-reminder', at: j.vatReminderAt, run: () => jobs.vatReminder.run() });
}
