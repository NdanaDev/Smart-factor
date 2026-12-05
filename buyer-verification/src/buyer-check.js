// FR-B-003: the buyer account approving an invoice must belong to the buyer TPIN on the invoice.
//
// The account comes from module 1 (FR-B-002 links each user to an approved business and its TPIN).
// The buyer TPIN comes from the verified ZRA record, never from what the supplier typed.
// Run this before any buyer action: review, delivery confirmation, dispute or commitment.

export const BUYER_CHECK = 'buyer_tpin';

const TPIN = /^\d{10}$/;

export function checkBuyerTpin({ markId, account, store }) {
  const tpin = typeof account?.business_tpin === 'string' ? account.business_tpin.trim() : null;
  if (!account?.user_id || !tpin || !TPIN.test(tpin)) {
    return fail('INVALID_INPUT', 'The signed-in account has no valid business TPIN', null);
  }

  // Only a verified record is trusted. A pending or failed invoice cannot be approved by anyone.
  const record = store.verifiedRecord(markId);
  if (!record?.invoice?.buyer_tpin) {
    return fail('INVOICE_NOT_VERIFIED', 'This invoice has not been verified with ZRA', null);
  }

  const source = { verification_id: record.verification_id, user_id: account.user_id, account_tpin: tpin };
  // Neither message names the real buyer: the account may belong to another business (NFR-A-004).
  if (tpin !== record.invoice.buyer_tpin) {
    return fail('BUYER_TPIN_MISMATCH', 'Your business is not the buyer on this invoice', source);
  }
  return { name: BUYER_CHECK, passed: true, code: null, message: null, source };
}

const fail = (code, message, source) => ({ name: BUYER_CHECK, passed: false, code, message, source });
