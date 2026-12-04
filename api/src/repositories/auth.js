// SQL for sign-up and sign-in, on the 001_auth tables (users, otp_codes,
// sessions, businesses). The only code that touches them.

const USER_COLUMNS = `id, role, business_id, email, phone, email_verified_at, phone_verified_at,
  pin_hash, status, failed_pin_attempts, locked_until`;

export function createAuthRepository({ db }) {
  const one = async (text, params) => (await db.query(text, params)).rows[0] ?? null;

  return {
    findUserById: (id) => one(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [id]),
    findUserByEmail: (email) => one(`SELECT ${USER_COLUMNS} FROM users WHERE email = $1`, [email]),
    findUserByPhone: (phone) => one(`SELECT ${USER_COLUMNS} FROM users WHERE phone = $1`, [phone]),

    createPendingUser: ({ role, email }) =>
      one(`INSERT INTO users (role, email) VALUES ($1, $2) RETURNING ${USER_COLUMNS}`, [role, email]),

    // A pending supplier or buyer may change their mind about the role before choosing a business.
    setPendingRole: (id, role) =>
      db.query(`UPDATE users SET role = $2 WHERE id = $1 AND status = 'pending' AND business_id IS NULL
                  AND role IN ('supplier', 'buyer')`, [id, role]),

    createCode: ({ userId, channel, purpose, destination, codeHash, ttlSeconds }) =>
      db.query(
        `INSERT INTO otp_codes (user_id, channel, purpose, destination, code_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))`,
        [userId, channel, purpose, destination, codeHash, ttlSeconds],
      ),

    /** The newest unused code for this user, channel and purpose, with its age and whether it has expired. */
    latestCode: (userId, channel, purpose) =>
      one(
        `SELECT id, destination, code_hash, attempts, expires_at <= now() AS expired,
                extract(epoch FROM now() - created_at) AS age_seconds
           FROM otp_codes
          WHERE user_id = $1 AND channel = $2 AND purpose = $3 AND consumed_at IS NULL
          ORDER BY created_at DESC LIMIT 1`,
        [userId, channel, purpose],
      ),

    bumpCodeAttempts: async (codeId) =>
      (await one('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts', [codeId])).attempts,

    consumeCode: (codeId) => db.query('UPDATE otp_codes SET consumed_at = now() WHERE id = $1', [codeId]),

    markEmailVerified: (id) => db.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [id]),

    setPhoneVerified: (id, phone) =>
      db.query('UPDATE users SET phone = $2, phone_verified_at = now() WHERE id = $1', [id, phone]),

    findBusinessByTpin: (tpin) =>
      one('SELECT id, tpin, name, tpin_status, compliance_status FROM businesses WHERE tpin = $1', [tpin]),

    /**
     * Self sign-up's TPIN step: creates the business if it isn't there yet and attaches the user,
     * unless someone already holds it. Another user attached to it holds it when they are active or
     * suspended, were added by the Zamtel-Admin (account_created), or are mid sign-up (attached less
     * than `signupWindowSeconds` ago). Anyone else attached is an abandoned sign-up and is detached,
     * so they can't come back later as a second owner. The business row is locked, so two people
     * racing for one TPIN can't both get it.
     * @returns { business, held }
     */
    claimBusiness: ({ userId, tpin, name, tpinStatus, complianceStatus, signupWindowSeconds }) =>
      db.withTransaction(async (client) => {
        await client.query(
          `INSERT INTO businesses (tpin, name, tpin_status, compliance_status) VALUES ($1, $2, $3, $4)
           ON CONFLICT (tpin) DO NOTHING`,
          [tpin, name, tpinStatus, complianceStatus],
        );
        const { rows: [business] } = await client.query(
          'SELECT id, tpin, name, tpin_status, compliance_status FROM businesses WHERE tpin = $1 FOR UPDATE', [tpin]);
        const { rows: others } = await client.query(
          `SELECT u.id,
                  u.status <> 'pending'
                  OR u.updated_at > now() - make_interval(secs => $3)
                  OR EXISTS (SELECT 1 FROM audit_events e
                              WHERE e.event_type = 'account_created' AND e.payload ->> 'user_id' = u.id::text) AS holds
             FROM users u
            WHERE u.business_id = $1 AND u.id <> $2`,
          [business.id, userId, signupWindowSeconds],
        );
        if (others.some((o) => o.holds)) return { business, held: true };
        if (others.length) {
          await client.query('UPDATE users SET business_id = NULL WHERE id = ANY($1::uuid[])', [others.map((o) => o.id)]);
        }
        await client.query('UPDATE users SET business_id = $2 WHERE id = $1', [userId, business.id]);
        return { business, held: false };
      }),

    activateWithPin: (id, pinHash) =>
      db.query("UPDATE users SET pin_hash = $2, status = 'active', failed_pin_attempts = 0, locked_until = NULL WHERE id = $1", [id, pinHash]),

    /** Counts a wrong PIN; at `lockAfter` the account locks for `lockMinutes` and the count restarts. */
    recordWrongPin: (id, lockAfter, lockMinutes) =>
      one(
        `UPDATE users SET
            failed_pin_attempts = CASE WHEN failed_pin_attempts + 1 >= $2 THEN 0 ELSE failed_pin_attempts + 1 END,
            locked_until = CASE WHEN failed_pin_attempts + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
          WHERE id = $1
          RETURNING failed_pin_attempts, locked_until`,
        [id, lockAfter, lockMinutes],
      ),

    clearWrongPins: (id) => db.query('UPDATE users SET failed_pin_attempts = 0, locked_until = NULL WHERE id = $1', [id]),

    createSession: ({ userId, tokenHash, ttlDays, userAgent }) =>
      db.query(
        `INSERT INTO sessions (user_id, refresh_token_hash, expires_at, user_agent)
         VALUES ($1, $2, now() + make_interval(days => $3), $4)`,
        [userId, tokenHash, ttlDays, userAgent ?? null],
      ),

    findSession: (tokenHash) =>
      one(
        `SELECT id, user_id, revoked_at, expires_at <= now() AS expired FROM sessions WHERE refresh_token_hash = $1`,
        [tokenHash],
      ),

    revokeSession: (id) => db.query('UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [id]),

    revokeAllSessions: (userId) =>
      db.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]),

    /** The signed-in user and their business, for GET /me and token replies. */
    profile: (userId) =>
      one(
        `SELECT u.id, u.role, u.email, u.phone, u.status,
                b.id AS business_id, b.tpin, b.name AS business_name, b.tpin_status, b.compliance_status
           FROM users u LEFT JOIN businesses b ON b.id = u.business_id
          WHERE u.id = $1`,
        [userId],
      ),
  };
}
