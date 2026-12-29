import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { buildLocalDemoSecretsEnv } from './generate-local-env.mjs';

// Use the same flags and signing keys as the normal Compose demo runtime.
const template = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
const local = await buildLocalDemoSecretsEnv();
const keys = new Set(local.split('\n').map((line) => line.split('=')[0]));
const base = template
  .split(/\r?\n/)
  .filter((line) => !keys.has(line.split('=')[0]))
  .join('\n');
const password = randomBytes(20).toString('hex');
try {
  await writeFile('.env', base + '\n' + local + '\nCORE_SEED_DEMO_PASSWORD=' + password + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  console.log(
    'Created local .env. Read CORE_SEED_DEMO_PASSWORD there to sign in. Never commit it.',
  );
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log('Existing .env left unchanged. Check the prerequisites in scripts/manager-demo.md.');
}
