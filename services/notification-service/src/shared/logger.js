import pino from 'pino';
import { createServiceLoggerOptions } from '@cinebook/contracts/request-context';

export function createLogger(destination) {
  const options = createServiceLoggerOptions({ service: 'notification' });
  // Preserve shared correlation and safe serializers. Omit entire message envelopes as well.
  const extra = ['payload', 'body', 'headers'].flatMap((key) => [key, '*.' + key]);
  return pino(
    {
      ...options,
      redact: { ...options.redact, paths: [...options.redact.paths, ...extra] },
    },
    destination,
  );
}

export const logger = createLogger();
