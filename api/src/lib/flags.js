// Review flags (database/migrations/006_flags.sql, Kondwani). A flag starts a
// review by the Zamtel-Admin or ZRA-Admin; it is never proof of fraud.
//
// One open flag per rule and invoice (#39): a second raise for the same rule on
// an invoice that already has an open flag merges into it instead of opening
// another. The merge adds any new credit note IDs to details.credit_notes and
// takes every other details key (e.g. impact) from the latest raise. Once the
// flag is resolved, the next raise opens a new one. Flags without an invoice
// never merge.
//
// Every raise is also written to the audit log in the same transaction:
// flag_raised when a flag opens, flag_updated when one is merged into.

const UPSERT = `
  INSERT INTO flags (rule_code, assigned_role, invoice_id, financing_id, mark_id, details)
  VALUES ($1, $2, $3, $4, $5, $6)
  ON CONFLICT (rule_code, invoice_id) WHERE status = 'open'
  DO UPDATE SET
    financing_id = coalesce(excluded.financing_id, flags.financing_id),
    details = flags.details || excluded.details || CASE
      WHEN flags.details ? 'credit_notes' OR excluded.details ? 'credit_notes' THEN jsonb_build_object('credit_notes', (
        SELECT coalesce(jsonb_agg(n.v ORDER BY n.o), '[]'::jsonb)
          FROM (SELECT v, min(o) AS o
                  FROM jsonb_array_elements(coalesce(flags.details -> 'credit_notes', '[]'::jsonb)
                                            || coalesce(excluded.details -> 'credit_notes', '[]'::jsonb)) WITH ORDINALITY AS t (v, o)
                 GROUP BY v) n))
      ELSE '{}'::jsonb END
  RETURNING id, financing_id, details, (xmax = 0) AS inserted`;

export function createFlags({ audit }) {
  return {
    /**
     * Opens a flag, or merges into the open one for the same rule and invoice.
     * @param client  a pg client inside the caller's transaction
     * @param flag    { rule_code, assigned_role, mark_id?, invoice_id?, financing_id?, details?, request_id? }
     * @returns       { id, merged }
     */
    async raise(client, { rule_code, assigned_role, mark_id = null, invoice_id = null, financing_id = null, details = {}, request_id = null }) {
      if (!rule_code || !assigned_role) throw new Error('flags.raise: rule_code and assigned_role are required');
      const { rows: [row] } = await client.query(UPSERT, [rule_code, assigned_role, invoice_id, financing_id, mark_id, details]);
      await audit.write(client, {
        event_type: row.inserted ? 'flag_raised' : 'flag_updated', mark_id, actor: 'system', request_id,
        payload: {
          flag_id: row.id, rule_code, assigned_role, status: 'open', invoice_id, financing_id: row.financing_id,
          details: row.details,
        },
      });
      return { id: row.id, merged: !row.inserted };
    },
  };
}
