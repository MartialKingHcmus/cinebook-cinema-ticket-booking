import { mkdir, writeFile } from 'node:fs/promises';
import { createOpenApi } from '../src/shared/openapi.js';

await mkdir(new URL('../.generated/', import.meta.url), { recursive: true });
await writeFile(
  new URL('../.generated/openapi.json', import.meta.url),
  `${JSON.stringify(createOpenApi(), null, 2)}\n`,
);
