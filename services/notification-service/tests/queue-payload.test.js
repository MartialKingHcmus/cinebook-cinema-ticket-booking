import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createEmailWorker } from '../src/modules/notifications/worker.service.js';
import { fingerprint, open, seal } from '../src/modules/notifications/payload.js';

it.each([{ maxAgeMs: 86400001 }, { backoffMs: [1, 2, 3, 4, 5] }])(
  'rejects policy outside MVP limits %#',
  (overrides) => {
    const schedule = {
      timeoutMs: 1000,
      leaseMs: 5000,
      maxAgeMs: 86400000,
      backoffMs: [1, 2, 3, 4],
    };
    const send = async () => ({ outcome: 'SENT' });
    expect(() => createEmailWorker({ send, schedule })).not.toThrow();
    expect(() => createEmailWorker({ send, schedule: { ...schedule, ...overrides } })).toThrow();
  },
);

const ring = {
  keys: new Map([
    [1, randomBytes(32)],
    [2, randomBytes(32)],
  ]),
};
const payload = { seats: ['A1', 'A2'], booking: { code: 'CBK9F4K2M8', totalVnd: 295000 } };
const row = {
  id: randomUUID(),
  template_id: randomUUID(),
  idempotency_key: 'notify:booking-confirmed:' + randomUUID(),
  payload_fingerprint: fingerprint(payload, ring, 1, 1),
  recipient_email: 'guest@example.test',
  recipient_name: 'Test Guest',
  payload_key_version: 2,
};

it('normalizes object keys recursively for replay', () => {
  const reordered = { booking: { totalVnd: 295000, code: 'CBK9F4K2M8' }, seats: payload.seats };
  expect(fingerprint(reordered, ring, 1, 1)).toBe(row.payload_fingerprint);
});

it('retains array order when comparing a retry', () => {
  const changed = { ...payload, seats: [...payload.seats].reverse() };
  expect(fingerprint(changed, ring, 1, 1)).not.toBe(row.payload_fingerprint);
});

it('rejects unknown fingerprint formats', () => {
  expect(() => fingerprint(payload, ring, 1, 99)).toThrow('Unknown fingerprint format');
});

it('restores the queued payload with the stored version', () => {
  expect(open({ ...row, payload_ciphertext: seal(row, payload, ring) }, ring)).toEqual(payload);
});

it.each([
  'id',
  'template_id',
  'idempotency_key',
  'payload_fingerprint',
  'recipient_email',
  'recipient_name',
])('rejects a queued payload bound to a different %s', (field) => {
  const queued = { ...row, payload_ciphertext: seal(row, payload, ring) };
  expect(() => open({ ...queued, [field]: 'different' }, ring)).toThrow();
});

it('stops if the historical payload key is unavailable', () => {
  const queued = { ...row, payload_ciphertext: seal(row, payload, ring) };
  expect(() => open(queued, { keys: new Map() })).toThrow('Notification key unavailable');
});
