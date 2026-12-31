import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { it, expect, vi } from 'vitest';
import { payment } from '../../../docs/api-contracts/examples/tv5-review.json';
import {
  createM065PaymentFactsReader,
  createPaymentFactsReader,
  PaymentFactsUnavailable,
} from '../src/modules/reports/payment-facts.client.js';
import { buildReport } from '../src/modules/reports/reports.service.js';

const { requestId } = payment.success.meta;
const refs = payment.request.bookingReferences.slice(0, 2);
const input = { bookingReferences: refs };
const options = { signal: new AbortController().signal };
const success = () =>
  structuredClone({ data: payment.success.data.slice(0, 2), meta: { requestId } });
function response(body = success(), status = 200, trace = requestId) {
  return Response.json(body, { status, headers: { 'X-Request-Id': trace } });
}
function setup(overrides = {}) {
  const issueToken = vi.fn(async () => 'test-service-token');
  const fetchImpl = vi.fn(async () => response());
  const readFacts = createPaymentFactsReader({
    origin: 'http://payment-service:3002',
    requestId,
    timeoutMs: 5000,
    issueToken,
    fetchImpl,
    ...overrides,
  });
  return { readFacts, issueToken, fetchImpl };
}

it('sends one scoped request with the Core trace and accepts reordered results including empty facts', async () => {
  const { readFacts, issueToken, fetchImpl } = setup();
  const reply = success();
  reply.data.reverse();
  fetchImpl.mockResolvedValueOnce(response(reply));
  expect(await readFacts(input, options)).toEqual(reply.data);
  expect(issueToken).toHaveBeenCalledWith({
    audience: 'payment-service',
    scope: 'payments:facts:read',
    signal: expect.any(AbortSignal),
  });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  const [url, init] = fetchImpl.mock.calls[0];
  expect(url.href).toBe('http://payment-service:3002/internal/payments/facts/batch');
  expect(init).toMatchObject({
    method: 'POST',
    redirect: 'error',
    body: JSON.stringify(input),
    signal: issueToken.mock.calls[0][0].signal,
  });
  const headers = new Headers(init.headers);
  expect(headers.get('X-Request-Id')).toBe(requestId);
  expect(headers.get('Authorization')).toBe('Bearer test-service-token');
  expect(headers.has('X-Api-Key')).toBe(false);
});

it('preserves explicit unknown references for the report service in both adapters', async () => {
  const body = success();
  body.data[0].facts = null;
  const { readFacts } = setup({ fetchImpl: async () => response(body) });
  const productionReader = createM065PaymentFactsReader({
    client: { getPaymentFactsBatch: async () => body.data },
    requestId,
    timeoutMs: 500,
  });
  for (const read of [readFacts, productionReader]) {
    expect(await read(input, options)).toEqual(body.data);
  }
});

