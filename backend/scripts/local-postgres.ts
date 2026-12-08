/**
 * Local PostgreSQL without Docker (development only).
 *   npm run db:local         → starts Postgres 17 on :5433 with data in ./.pgdata
 * Leave it running in its own terminal, then run migrations / the API.
 * In production use a managed Postgres or the docker-compose service.
 */
// @ts-ignore -- package ships ESM-only typings; this script runs through tsx
import EmbeddedPostgres from 'embedded-postgres';
import fs from 'fs';
import path from 'path';

const port = Number(process.env.PGPORT || 5433);
const dataDir = path.resolve(__dirname, '../.pgdata');

async function main() {
  const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'travelbit', password: 'travelbit', port, persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'] });
  const fresh = !fs.existsSync(path.join(dataDir, 'PG_VERSION'));
  if (fresh) await pg.initialise();
  await pg.start();
  const dbs = ['travelbit_crm', 'travelbit_crm_test'];
  for (const db of dbs) {
    try {
      await pg.createDatabase(db);
      console.log(`created database ${db}`);
    } catch {
      /* already exists */
    }
  }
  console.log(`PostgreSQL ready on postgresql://travelbit:travelbit@localhost:${port}/travelbit_crm  (Ctrl+C to stop)`);
  const stop = async () => {
    await pg.stop();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
