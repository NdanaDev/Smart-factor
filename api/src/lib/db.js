import pg from 'pg';

// PostgreSQL access. Repositories use db.query for single statements and
// db.withTransaction for anything that changes state (backend-design rule 3).
export function createDb({ connectionString, log = console.error }) {
  const pool = new pg.Pool({ connectionString, max: 10 });
  // An idle client can lose its connection, e.g. when PostgreSQL restarts. Without a listener the
  // pool's 'error' event would end the process (#21); the pool drops that client and connects
  // again on the next query.
  pool.on('error', (err) => log(`[db] idle client error (the pool reconnects): ${err.message}`));

  return {
    query: (text, params) => pool.query(text, params),

    async withTransaction(work) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async ping() {
      await pool.query('SELECT 1');
    },

    close: () => pool.end(),
  };
}