it('rejects invalid batches before issuing credentials', async () => {
  const { issueToken, readFacts } = setup();
  for (const bookingReferences of [
    [],
    ['A', 'A'],
    ['A B'],
    ['X'.repeat(17)],
    Array.from({ length: 101 }, (_, i) => String(i)),
  ]) {
    await expect(readFacts({ bookingReferences }, options)).rejects.toThrow();
  }
  expect(issueToken).not.toHaveBeenCalled();
});
it('rejects invalid config and untrusted trace formats', () => {
  for (const config of [
    { origin: 'https://user@example.test' },
    { origin: 'http://example.test/path' },
    { timeoutMs: 5001 },
    { requestId: 'legacy' },
  ]) {
    expect(() => setup(config)).toThrow();
  }
});
it.each([
  ['missing row', (b) => b.data.pop()],
  ['duplicate row', (b) => (b.data[1] = b.data[0])],
  ['unexpected reference', (b) => (b.data[0].bookingReference = 'other')],
  ['missing facts field', (b) => delete b.data[0].facts],
  ['wrong trace', (b) => (b.meta.requestId = randomUUID())],
  ['unsafe amount', (b) => (b.data[0].facts[0].amountVnd = 1.5)],
  ['invalid timestamp', (b) => (b.data[0].facts[0].occurredAt = '2026-12-25')],
  ['extra payload', (b) => (b.data[0].privateData = 'sensitive')],
])('rejects the whole batch on %s', async (_, mutate) => {
  const body = success();
  mutate(body);
  const { readFacts } = setup({ fetchImpl: async () => response(body) });
  await expect(readFacts(input, options)).rejects.toThrow(PaymentFactsUnavailable);
});
it('discards transport and issuer errors, mismatched headers and malformed HTTP responses', async () => {
  const fail = async () => {
    throw new Error('sensitive');
  };
  for (const config of [
    { issueToken: fail },
    { fetchImpl: fail },
    ...[
      response(success(), 200, randomUUID()),
      response(payment.unavailable, 503),
      response(payment.invalid, 422),
      response(success(), 302),
      response(success(), 429),
      new Response('sensitive', {
        headers: { 'X-Request-Id': requestId, 'Content-Type': 'application/json' },
      }),
      new Response(JSON.stringify(success()), { headers: { 'X-Request-Id': requestId } }),
    ].map((reply) => ({ fetchImpl: async () => reply })),
  ]) {
    await expect(setup(config).readFacts(input, options)).rejects.toEqual(
      new PaymentFactsUnavailable(),
    );
  }
});
it('does not issue a credential when the report is already cancelled', async () => {
  const { issueToken, readFacts } = setup();
  await expect(
    readFacts(input, { signal: AbortSignal.abort(new Error('expired')) }),
  ).rejects.toThrow('expired');
  expect(issueToken).not.toHaveBeenCalled();
});

it('aborts a real loopback HTTP response that stalls after headers', async () => {
  const handler = vi.fn((req, res) => {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'X-Request-Id': req.headers['x-request-id'],
    });
    res.write('{"data":');
  });
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const readFacts = createPaymentFactsReader({
      origin: 'http://127.0.0.1:' + server.address().port,
      requestId,
      issueToken: async () => 'test',
      timeoutMs: 500,
    });
    await expect(readFacts(input, options)).rejects.toThrow(PaymentFactsUnavailable);
    expect(handler).toHaveBeenCalledTimes(1);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

it('reconciles a previous-period capture and a replayed refund through the report service', async () => {
  const reply = success();
  const facts = reply.data[0].facts;
  facts[1].occurredAt = '2026-12-31T17:00:00Z';
  facts.push({ ...facts[1] });
  const { readFacts } = setup({ fetchImpl: async () => response(reply) });
  const bookings = refs.map((reference) => ({
    reference,
    movieId: 'm',
    movieTitle: 'A',
    cinemaId: 'c',
    cinemaName: 'B',
  }));
  const repository = {
    snapshot: async () => ({ bookings, showtimes: [], coreReadAt: '2027-01-02T00:00:00Z' }),
  };
  const limits = { maxBookings: 2, maxDays: 1, maxBatches: 1, timeoutMs: 5000 };
  const report = await buildReport(
    { repository, readFacts, limits },
    { authorized: true, isAdmin: true, effectiveRoles: ['admin'], clusterIds: null },
    { from: '2027-01-01', to: '2027-01-01' },
  );
  expect(report.totals.revenueVnd).toBe(-295000);
  expect(report.daily).toEqual([
    { day: '2027-01-01', sold: 0, occupancyPercent: null, revenueVnd: -295000 },
  ]);
});

