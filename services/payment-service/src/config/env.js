import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PAYMENT_PORT: z.coerce.number().int().min(1).max(65535).default(3002),
  PAYMENT_DATABASE_URL: z
    .url()
    .refine(
      (url) => url.startsWith('postgres://') || url.startsWith('postgresql://'),
      'Must be a PostgreSQL URL',
    ),
  WEB_ORIGIN: z.url().default('http://localhost:5173'),
});

export function loadConfig(env = process.env) {
  const result = schema.safeParse(env);
  if (!result.success)
    throw new Error(`Payment environment invalid: ${z.prettifyError(result.error)}`);
  return {
    nodeEnv: result.data.NODE_ENV,
    port: result.data.PAYMENT_PORT,
    databaseUrl: result.data.PAYMENT_DATABASE_URL,
    webOrigin: result.data.WEB_ORIGIN,
  };
}
