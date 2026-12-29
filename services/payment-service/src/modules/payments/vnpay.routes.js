import { Router } from 'express';
import { z } from 'zod';
import { toSafeDiagnosticError } from '@cinebook/contracts/http-errors';
import { recordVnpayPayment } from './gateway.service.js';
import { verifyVnpayIpn } from './vnpay.js';

const messages = Object.freeze({
  '00': 'Confirm Success',
  '01': 'Order not found',
  '02': 'Order already confirmed',
  '04': 'Invalid amount',
  97: 'Invalid signature or parameters',
  99: 'Unable to confirm',
});

export const vnpayIpnResponse = z.strictObject({
  RspCode: z.enum(['00', '01', '02', '04', '97', '99']),
  Message: z.string(),
});

export function createVnpayRouter({ db, config }) {
  const router = Router();
  router.get('/ipn', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    let code = '99';
    try {
      const notification = verifyVnpayIpn(config, req.query);
      if (notification) {
        const result = await recordVnpayPayment(db, notification);
        code = result.outcome;
      } else {
        code = '97';
      }
    } catch (err) {
      req.log?.warn?.({ err: toSafeDiagnosticError(err) }, 'VNPAY IPN processing failed');
    }
    return res.json({ RspCode: code, Message: messages[code] });
  });
  return router;
}
