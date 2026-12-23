import pino from 'pino';
import { createServiceLoggerOptions } from '@cinebook/contracts/request-context';

export const logger = pino(createServiceLoggerOptions({ service: 'notification' }));
