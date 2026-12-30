import { z } from 'zod';
export const resolutionMethod = z.enum(['AUTO', 'MANUAL', 'MANUAL_SIMULATED']);
export const reviewDecision = z
  .strictObject({
    decision: z.enum(['APPROVE', 'REJECT', 'SYNC']),
    attempt: z.int().positive(),
    note: z.string().trim().min(1).max(500).optional(),
    evidence: z.string().trim().min(1).max(120).optional(),
    refundedAt: z.iso.datetime().optional(),
    acknowledgeSimulation: z.literal(true).optional(),
  })
  .refine((d) => d.decision === 'SYNC' || !!d.note);
export const reviewInput = z
  .strictObject({
    ...reviewDecision.shape,
    actorId: z.uuid(),
    bookingReference: z.string().min(1).max(16),
    amountVnd: z.int().positive(),
  })
  .refine((d) => d.decision !== 'SYNC' && !!d.note);
export const reviewSnapshot = z.object({
  paymentId: z.uuid(),
  bookingReference: z.string(),
  amountVnd: z.int().positive(),
  attempt: z.int().positive(),
  status: z.enum(['PENDING', 'FAILED', 'REFUNDED']),
  refundId: z.uuid().nullable(),
  refundedAt: z.iso.datetime().nullable(),
  enabled: z.boolean(),
  originalReference: z.string().nullable(),
  sentToProvider: z.boolean(),
  method: resolutionMethod,
  manualReference: z.string().nullable(),
  resolvedBy: z.uuid().nullable(),
});
