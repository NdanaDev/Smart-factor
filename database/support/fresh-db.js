import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { runMigrations, runSeeds } from '../src/migrations.js';

/**
 * Creates a throwaway database next to DATABASE_URL's, applies every
 * migration and the seeds, and returns a client for it. drop() removes it.
 * Tests never touch the real development database.
 */
export async function freshDatabase() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Copy database/.env.example to database/.env');

  const name = `sf_test_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`create database ${name}`);

  const testUrl = new URL(url);
  testUrl.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: testUrl.toString() });
  await client.connect();
  await runMigrations(client);
  await runSeeds(client);

  return {
    client,
    async drop() {
      await client.end();
      await admin.query(`drop database if exists ${name} with (force)`);
      await admin.end();
    },
  };
}
