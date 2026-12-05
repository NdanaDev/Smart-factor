import { createVsdcClient } from '../../../buyer-verification/src/vsdc-client.js';
import { createMailer, createSms } from '../lib/messaging.js';
import { ApiError } from '../middleware/errors.js';
import { createAudit } from '../lib/audit.js';
import { createFlags } from '../lib/flags.js';
import { createCreditNoteJob } from '../jobs/credit-notes.js';
import { createLenderFollowUpJob } from '../jobs/lender-follow-up.js';
import { createPayoutRetryJob } from '../jobs/payout-retry.js';
import { createOverdueJob } from '../jobs/overdue.js';
import { createAuditChainJob } from '../jobs/audit-chain.js';
import { createJobRepository } from '../repositories/jobs.js';
import { createCreditNoteRepository } from '../repositories/credit-notes.js';
import { createAuthRepository } from '../repositories/auth.js';
import { createBusinessRepository } from '../repositories/businesses.js';
import { createInvoiceRepository } from '../repositories/invoices.js';
import { createFinancingRepository } from '../repositories/financing.js';
import { createLenderClient } from '../clients/lender.js';
import { createZamtelClient } from '../clients/zamtel.js';
import { createFinancingService } from '../services/financing.js';
import { financingRoutes, zamtelCallbackRoutes } from './financing.js';
import { createAuthService } from '../services/auth.js';
import { createBuyerService } from '../services/buyer.js';
import { createInvoiceService } from '../services/invoices.js';
import { createZraAdminService } from '../services/zra-admin.js';
import { createFlagService } from '../services/flags.js';
import { createFlagRepository } from '../repositories/flags.js';
import { flagRoutes } from './flags.js';
import { createOversightService } from '../services/oversight.js';
import { createOversightRepository } from '../repositories/oversight.js';
import { oversightRoutes } from './oversight.js';
import { createInsightService } from '../services/insights.js';
import { createInsightRepository } from '../repositories/insights.js';
import { insightRoutes } from './insights.js';
import { createNotifier } from '../lib/notify.js';
import { createNotificationService } from '../services/notifications.js';
import { createNotificationRepository } from '../repositories/notifications.js';
import { notificationRoutes } from './notifications.js';
import { createVatReminderJob } from '../jobs/vat-reminder.js';
import { createPayoutHoldService } from '../services/payout-holds.js';
import { createPayoutHoldRepository } from '../repositories/payout-holds.js';
import { payoutHoldRoutes } from './payout-holds.js';
import { createCreditNoteReviewService } from '../services/credit-note-reviews.js';
import { createCreditNoteReviewRepository } from '../repositories/credit-note-reviews.js';
import { creditNoteReviewRoutes } from './credit-note-reviews.js';
import { createWalletService } from '../services/wallets.js';
import { createWalletRepository } from '../repositories/wallets.js';
import { walletRoutes } from './wallets.js';
import { createZamtelAdminService } from '../services/zamtel-admin.js';
import { createZamtelAdminRepository } from '../repositories/zamtel-admin.js';
import { zamtelAdminRoutes } from './admin-zamtel.js';
import { createAuditLogService } from '../services/audit-log.js';
import { createAuditLogRepository } from '../repositories/audit-log.js';
import { auditRoutes } from './audit.js';
import { createAssistantService } from '../services/assistant.js';
import { assistantRoutes } from './assistant.js';
import { zraAdminRoutes } from './admin-zra.js';
import { authProtectedRoutes, authPublicRoutes } from './auth.js';
import { invoiceRoutes } from './invoices.js';

