// SQL for review flags (database/migrations/006_flags.sql). Reading and
// resolving only: flags are raised by api/src/lib/flags.js.

const COLUMNS = `
  f.id, f.rule_code, f.status, f.assigned_role, f.invoice_id, f.financing_id, f.mark_id, f.details,
  f.outcome, f.notes, f.resolved_by, f.resolved_at, f.created_at, f.updated_at,
  i.invoice_number, sb.name AS supplier_name, sb.tpin AS supplier_tpin,
  to_char(f.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '|' || f.id AS cursor_key`;

const FROM = `
  FROM flags f
  LEFT JOIN invoices i ON i.id = f.invoice_id
  LEFT JOIN businesses sb ON sb.id = i.supplier_business_id`;

export function createFlagRepository({ db }) {
  const one = async (runner, text, params) => (await runner.query(text, params)).rows[0] ?? null;

  return {
    /** One page, newest first. Every filter is optional. */
    async list({ assignedRole = null, status = null, ruleCode = null, markId = null, limit, after = null }) {
      const params = [assignedRole, status, ruleCode, markId, limit + 1];
      let cursor = '';
      if (after) {
        params.push(after[0], after[1]);
        cursor = `AND (f.created_at, f.id) < (($6::timestamp AT TIME ZONE 'UTC'), $7::uuid)`;
      }
      return (await db.query(
        `SELECT ${COLUMNS} ${FROM}
          WHERE ($1::user_role IS NULL OR f.assigned_role = $1)
            AND ($2::flag_status IS NULL OR f.status = $2)
            AND ($3::text IS NULL OR f.rule_code = $3)
            AND ($4::text IS NULL OR f.mark_id = $4) ${cursor}
          ORDER BY f.created_at DESC, f.id DESC LIMIT $5`, params)).rows;
    },

    find: (id) => one(db, `SELECT ${COLUMNS} ${FROM} WHERE f.id = $1`, [id]),

    lock: (client, id) => one(client, 'SELECT id, rule_code, status, assigned_role, mark_id, invoice_id, financing_id FROM flags WHERE id = $1 FOR UPDATE', [id]),

    resolve: (client, id, { outcome, notes, resolvedBy }) =>
      client.query(
        `UPDATE flags SET status = 'resolved', outcome = $2, notes = $3, resolved_by = $4, resolved_at = now()
          WHERE id = $1`, [id, outcome, notes, resolvedBy]),
  };
}
