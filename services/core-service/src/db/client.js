import knex from 'knex';
import { createGovernedRuntimeKnex } from '../../../../infra/postgres/governance/runtime-client.js';
import { loadConfig } from '../config/env.js';

export function createDbClient(config = loadConfig()) {
  const pool = config.dbPool ?? { min: 0, max: 10 };
  if (config.governanceMode === 'governed') {
    return createGovernedRuntimeKnex({
      service: 'core',
      databaseUrl: config.databaseUrl,
      expectedDatabase: config.databaseName,
      ssl: config.dbSsl,
      pool,
    });
  }
  return knex({
    client: 'pg',
    connection: config.databaseUrl,
    pool,
  });
}
