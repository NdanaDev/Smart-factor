// SQL for the ZRA-Admin's view of businesses (001_auth.sql). The only code
// that changes a business's TPIN or compliance status.

const COLUMNS = `
  b.id, b.tpin, b.name, b.tpin_status, b.compliance_status, b.created_at, b.updated_at,
  (SELECT array_agg(DISTINCT u.role::text ORDER BY u.role::text) FROM users u WHERE u.business_id = b.id) AS roles,
  to_char(b.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '|' || b.id AS cursor_key`;

export function createBusinessRepository({ db }) {
  const one = async (runner, text, params) => (await runner.query(text, params)).rows[0] ?? null;

  return {
    /** One page, newest first. Filters are optional. */
    async list({ tpinStatus = null, complianceStatus = null, limit, after = null }) {
      const params = [tpinStatus, complianceStatus, limit + 1];
      let cursor = '';
      if (after) {
        params.push(after[0], after[1]);
        cursor = `AND (b.created_at, b.id) < (($4::timestamp AT TIME ZONE 'UTC'), $5::uuid)`;
      }
      return (await db.query(
        `SELECT ${COLUMNS} FROM businesses b
          WHERE ($1::tpin_status IS NULL OR b.tpin_status = $1)
            AND ($2::compliance_status IS NULL OR b.compliance_status = $2) ${cursor}
          ORDER BY b.created_at DESC, b.id DESC LIMIT $3`, params)).rows;
    },

    find: (id) => one(db, `SELECT ${COLUMNS} FROM businesses b WHERE b.id = $1`, [id]),

    lock: (client, id) =>
      one(client, 'SELECT id, tpin, tpin_status, compliance_status FROM businesses WHERE id = $1 FOR UPDATE', [id]),

    setStatus: (client, id, { tpinStatus, complianceStatus }) =>
      client.query('UPDATE businesses SET tpin_status = $2, compliance_status = $3 WHERE id = $1', [id, tpinStatus, complianceStatus]),

    compliance: (id) => one(db, 'SELECT tpin_status, compliance_status FROM businesses WHERE id = $1', [id]),
  };
}
