// Money arithmetic for the Smart-Factor rules engine (module 3).
//
// Amounts travel between modules as decimal strings with exactly two decimal
// places, e.g. "116000.00" (docs/api-contract.md). Inside the engine every
// amount is a BigInt count of ngwee (K1 = 100 ngwee). Rates such as "0.80" or
// "0.025" are kept as exact fractions. No value is ever a floating-point
// number, so results are deterministic and totals always add up (BR-10).

/** Error with a stable UPPER_SNAKE_CASE code, matching the contract's error format. */
export class RulesError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RulesError';
    this.code = code;
  }
}

const AMOUNT_PATTERN = /^-?\d+\.\d{2}$/;
const RATE_PATTERN = /^\d+(\.\d{1,6})?$/;

/** "116000.00" -> 11600000n (ngwee). Rejects anything that is not exactly 2 decimal places. */
export function toNgwee(amount) {
  if (typeof amount !== 'string' || !AMOUNT_PATTERN.test(amount)) {
    throw new RulesError(
      'INVALID_AMOUNT',
      `Amount must be a decimal string with 2 decimal places, e.g. "116000.00"; got ${JSON.stringify(amount)}`,
    );
  }
  return BigInt(amount.replace('.', ''));
}

/** 11600000n (ngwee) -> "116000.00". */
export function toKwacha(ngwee) {
  assertNgwee(ngwee);
  const negative = ngwee < 0n;
  const abs = negative ? -ngwee : ngwee;
  const fraction = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${abs / 100n}.${fraction}`;
}

/**
 * Multiplies an amount in ngwee by a rate string ("0.80", "0.025") and rounds
 * to the nearest ngwee. Exact halves round away from zero (half-up).
 *
 * The rounding mode is a team decision not yet recorded in docs/api-contract.md.
 * If it changes, change it here only: no other file rounds.
 */
export function applyRate(ngwee, rate) {
  assertNgwee(ngwee);
  const { numerator, denominator } = parseRate(rate);
  return divideRoundHalfUp(ngwee * numerator, denominator);
}

/** "0.025" -> { numerator: 25n, denominator: 1000n }. Rates must be between 0 and 1, up to 6 decimals. */
function parseRate(rate) {
  if (typeof rate !== 'string' || !RATE_PATTERN.test(rate)) {
    throw new RulesError('INVALID_RATE', `Rate must be a decimal string such as "0.80"; got ${JSON.stringify(rate)}`);
  }
  const [whole, fraction = ''] = rate.split('.');
  const numerator = BigInt(whole + fraction);
  const denominator = 10n ** BigInt(fraction.length);
  if (numerator > denominator) {
    throw new RulesError('INVALID_RATE', `Rate must be between 0 and 1; got ${rate}`);
  }
  return { numerator, denominator };
}

function divideRoundHalfUp(value, divisor) {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const rounded = (abs * 2n + divisor) / (2n * divisor);
  return negative ? -rounded : rounded;
}

function assertNgwee(value) {
  if (typeof value !== 'bigint') {
    throw new RulesError('INVALID_AMOUNT', `Expected an amount in ngwee as a BigInt; got ${typeof value}`);
  }
}
