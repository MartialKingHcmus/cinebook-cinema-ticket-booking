import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import knex from 'knex';

const execFileAsync = promisify(execFile);

const docker = async (args, env = process.env) => {
  const { stdout } = await execFileAsync('docker', args, {
    encoding: 'utf8',
    windowsHide: true,
    env,
  });
  return stdout.trim();
};

export const shouldRunTv3DbTests = Boolean(process.env.CI || process.env.TV3_DB_TEST === '1');

export async function startEphemeralPostgres({ maxPool = 10 } = {}) {
  const password = randomUUID();
  const container = await docker(
    [
      'run',
      '--rm',
      '-d',
      '--tmpfs',
      '/var/lib/postgresql/data',
      '-e',
      'POSTGRES_PASSWORD',
      '-p',
      '127.0.0.1::5432',
      'postgres:17-alpine',
    ],
    { ...process.env, POSTGRES_PASSWORD: password },
  );

  const portOutput = await docker(['port', container, '5432/tcp']);
  const port = Number(portOutput.split(':').pop());
  if (!port) {
    await docker(['stop', '-t', '2', container]).catch(() => {});
    throw new Error('Missing local PostgreSQL port');
  }

  const db = knex({
    client: 'pg',
    connection: {
      host: '127.0.0.1',
      port,
      user: 'postgres',
      password,
      database: 'postgres',
      connectionTimeoutMillis: 2000,
    },
    pool: { min: 0, max: maxPool },
  });

  try {
    await delay(500);
    for (let i = 0; ; i++) {
      try {
        await db.raw('select 1');
        break;
      } catch (err) {
        if (i >= 40) throw err;
        await delay(500);
      }
    }
  } catch (err) {
    await db.destroy().catch(() => {});
    await docker(['stop', '-t', '2', container]).catch(() => {});
    throw err;
  }

  return {
    db,
    port,
    async stop() {
      try {
        await db.destroy();
      } finally {
        await docker(['stop', '-t', '2', container]);
      }
    },
  };
}
