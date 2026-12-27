// Compatibility command for the isolated local preview. All seed data now comes from
// the same Knex seed directory used by the standard repository workflow.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import knexFactory from 'knex';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = new URL(process.env.CORE_DATABASE_URL || 'http://invalid');
if (
  process.env.NODE_ENV !== 'development' ||
  url.protocol !== 'postgresql:' ||
  url.hostname !== '127.0.0.1' ||
  url.port !== '15441' ||
  url.pathname !== '/cinebook_medicine_ui_test' ||
  url.username !== 'medicine_demo'
)
  throw new Error('Refusing seed: expected dedicated local preview database');
const database = knexFactory({ client: 'pg', connection: process.env.CORE_DATABASE_URL });
try {
  await database.raw('CREATE EXTENSION IF NOT EXISTS btree_gist');
  await database.migrate.latest({
    directory: path.join(root, 'services/core-service/src/db/migrations'),
    extension: 'js',
  });
  await database.seed.run({
    directory: path.join(root, 'services/core-service/src/db/seeds'),
    extension: 'js',
  });
} finally {
  await database.destroy();
}
