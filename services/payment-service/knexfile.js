import { loadConfig } from './src/config/env.js';

export default {
  client: 'pg',
  connection: loadConfig().databaseUrl,
  pool: { min: 0, max: 10 },
  migrations: { directory: './src/db/migrations', extension: 'js' },
  seeds: { directory: './src/db/seeds', extension: 'js' },
};
