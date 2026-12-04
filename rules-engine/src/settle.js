import { RulesError, toKwacha, toNgwee } from './money.js';
import { readInvoiceAmounts } from './invoice.js';

/**
 * Splits the buyer's payment between the lender and the supplier
 * (FR-G-002, FR-G-003, FR-G-008).
 *
 * The lender is repaid first; the supplier gets the rest. Worked example:
 * buyer pays 116,000 → lender 81,600, supplier 34,400.
 *
 * `receivedAmount` is the TOTAL the buyer has paid so far, not one instalment.
 * The result is the cumulative split, so the same payment notification
 * processed twice gives the same answer instead of paying out twice. The
 * caller pays only the difference from what it has already sent.
 *
 * Lender-first on part payments is a prototype assumption until DEC-03
 * (recourse) is decided. An overpayment is refused, not split: the extra
 * money is never paid out automatically.
 *
 * @param invoice the verified invoice
 * @param quote   the accepted output of quoteAdvance()
 * @param receivedAmount total paid by the buyer so far; defaults to the full invoice
 */
export function settle(invoice, quote, receivedAmount = invoice?.gross_amount) {
  const { gross } = readInvoiceAmounts(invoice);
  const repayment = toNgwee(quote?.repayment_amount);
  const received = toNgwee(receivedAmount);

  if (received < 0n) throw new RulesError('INVALID_PAYMENT', 'Received amount cannot be negative');
  if (received > gross) {
    throw new RulesError(
      'OVERPAYMENT',
      `Received ${toKwacha(received)} is more than the invoice total ${toKwacha(gross)}`,
    );
  }

  const toLender = received < repayment ? received : repayment;
  const toSupplier = received - toLender;

  return {
    received_amount: toKwacha(received),
    to_lender: toKwacha(toLender),
    to_supplier: toKwacha(toSupplier),
    lender_outstanding: toKwacha(repayment - toLender),
    buyer_outstanding: toKwacha(gross - received),
    fully_paid: received === gross,
  };
}
