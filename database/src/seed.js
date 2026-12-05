// npm run seed: loads the demo data in database/seeds. Synthetic data only.
import { connect } from './db.js';
import { runSeeds } from './migrations.js';

const client = await connect();
try {
  for (const name of await runSeeds(client)) console.log(`seeded ${name}`);
} finally {
  await client.end();
}