it('enforces the per-batch timeout even if the issuer ignores cancellation', async () => {
  const { readFacts, fetchImpl } = setup({
    timeoutMs: 25,
    issueToken: () => new Promise(() => {}),
  });
  await expect(readFacts(input, options)).rejects.toThrow(PaymentFactsUnavailable);
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('cancels an in-flight request when the report budget expires first', async () => {
  const controller = new AbortController();
  let outgoing;
  const { readFacts } = setup({
    fetchImpl: (_, { signal }) => {
      outgoing = signal;
      controller.abort(new Error('Report expired'));
      return new Promise(() => {});
    },
  });
  await expect(readFacts(input, { signal: controller.signal })).rejects.toThrow('Report expired');
  expect(outgoing.aborted).toBe(true);
});

it('adapts M06.5 getPaymentFactsBatch with strict validation and safe failure mapping', async () => {
  const validRows = structuredClone(payment.success.data.slice(0, 2));
  const getPaymentFactsBatch = vi.fn(async () => validRows);
  const readFacts = createM065PaymentFactsReader({
    client: { getPaymentFactsBatch },
    requestId,
    timeoutMs: 500,
  });
  expect(await readFacts(input, options)).toEqual(validRows);
  expect(getPaymentFactsBatch).toHaveBeenCalledWith(input, {
    signal: expect.any(AbortSignal),
    requestId,
  });

  // Invalid config
  for (const cfg of [
    { client: {} },
    { client: { getPaymentFactsBatch }, requestId: 'legacy' },
    { client: { getPaymentFactsBatch }, timeoutMs: 5001 },
  ]) {
    expect(() =>
      createM065PaymentFactsReader({
        client: { getPaymentFactsBatch },
        requestId,
        timeoutMs: 500,
        ...cfg,
      }),
    ).toThrow();
  }

  // Strict schema & completeness failures
  for (const mutate of [
    (rows) => {
      delete rows[0].facts;
    },
    (rows) => rows.pop(),
    (rows) => {
      rows[0].bookingReference = 'UNKNOWN';
    },
    (rows) => {
      rows[1] = structuredClone(rows[0]);
    },
    (rows) => {
      rows[0].extraSecret = 'leak';
    },
  ]) {
    const mutated = structuredClone(validRows);
    mutate(mutated);
    const badReader = createM065PaymentFactsReader({
      client: { getPaymentFactsBatch: async () => mutated },
      requestId,
      timeoutMs: 500,
    });
    await expect(badReader(input, options)).rejects.not.toBeInstanceOf(PaymentFactsUnavailable);
  }

  const bug = new TypeError('implementation error');
  const broken = createM065PaymentFactsReader({
    client: {
      getPaymentFactsBatch: async () => {
        throw bug;
      },
    },
    requestId,
    timeoutMs: 500,
  });
  await expect(broken(input, options)).rejects.toBe(bug);
  // Upstream errors mapped without leakage
  for (const err of [
    Object.assign(new Error('secret_upstream_429'), { status: 429 }),
    Object.assign(new Error('secret_upstream_503'), { status: 503 }),
    Object.assign(new Error('network_reset_leak'), { code: 'ECONNRESET' }),
  ]) {
    const failing = createM065PaymentFactsReader({
      client: {
        getPaymentFactsBatch: async () => {
          throw err;
        },
      },
      requestId,
      timeoutMs: 500,
    });
    await expect(failing(input, options)).rejects.toEqual(new PaymentFactsUnavailable());
  }

  // Timeout and caller abort
  const timedOut = createM065PaymentFactsReader({
    client: { getPaymentFactsBatch: () => new Promise(() => {}) },
    requestId,
    timeoutMs: 25,
  });
  await expect(timedOut(input, options)).rejects.toThrow(PaymentFactsUnavailable);

  const callerCtl = new AbortController();
  let seenSignal;
  const abortedReader = createM065PaymentFactsReader({
    client: {
      getPaymentFactsBatch: (_payload, { signal }) => {
        seenSignal = signal;
        callerCtl.abort(new Error('caller cancelled'));
        return new Promise(() => {});
      },
    },
    requestId,
    timeoutMs: 500,
  });
  await expect(abortedReader(input, { signal: callerCtl.signal })).rejects.toThrow(
    'caller cancelled',
  );
  expect(seenSignal.aborted).toBe(true);
});
