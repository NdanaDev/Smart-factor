// Reads settings from the environment. Real values live in api/.env on each
// developer's machine (never committed); .env.example lists the names.

const MIN_SECRET_LENGTH = 32;

export function loadConfig(env = process.env) {
  const jwtSecret = env.JWT_SECRET;
  if (!jwtSecret || jwtSecret.length < MIN_SECRET_LENGTH) {
    throw new Error(`JWT_SECRET must be set and at least ${MIN_SECRET_LENGTH} characters`);
  }
  const production = env.NODE_ENV === 'production';
  // Puts sign-up codes in API responses so screens can be tested without email or SMS.
  const devCodes = env.AUTH_DEV_CODES === 'true';
  if (devCodes && production) throw new Error('AUTH_DEV_CODES must not be true in production');
  // An admin's emailed code is the only proof they own a seeded admin account. With this on (and AUTH_DEV_CODES on),
  // the code is also returned in the response, which removes that proof. Local demos only.
  const devAdminCodes = devCodes && env.AUTH_DEV_ADMIN_CODES === 'true';
  if (env.AUTH_DEV_ADMIN_CODES === 'true' && !devCodes) throw new Error('AUTH_DEV_ADMIN_CODES needs AUTH_DEV_CODES=true');

  return Object.freeze({
    port: toPort(env.PORT, 4000),
    databaseUrl: env.DATABASE_URL || null,
    jwtSecret,
    services: Object.freeze({
      vsdc: env.VSDC_URL || null,
      lender: env.LENDER_URL || null,
      zamtel: env.ZAMTEL_URL || null,
    }),
    serviceTimeoutMs: toPositiveInt(env.SERVICE_TIMEOUT_MS, 5000),
    // Browser origins allowed to call the API (web screens). Local dev servers are allowed outside production.
    cors: Object.freeze({
      origins: Object.freeze(toOrigins(env.CORS_ORIGINS)),
      allowLocal: !production,
    }),
    // Checks the signature on Zamtel callbacks. Without it, callbacks are refused.
    zamtelCallbackSecret: env.ZAMTEL_CALLBACK_SECRET || null,
    // FR-I-006: an invoice is flagged for review when it is far above the supplier's usual invoices.
    risk: Object.freeze({
      unusualMultiplier: toPositiveInt(env.UNUSUAL_VALUE_MULTIPLIER, 3),
      unusualMinHistory: toPositiveInt(env.UNUSUAL_VALUE_MIN_HISTORY, 3),
      unusualFirstLimit: toAmount(env.UNUSUAL_VALUE_FIRST_LIMIT, '500000.00'),
    }),
    // FR-I-008: a payout wallet changed this many days or fewer before a due date is held.
    payoutHoldDays: toPositiveInt(env.PAYOUT_HOLD_DAYS, 14),
    // A buyer payment Zamtel hasn't confirmed within this many minutes no longer blocks another one.
    paymentPendingMinutes: toPositiveInt(env.PAYMENT_PENDING_MINUTES, 10),
    production,
    messaging: Object.freeze({
      smtpUrl: env.SMTP_URL || null,
      mailFrom: env.MAIL_FROM || 'Smart-Factor <no-reply@smart-factor.test>',
      atUsername: env.AT_USERNAME || null,
      atApiKey: env.AT_API_KEY || null,
    }),
    devCodes,
    devAdminCodes,
    // Scheduled jobs (docs/backend-design.md §5). Times are server local time.
    jobs: Object.freeze({
      enabled: env.JOBS_ENABLED !== 'false',
      creditNotesAt: env.CREDIT_NOTE_CHECK_AT || '06:30',
      overdueAt: env.OVERDUE_CHECK_AT || '06:00',
      auditChainAt: env.AUDIT_CHAIN_CHECK_AT || '06:45',
      lenderFollowUpMinutes: toPositiveInt(env.LENDER_FOLLOW_UP_MINUTES, 5),
      // A request the lender never answers ends as failed after this long (flows.md flow 5).
      lenderTimeoutMinutes: toPositiveInt(env.LENDER_TIMEOUT_MINUTES, 10),
      payoutRetryMinutes: toPositiveInt(env.PAYOUT_RETRY_MINUTES, 5),
      maxPayoutAttempts: toPositiveInt(env.MAX_PAYOUT_ATTEMPTS, 5),
      // The VAT reminder runs daily at this time and sends on VAT_REMINDER_DAY (the 15th: VAT is due by the 18th).
      vatReminderAt: env.VAT_REMINDER_AT || '08:00',
      vatReminderDay: toPositiveInt(env.VAT_REMINDER_DAY, 15),
    }),
  });
}

function toPort(value, fallback) {
  if (value === undefined || value === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`PORT must be 1-65535, got ${value}`);
  return port;
}

function toOrigins(value) {
  if (!value) return [];
  return value.split(',').map((s) => s.trim()).filter(Boolean).map((origin) => {
    let parsed;
    try { parsed = new URL(origin); } catch { parsed = null; }
    if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.origin !== origin) {
      throw new Error(`CORS_ORIGINS entries must be origins like https://admin.example.com, got ${origin}`);
    }
    return origin;
  });
}

function toAmount(value, fallback) {
  if (value === undefined || value === '') return fallback;
  if (!/^\d{1,13}\.\d{2}$/.test(value)) throw new Error(`Expected an amount like 500000.00, got ${value}`);
  return value;
}

function toPositiveInt(value, fallback) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`Expected a positive integer, got ${value}`);
  return n;
}