// Builds every feature's services once. Tests pass `overrides` (e.g. a fake mailer).
export function buildServices({ db, config, fetch = globalThis.fetch, overrides = {} }) {
  if (!db) return null;
  const vsdc = config.services.vsdc
    ? createVsdcClient({ baseUrl: config.services.vsdc, timeoutMs: config.serviceTimeoutMs, fetch })
    : null;
  const mailer = overrides.mailer ?? createMailer({ smtpUrl: config.messaging?.smtpUrl, from: config.messaging?.mailFrom });
  const sms = overrides.sms ?? createSms({ username: config.messaging?.atUsername, apiKey: config.messaging?.atApiKey, fetch });

  const auth = createAuthService({
    repo: createAuthRepository({ db }), vsdc, mailer, sms,
    jwtSecret: config.jwtSecret, devCodes: config.devCodes ?? false, settings: overrides.authSettings,
  });
  const invoiceRepo = createInvoiceRepository({ db });
  // Every audit event can notify the people it concerns, in the same transaction (lib/notify.js).
  const notifier = createNotifier();
  const audit = createAudit({ onEvent: notifier.fromEvent });
  // Fraud rules (FR-I-006) raise review flags for the ZRA-Admin when an invoice is verified.
  const invoices = createInvoiceService({ db, repo: invoiceRepo, audit, vsdc, flags: createFlags({ audit }), riskSettings: config.risk });
  // buyer.canFinance(markId) is Module 2's eligibility check for Module 3's quote.
  const buyer = createBuyerService({ db, repo: invoiceRepo, audit, invoices });
  // zraAdmin.assertCanRequestFinancing(businessId) is the TD-06 compliance check for Module 3.
  const zraAdmin = createZraAdminService({ db, repo: createBusinessRepository({ db }), audit, vsdc });
  // Module 3: financing, wallets, buyer payment and settlement (Ephraim).
  const timeoutMs = config.serviceTimeoutMs;
  const lender = overrides.lender ?? createLenderClient({ baseUrl: config.services.lender, timeoutMs, fetch });
  const zamtel = overrides.zamtel ?? createZamtelClient({ baseUrl: config.services.zamtel, timeoutMs, fetch });
  // The payout wallet (with its FR-I-008 hold), VAT payments and the supplier dashboard.
  const wallets = createWalletService({
    db, repo: createWalletRepository({ db }), audit, flags: createFlags({ audit }), auth, zamtel,
    payoutHoldDays: config.payoutHoldDays,
  });
  const financingRepo = createFinancingRepository({ db });
  const financing = createFinancingService({
    db, repo: financingRepo, audit, flags: createFlags({ audit }), buyer, zraAdmin, vsdc,
    lender, zamtel, callbackSecret: config.zamtelCallbackSecret, onOtherPayout: wallets.onVatPayout,
    paymentPendingMinutes: config.paymentPendingMinutes,
  });
  // Scheduled jobs share the same clients (docs/backend-design.md §5); server.js schedules them.
  const jobRepo = createJobRepository({ db });
  const j = config.jobs ?? {};
  const jobs = {
    creditNotes: createCreditNoteJob({ db, repo: createCreditNoteRepository({ db }), audit, flags: createFlags({ audit }), vsdc }),
    lenderFollowUp: createLenderFollowUpJob({ db, repo: jobRepo, audit, financing, lender, timeoutMinutes: j.lenderTimeoutMinutes }),
    payoutRetry: createPayoutRetryJob({
      db, repo: jobRepo, audit, flags: createFlags({ audit }), financing, zamtel, maxAttempts: j.maxPayoutAttempts,
    }),
    overdue: createOverdueJob({ db, repo: jobRepo, audit, flags: createFlags({ audit }) }),
    auditChain: createAuditChainJob({ db, repo: jobRepo, flags: createFlags({ audit }) }),
    vatReminder: createVatReminderJob({ db, notifier, reminderDay: config.jobs?.vatReminderDay }),
  };
  // Review flags for both admin dashboards (Kondwani). Raised through lib/flags.js.
  const flags = createFlagService({ db, repo: createFlagRepository({ db }), audit });
  // The Zamtel-Admin: lending queue, escrow, settlement retries and accounts (§3.4).
  const zamtelAdmin = createZamtelAdminService({ db, repo: createZamtelAdminRepository({ db }), audit, financing, zamtel, vsdc });
  // The audit log and its chain check for both admin dashboards (§3.5).
  const auditLog = createAuditLogService({ repo: createAuditLogRepository({ db }) });
  // The ZRA-Admin's oversight dashboard: totals and VAT per supplier (§3.5).
  const oversight = createOversightService({ repo: createOversightRepository({ db }) });
  // Business insights for suppliers and buyers: simple rules, estimates labelled (FR-K).
  const insights = createInsightService({ repo: createInsightRepository({ db }) });
  const notifications = createNotificationService({ repo: createNotificationRepository({ db }) });
  // Payout holds (FR-I-008): the Zamtel-Admin releases a held payout wallet and the waiting payouts go out.
  const payoutHolds = createPayoutHoldService({ db, repo: createPayoutHoldRepository({ db }), audit, financing, zamtel });
  // The ZRA-Admin's decision after a credit note on a financed invoice: unfreeze and settle (flows.md).
  const creditNoteReviews = createCreditNoteReviewService({
    db, repo: createCreditNoteReviewRepository({ db }), audit, financing, financingRepo,
  });
  // The Virtual Assistant: rule-based, reads only the caller's own records through the services above (FR-J).
  const assistant = createAssistantService({ insights, invoices, notifications });
  return { auth, invoices, buyer, zraAdmin, financing, jobs, flags, wallets, oversight, insights, creditNoteReviews, payoutHolds, auditLog, zamtelAdmin, notifications, assistant };
}

const noDatabase = (_req, _res, next) => next(new ApiError(503, 'DATABASE_UNAVAILABLE', 'The database is not configured'));

/** Routes that need no access token: sign-up and sign-in. */
export function mountPublicRoutes(router, { services, config }) {
  if (!services) return router.use(['/auth', '/callbacks'], noDatabase);
  router.use(authPublicRoutes({ auth: services.auth, jwtSecret: config.jwtSecret }));
  router.use(zamtelCallbackRoutes({ financing: services.financing }));
}

/** Every protected route's first path segment: without a database they all answer 503 (#24). */
export const PROTECTED_PATHS = Object.freeze([
  '/me', '/invoices', '/buyer', '/admin', '/financing', '/wallets', '/flags', '/vat', '/supplier',
  '/oversight', '/insights', '/notifications', '/audit', '/assistant',
]);

/** Routes behind the access token. */
export function mountProtectedRoutes(router, { services }) {
  if (!services) return router.use(PROTECTED_PATHS, noDatabase);
  router.use(authProtectedRoutes({ auth: services.auth }));
  router.use(invoiceRoutes({ invoices: services.invoices, buyer: services.buyer }));
  router.use(zraAdminRoutes({ zraAdmin: services.zraAdmin, creditNoteCheck: services.jobs.creditNotes }));
  router.use(financingRoutes({ financing: services.financing }));
  router.use(flagRoutes({ flags: services.flags }));
  router.use(walletRoutes({ wallets: services.wallets }));
  router.use(oversightRoutes({ oversight: services.oversight }));
  router.use(insightRoutes({ insights: services.insights }));
  router.use(notificationRoutes({ notifications: services.notifications }));
  router.use(zamtelAdminRoutes({ zamtelAdmin: services.zamtelAdmin }));
  router.use(auditRoutes({ auditLog: services.auditLog }));
  router.use(payoutHoldRoutes({ payoutHolds: services.payoutHolds }));
  router.use(creditNoteReviewRoutes({ creditNoteReviews: services.creditNoteReviews }));
  router.use(assistantRoutes({ assistant: services.assistant }));
}
