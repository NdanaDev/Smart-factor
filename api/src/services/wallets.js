import { toKwacha, toNgwee } from '../../../rules-engine/src/index.js';
import { normalizePhone } from '../lib/secrets.js';
import { ApiError } from '../middleware/errors.js';

// The supplier's wallets after Day 1 (docs/backend-design.md §3.2):
//
//   PUT  /wallets/payout   change the payout (operating) wallet, after a step-up code.
//                          Close to a settlement the wallet is held (FR-I-008): no
//                          payout goes to it until the Zamtel-Admin releases the hold,
//                          and a WALLET_CHANGED_BEFORE_SETTLEMENT flag says why.
//   POST /vat/payments     pay VAT from the restricted VAT wallet (FR-F-003), through a
//                          Zamtel payout to the ZRA tax account (SIMULATION). The
//                          payout.completed callback writes the ledger line.
//   GET  /supplier/dashboard
//
// Calls to Zamtel happen outside transactions and never assume success (rule 4);
// a repeated callback or Idempotency-Key changes nothing (rule 5).

export const ZRA_TAX_ACCOUNT = 'ZRA-VAT-001';
export const DEFAULT_PAYOUT_HOLD_DAYS = 14;
const VAT_KEY = /^vat:([0-9a-f-]{36})$/;

const kw = (ngwee) => toKwacha(BigInt(ngwee));

