import knex from 'knex';
import { createGovernedRuntimeKnex } from '../../../../infra/postgres/governance/runtime-client.js';
import { loadConfig } from '../config/env.js';

export function createDbClient(config = loadConfig()) {
  if (config.governanceMode === 'governed') {
    return createGovernedRuntimeKnex({
      service: 'notification',
      databaseUrl: config.databaseUrl,
      expectedDatabase: config.databaseName,
    });
  }
  return knex({
    client: 'pg',
    connection: config.databaseUrl,
    pool: { min: 0, max: 10 },
  });
}

export const db = createDbClient();
