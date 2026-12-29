import { z } from 'zod';

// Validate the raw configuration before URL normalization removes paths or credentials.
export const webOriginSchema = z
  .string()
  .regex(/^https?:\/\/[^\s\p{Cc}\\/@?#]+\/?$/iu)
  .url()
  .transform((value) => new URL(value).origin);

export function checkActionUrl(value, webOrigin) {
  const configured = webOriginSchema.safeParse(webOrigin);
  if (!configured.success) throw new Error('Invalid WEB_ORIGIN');
  const url = new URL(value);
  if (
    url.origin !== configured.data ||
    url.username ||
    url.password ||
    value.includes('\\') ||
    /[\s\p{Cc}]/u.test(value)
  ) {
    throw new Error('Invalid action URL');
  }
}