export function createWalletService({ db, repo, audit, flags, auth, zamtel, payoutHoldDays = DEFAULT_PAYOUT_HOLD_DAYS }) {
  function needBusiness(user) {
    if (!user.businessId) throw new ApiError(403, 'NO_BUSINESS', 'This account has no business yet');
  }

  // ------------------------------------------------------ payout wallet

  async function changePayoutWallet(user, { wallet_number, otp }, requestId) {
    needBusiness(user);
    const phone = normalizePhone(wallet_number);
    if (!phone) throw new ApiError(400, 'VALIDATION_FAILED', 'Enter a Zamtel Money number, like 0957123456');
    const ref = `ZM-WAL-${phone.slice(1)}`;
    // Step-up first: a wrong code changes nothing.
    await auth.checkStepUpCode(user.id, otp);

    return db.withTransaction(async (client) => {
      const current = await repo.wallet(client, user.businessId, 'supplier_operating', true);
      if (current?.provider_wallet_ref === ref) {
        throw new ApiError(409, 'SAME_WALLET', 'That is already your payout wallet');
      }
      const owner = await repo.walletByRef(client, ref);
      if (owner) throw new ApiError(409, 'WALLET_IN_USE', 'That wallet is already registered to another account');

      const open = await repo.openFinancings(client, user.businessId, payoutHoldDays);
      const near = open.filter((f) => f.near);
      // A wallet that is already held stays held: only the Zamtel-Admin releases it.
      const held = near.length > 0 || current?.status === 'held';
      const status = held ? 'held' : 'active';
      const wallet = current
        ? await repo.changePayoutWallet(client, current.id, { ref, status })
        : await repo.createWallet(client, { businessId: user.businessId, kind: 'supplier_operating', ref, status });

      await audit.write(client, {
        event_type: 'payout_wallet_changed', mark_id: null, actor: user.id, request_id: requestId,
        payload: { wallet_id: wallet.id, from: current?.provider_wallet_ref ?? null, to: ref, step_up: 'sms_code', held },
      });
      if (held) {
        // The flag sits on the nearest financing, so further changes merge into the same open flag.
        const first = near[0] ?? open[0];
        await flags.raise(client, {
          rule_code: 'WALLET_CHANGED_BEFORE_SETTLEMENT', assigned_role: 'zamtel_admin',
          mark_id: first?.mark_id ?? null, invoice_id: first?.invoice_id ?? null, financing_id: first?.id ?? null,
          request_id: requestId,
          details: {
            wallet_id: wallet.id, from: current?.provider_wallet_ref ?? null, to: ref,
            financings: (near.length ? near : open).map((f) => ({ mark_id: f.mark_id, state: f.state, due_date: f.due_date })),
            hold_days: payoutHoldDays, simulated: true,
          },
        });
      }
      return {
        wallet: wallet.provider_wallet_ref,
        status: wallet.status,
        payout_hold: held,
        message: held
          ? 'Your payout wallet is changed. Payouts are held until Zamtel confirms the change, because a payment is due soon'
          : 'Your payout wallet is changed',
        simulated: true,
      };
    });
  }

  // -------------------------------------------------------- VAT payments

  const paymentView = (p) => ({
    payment_id: p.id, amount: kw(p.amount_ngwee), status: p.status, reference: p.provider_ref ?? null,
    reason: p.reason ?? null, simulated: true,
  });

  async function sendVatPayout(payment, walletRef) {
    return zamtel.payout({
      idempotency_key: `vat:${payment.id}`, source_account: walletRef, destination_wallet: ZRA_TAX_ACCOUNT,
      amount: kw(payment.amount_ngwee), purpose: 'vat_payment',
    });
  }

  async function payVat(user, { amount }, idempotencyKey, requestId) {
    needBusiness(user);
    if (!idempotencyKey) throw new ApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header with every payment');
    let amountNgwee;
    try {
      amountNgwee = toNgwee(amount);
    } catch {
      throw new ApiError(400, 'VALIDATION_FAILED', 'amount must be like "16000.00"');
    }
    if (amountNgwee <= 0n) throw new ApiError(400, 'VALIDATION_FAILED', 'amount must be above zero');

    const { payment, walletRef, send } = await db.withTransaction(async (client) => {
      // The wallet row lock makes two payments at once take turns at the balance check.
      const wallet = await repo.wallet(client, user.businessId, 'supplier_vat', true);
      if (!wallet) throw new ApiError(422, 'INSUFFICIENT_VAT_BALANCE', 'Your VAT wallet is empty');

      const existing = await repo.vatPaymentByKey(client, user.businessId, idempotencyKey);
      if (existing) {
        if (BigInt(existing.amount_ngwee) !== amountNgwee) {
          throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was already used for a different amount');
        }
        // A failed payment retried with the same key is tried again; anything else is returned as it is.
        if (existing.status === 'failed') {
          await checkFunds(client, wallet, amountNgwee);
          await repo.retryVatPayment(client, existing.id);
          await audit.write(client, {
            event_type: 'vat_payment_retried', mark_id: null, actor: user.id, request_id: requestId,
            payload: { payment_id: existing.id, amount: kw(existing.amount_ngwee) },
          });
          return { payment: { ...existing, status: 'pending', reason: null }, walletRef: wallet.provider_wallet_ref, send: true };
        }
        return { payment: existing, walletRef: wallet.provider_wallet_ref, send: existing.status === 'pending' };
      }

      await checkFunds(client, wallet, amountNgwee);
      const created = await repo.insertVatPayment(client, {
        businessId: user.businessId, walletId: wallet.id, userId: user.id, amountNgwee: amountNgwee.toString(), key: idempotencyKey,
      });
      await audit.write(client, {
        event_type: 'vat_payment_requested', mark_id: null, actor: user.id, request_id: requestId,
        payload: { payment_id: created.id, amount: kw(created.amount_ngwee), wallet: wallet.provider_wallet_ref, to: ZRA_TAX_ACCOUNT },
      });
      return { payment: created, walletRef: wallet.provider_wallet_ref, send: true };
    });

    if (send) {
      // Repeats are safe: Zamtel never moves money twice for one key.
      const res = await sendVatPayout(payment, walletRef);
      if (!res.ok) {
        if (res.error.retryable) {
          throw new ApiError(503, 'ZAMTEL_UNAVAILABLE', 'Zamtel is not answering. Try again with the same Idempotency-Key; you will not pay twice');
        }
        await db.withTransaction(async (client) => {
          const p = await repo.vatPayment(client, payment.id, true);
          if (p.status !== 'pending') return;
          await repo.failVatPayment(client, p.id, res.error.code);
          await audit.write(client, {
            event_type: 'vat_payment_failed', mark_id: null, actor: 'system', request_id: requestId,
            payload: { payment_id: p.id, reason: res.error.code },
          });
        });
        throw new ApiError(422, res.error.code, res.error.message);
      }
    }
    return paymentView(payment);
  }

  async function checkFunds(client, wallet, amountNgwee) {
    const available = BigInt(wallet.balance_ngwee) - (await repo.pendingVatNgwee(client, wallet.id));
    if (amountNgwee > available) {
      throw new ApiError(422, 'INSUFFICIENT_VAT_BALANCE', `Your VAT wallet has ${toKwacha(available < 0n ? 0n : available)} available`, {
        available: toKwacha(available < 0n ? 0n : available),
      });
    }
  }

  /** Zamtel's payout callback for a VAT payment. Returns null when the key isn't a VAT payment. */
  async function onVatPayout(event) {
    const match = VAT_KEY.exec(String(event.idempotency_key ?? ''));
    if (!match) return null;
    return db.withTransaction(async (client) => {
      const p = await repo.vatPayment(client, match[1], true);
      if (!p) throw new ApiError(422, 'UNKNOWN_REFERENCE', `No VAT payment ${match[1]}`);
      if (p.status === 'completed') return { duplicate: true };

      if (event.event === 'payout.failed') {
        if (p.status !== 'pending') return { duplicate: true };
        await repo.failVatPayment(client, p.id, event.reason ?? 'PAYOUT_FAILED');
        await audit.write(client, {
          event_type: 'vat_payment_failed', mark_id: null, actor: 'system',
          payload: { payment_id: p.id, reason: event.reason ?? null, provider_ref: event.provider_ref },
        });
        return { duplicate: false };
      }

      if (toNgwee(event.amount) !== BigInt(p.amount_ngwee)) {
        throw new ApiError(422, 'AMOUNT_MISMATCH', `Zamtel paid ${event.amount}, expected ${kw(p.amount_ngwee)}`);
      }
      if (p.status === 'failed') await repo.retryVatPayment(client, p.id);   // Zamtel retried it and it went through
      await repo.vatDebit(client, { walletId: p.wallet_id, amountNgwee: p.amount_ngwee, providerRef: event.provider_ref });
      await repo.completeVatPayment(client, p.id, event.provider_ref);
      await audit.write(client, {
        event_type: 'vat_paid', mark_id: null, actor: 'system',
        payload: { payment_id: p.id, amount: kw(p.amount_ngwee), to: ZRA_TAX_ACCOUNT, provider_ref: event.provider_ref, simulated: true },
      });
      return { duplicate: false };
    });
  }

  // ------------------------------------------------------------ dashboard

  async function dashboard(user) {
    needBusiness(user);
    const [operating, vat, counts, next] = await Promise.all([
      repo.wallet(db, user.businessId, 'supplier_operating'),
      repo.wallet(db, user.businessId, 'supplier_vat'),
      repo.invoiceCounts(user.businessId),
      repo.nextPayment(user.businessId),
    ]);
    const vatPending = vat ? await repo.pendingVatNgwee(db, vat.id) : 0n;
    const n = (...statuses) => statuses.reduce((sum, s) => sum + (counts[s] ?? 0), 0);
    return {
      operating_balance: operating ? kw(operating.balance_ngwee) : '0.00',
      vat_balance: vat ? kw(vat.balance_ngwee) : '0.00',
      vat_pending: toKwacha(vatPending),
      payout_hold: operating?.status === 'held',
      invoices: {
        verified: n('verified', 'buyer_confirmed', 'financed', 'frozen', 'overdue', 'settled'),
        awaiting_buyer: n('verified'),
        financed: n('financed', 'frozen'),
        overdue: n('overdue'),
        disputed: n('disputed'),
        settled: n('settled'),
      },
      next_payment: next
        ? { mark_id: next.mark_id, amount: kw(next.owed_ngwee), due_date: next.due_date, buyer_name: next.buyer_name, financed: next.status !== 'buyer_confirmed' }
        : null,
      simulated: true,
    };
  }

  return {
    /** POST /wallets/payout/code: the step-up SMS code for a wallet change. */
    sendPayoutCode: async (user) => {
      needBusiness(user);
      return auth.sendStepUpCode(user.id);
    },
    changePayoutWallet,
    payVat,
    onVatPayout,
    dashboard,
    vatPayments: async (user) => {
      needBusiness(user);
      return { items: (await repo.recentVatPayments(user.businessId)).map(paymentView) };
    },
  };
}
