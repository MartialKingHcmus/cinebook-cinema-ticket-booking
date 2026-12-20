import pino from 'pino';

const sensitiveFields = [
  'password',
  'token',
  'secret',
  'authorization',
  'cookie',
  'apiKey',
  'actionUrl',
  'qrToken',
  'recipientEmail',
  'recipientName',
  'email',
  'payload',
  'body',
  'headers',
  'err',
  'error',
];

export function createLogger(destination) {
  return pino(
    {
      level: process.env.LOG_LEVEL || 'info',
      redact: {
        paths: [
          ...sensitiveFields.flatMap((key) => [key, '*.' + key]),
          'req.url',
          'req.query',
          'req.params',
          'req.remoteAddress',
          'req.remotePort',
        ],
        remove: true,
      },
    },
    destination,
  );
}

export const logger = createLogger();
