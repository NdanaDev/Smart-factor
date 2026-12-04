import { fileURLToPath } from 'node:url';
import { inTransaction, sqlFiles } from './db.js';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));
export const SEEDS_DIR = fileURLToPath(new URL('../seeds', import.meta.url));

/**
 * Applies every migration that has not run yet, each in its own transaction.
 * An applied migration must never be edited: its checksum is stored, and a
 * changed file stops the run. Add a new file instead.
 * @returns {Promise<string[]>} the files applied in this run
 */
export async function runMigrations(client, dir = MIGRATIONS_DIR) {
  await client.query(`
    create table if not exists schema_migrations (
      filename   text primary key,
      checksum   text not null,
      applied_at timestamptz not null default now()
    )`);
  const { rows } = await client.query('select filename, checksum from schema_migrations');
  const applied = new Map(rows.map((r) => [r.filename, r.checksum]));

  const ran = [];
  for (const file of await sqlFiles(dir)) {
    if (applied.has(file.name)) {
      if (applied.get(file.name) !== file.checksum) {
        throw new Error(`${file.name} was changed after it was applied. Add a new migration instead.`);
      }
      continue;
    }
    await inTransaction(client, async () => {
      await client.query(file.sql);
      await client.query('insert into schema_migrations (filename, checksum) values ($1, $2)', [
        file.name,
        file.checksum,
      ]);
    });
    ran.push(file.name);
  }
  return ran;
}

/** Loads every seed file. Seeds are written to be safe to run again. */
export async function runSeeds(client, dir = SEEDS_DIR) {
  const ran = [];
  for (const file of await sqlFiles(dir)) {
    await inTransaction(client, () => client.query(file.sql));
    ran.push(file.name);
  }
  return ran;
}
