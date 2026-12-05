import { RulesError, toNgwee } from './money.js';

/**
 * Reads and checks the amounts on a verified invoice (docs/api-contract.md).
 * Returns them in ngwee. The invoice must come from the ZRA (mock) record,
 * never from what the user typed.
 */
export function readInvoiceAmounts(invoice) {
  if (!invoice || typeof invoice !== 'object') {
    throw new RulesError('INVALID_INVOICE', 'An invoice object is required');
  }
  const net = toNgwee(invoice.net_amount);
  const vat = toNgwee(invoice.vat_amount);
  const gross = toNgwee(invoice.gross_amount);

  if (net <= 0n) throw new RulesError('INVALID_INVOICE', 'net_amount must be greater than zero');
  if (vat < 0n) throw new RulesError('INVALID_INVOICE', 'vat_amount cannot be negative');
  if (net + vat !== gross) {
    throw new RulesError(
      'INVOICE_TOTAL_MISMATCH',
      `gross_amount ${invoice.gross_amount} is not net_amount ${invoice.net_amount} + vat_amount ${invoice.vat_amount}`,
    );
  }
  return { net, vat, gross };
}
