// npm run migrate: applies new files in database/migrations.
import { connect } from './db.js';
import { runMigrations } from './migrations.js';

const client = await connect();
try {
  const ran = await runMigrations(client);
  for (const name of ran) console.log(`applied ${name}`);
  console.log(ran.length === 0 ? 'database is up to date' : `${ran.length} migration(s) applied`);
} finally {
  await client.end();
}
