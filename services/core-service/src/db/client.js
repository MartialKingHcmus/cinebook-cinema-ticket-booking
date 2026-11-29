import knex from 'knex';
import { loadConfig } from '../config/env.js';

export const db = knex({
  client: 'pg',
  connection: loadConfig().databaseUrl,
  pool: { min: 0, max: 10 },
});
