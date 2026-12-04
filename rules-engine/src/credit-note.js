import { RulesError, applyRate, toKwacha, toNgwee } from './money.js';
import { readInvoiceAmounts } from './invoice.js';

/**
 * Recalculates a financed invoice after one or more credit notes
 * (FR-H-003, FR-I-005, BR-08). Detect, don't block: the credit note stands,
 * the deal is frozen for review and the new exposure is reported.
 *
 * Example: invoice 60,000 + 9,600 financed at 80% / 2% (advance 48,000,
 * repayment 48,960). Credit note 10,000 + 1,600 leaves 50,000 + 8,000 = 58,000.
 * The buyer now owes 58,000 → lender 48,960, supplier 9,040. The advance is
 * 8,000 more than 80% of the new net, and 1,600 of the VAT set-aside is no
 * longer needed (released only through an approved process, FR-F-006).
 *
 * @param invoice     the verified invoice as originally financed
 * @param quote       the accepted output of quoteAdvance()
 * @param creditNotes credit notes from VSDC (`/vsdc/invoices/{mark_id}/credit-notes`)
 */
export function applyCreditNotes(invoice, quote, creditNotes) {
  const { net, vat } = readInvoiceAmounts(invoice);
  if (!Array.isArray(creditNotes)) {
    throw new RulesError('INVALID_CREDIT_NOTE', 'creditNotes must be a list');
  }

  let creditedNet = 0n;
  let creditedVat = 0n;
  for (const note of creditNotes) {
    if (note?.original_mark_id !== invoice.mark_id) {
      throw new RulesError(
        'CREDIT_NOTE_MISMATCH',
        `Credit note ${note?.credit_note_id} is for ${note?.original_mark_id}, not ${invoice.mark_id}`,
      );
    }
    const noteNet = toNgwee(note.net_amount);
    const noteVat = toNgwee(note.vat_amount);
    if (noteNet < 0n || noteVat < 0n) {
      throw new RulesError('INVALID_CREDIT_NOTE', `Credit note ${note.credit_note_id} has a negative amount`);
    }
    creditedNet += noteNet;
    creditedVat += noteVat;
  }

  const newNet = net - creditedNet;
  const newVat = vat - creditedVat;
  if (newNet < 0n || newVat < 0n) {
    throw new RulesError('CREDIT_NOTE_EXCEEDS_INVOICE', 'Credit notes reverse more than the invoice amount');
  }
  const newGross = newNet + newVat;

  const advance = toNgwee(quote?.advance_amount);
  const repayment = toNgwee(quote?.repayment_amount);
  const vatSetAside = toNgwee(quote?.vat_wallet_amount);
  const eligibleAdvance = applyRate(newNet, quote.advance_rate);

  const toLender = newGross < repayment ? newGross : repayment;
  const overAdvanced = advance > eligibleAdvance ? advance - eligibleAdvance : 0n;
  const vatExcess = vatSetAside > newVat ? vatSetAside - newVat : 0n;
  const changed = creditedNet > 0n || creditedVat > 0n;

  return {
    action: changed ? 'freeze_and_review' : 'none',
    credited_net_amount: toKwacha(creditedNet),
    credited_vat_amount: toKwacha(creditedVat),
    adjusted_net_amount: toKwacha(newNet),
    adjusted_vat_amount: toKwacha(newVat),
    adjusted_gross_amount: toKwacha(newGross),
    expected_to_lender: toKwacha(toLender),
    expected_to_supplier: toKwacha(newGross - toLender),
    lender_shortfall: toKwacha(repayment - toLender),
    over_advanced_amount: toKwacha(overAdvanced),
    vat_wallet_excess: toKwacha(vatExcess),
  };
}
