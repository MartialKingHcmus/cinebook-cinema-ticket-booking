// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  apiRequest,
  apiRequestResult,
  buildQueryString,
  registerAuthRecoveryHandler,
} from './api-client.js';

let unregisterAuthRecovery;

function registerScopedRecovery(initialToken = 'token-a') {
  const state = {
    sessionScope: 'scope-a',
    generation: 1,
    accessToken: initialToken,
    validTokens: new Set([initialToken]),
  };
  const recovery = vi.fn(async () => state.accessToken);
  unregisterAuthRecovery = registerAuthRecoveryHandler(recovery, {
    getSessionSnapshot: () => ({
      sessionScope: state.sessionScope,
      generation: state.generation,
    }),
    isSessionCurrent: (snapshot, accessToken) =>
      snapshot?.sessionScope === state.sessionScope &&
      snapshot?.generation === state.generation &&
      state.validTokens.has(accessToken),
  });
  return {
    state,
    recovery,
    replaceSession(sessionScope, accessToken) {
      state.sessionScope = sessionScope;
      state.generation += 1;
      state.accessToken = accessToken;
      state.validTokens = new Set([accessToken]);
    },
  };
}

function response(status, body, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'Content-Type': 'application/json', ...headers }),
    text: vi.fn(async () => {
      if (body === undefined) return '';
      return typeof body === 'string' ? body : JSON.stringify(body);
    }),
  };
}

function success(data, requestId = 'req_success', meta = {}) {
  return { data, meta: { ...meta, requestId } };
}

function cachedRepresentation({
  data = success([{ id: 'seat-1' }]),
  etag = '"seat-v6"',
  cacheKey,
}) {
  return { data, etag, cacheKey };
}

afterEach(() => {
  unregisterAuthRecovery?.();
  unregisterAuthRecovery = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('apiRequest shared M06.1 wire behavior', () => {
  it.each([false, true])(
    'rejects an old account GET after session replacement (AbortSignal supplied: %s)',
    async (withSignal) => {
      const { state, recovery } = registerScopedRecovery();
      const pending = Promise.withResolvers();
      const fetchMock = vi.fn(() => pending.promise);
      vi.stubGlobal('fetch', fetchMock);
      const controller = new AbortController();
      const request = apiRequest('/users/me', {
        accessToken: 'token-a',
        ...(withSignal ? { signal: controller.signal } : {}),
      });

      state.sessionScope = 'scope-b';
      state.generation += 1;
      state.accessToken = 'token-b';
      state.validTokens = new Set(['token-b']);
      pending.resolve(
        response(401, {
          error: { code: 'UNAUTHENTICATED', message: 'expired', requestId: 'req_expired' },
        }),
      );

      await expect(request).rejects.toMatchObject({ code: 'AUTH_SESSION_CHANGED' });
      expect(recovery).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][1].headers.get('Authorization')).toBe('Bearer token-a');
    },
  );

  it('does not return a late successful response after logout while the fetch ignores cancellation', async () => {
    const { state } = registerScopedRecovery();
    const pending = Promise.withResolvers();
    const fetchMock = vi.fn(() => pending.promise);
    vi.stubGlobal('fetch', fetchMock);
    const request = apiRequest('/users/me', { accessToken: 'token-a' });

    state.sessionScope = null;
    state.generation += 1;
    state.accessToken = null;
    state.validTokens.clear();
    pending.resolve(response(200, success({ id: 'user-a' })));

    await expect(request).rejects.toMatchObject({ code: 'AUTH_SESSION_CHANGED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retains the original session binding when same-session refresh updates its token', async () => {
    const binding = registerScopedRecovery();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response(401, {
          error: { code: 'UNAUTHENTICATED', message: 'expired', requestId: 'req_expired' },
        }),
      )
      .mockResolvedValueOnce(response(200, success({ id: 'user-a' })));
    vi.stubGlobal('fetch', fetchMock);
    binding.recovery.mockImplementationOnce(async () => {
      binding.state.accessToken = 'token-a2';
      binding.state.validTokens.add('token-a2');
      return 'token-a2';
    });

    await expect(apiRequest('/users/me', { accessToken: 'token-a' })).resolves.toEqual(
      success({ id: 'user-a' }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers.get('Authorization')).toBe('Bearer token-a2');
    expect(binding.state.sessionScope).toBe('scope-a');
  });

  it('does not replay with a replacement account token when the session changes during refresh', async () => {
    const binding = registerScopedRecovery();
    const pendingRefresh = Promise.withResolvers();
    const fetchMock = vi.fn().mockResolvedValue(
      response(401, {
        error: { code: 'UNAUTHENTICATED', message: 'expired', requestId: 'req_expired' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    binding.recovery.mockReturnValueOnce(pendingRefresh.promise);
    const request = apiRequest('/users/me', { accessToken: 'token-a' });
    await vi.waitFor(() => expect(binding.recovery).toHaveBeenCalledTimes(1));

    binding.replaceSession('scope-b', 'token-b');
    pendingRefresh.resolve('token-b');
    await expect(request).rejects.toMatchObject({ code: 'AUTH_SESSION_CHANGED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a foreign recovery token before dispatching the replay', async () => {
    const binding = registerScopedRecovery();
    binding.recovery.mockResolvedValueOnce('token-b');
    const fetchMock = vi.fn().mockResolvedValue(
      response(401, {
        error: { code: 'UNAUTHENTICATED', message: 'expired', requestId: 'req_expired' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(apiRequest('/users/me', { accessToken: 'token-a' })).rejects.toMatchObject({
      code: 'AUTH_SESSION_CHANGED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a replay response that arrives after its original session was replaced', async () => {
    const binding = registerScopedRecovery();
    const pendingReplay = Promise.withResolvers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response(401, {
          error: { code: 'UNAUTHENTICATED', message: 'expired', requestId: 'req_expired' },
        }),
      )
      .mockImplementationOnce(() => pendingReplay.promise);
    vi.stubGlobal('fetch', fetchMock);
    binding.recovery.mockImplementationOnce(async () => {
      binding.state.accessToken = 'token-a2';
      binding.state.validTokens.add('token-a2');
      return 'token-a2';
    });
    const request = apiRequest('/users/me', { accessToken: 'token-a' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    binding.replaceSession('scope-b', 'token-b');
    pendingReplay.resolve(response(200, success({ id: 'user-a' })));
    await expect(request).rejects.toMatchObject({ code: 'AUTH_SESSION_CHANGED' });
    expect(fetchMock.mock.calls[1][1].headers.get('Authorization')).toBe('Bearer token-a2');
  });

  it('refreshes once and replays a safe read with the new in-memory token', async () => {
    const recovery = vi.fn().mockResolvedValue('new-memory-token');
    unregisterAuthRecovery = registerAuthRecoveryHandler(recovery);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response(401, {
          error: { code: 'UNAUTHENTICATED', message: 'Expired', requestId: 'req_expired' },
        }),
      )
      .mockResolvedValueOnce(response(200, success({ id: 'u1' })));
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiRequest('/users/me', { accessToken: 'old-memory-token' })).resolves.toEqual(
      success({ id: 'u1' }),
    );

    expect(recovery).toHaveBeenCalledWith({
      accessToken: 'old-memory-token',
      method: 'GET',
      path: '/users/me',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].headers.get('Authorization')).toBe('Bearer old-memory-token');
    expect(fetchMock.mock.calls[1][1].headers.get('Authorization')).toBe('Bearer new-memory-token');
  });

  it('may refresh after a mutation 401 but never replays the mutation', async () => {
    const recovery = vi.fn().mockResolvedValue('new-memory-token');
    unregisterAuthRecovery = registerAuthRecoveryHandler(recovery);
    const fetchMock = vi.fn().mockResolvedValue(
      response(401, {
        error: { code: 'UNAUTHENTICATED', message: 'Expired', requestId: 'req_expired' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      apiRequest('/users/me', {
        method: 'PATCH',
        body: { fullName: 'Khoa' },
        accessToken: 'old-memory-token',
      }),
    ).rejects.toMatchObject({ status: 401 });

    expect(recovery).toHaveBeenCalledTimes(1);
    expect(recovery.mock.calls[0][0].method).toBe('PATCH');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry a request after one auth replay also returns 401', async () => {
    unregisterAuthRecovery = registerAuthRecoveryHandler(
      vi.fn().mockResolvedValue('new-memory-token'),
    );
    const fetchMock = vi.fn().mockResolvedValue(
      response(401, {
        error: { code: 'UNAUTHENTICATED', message: 'Expired', requestId: 'req_expired' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      apiRequest('/users/me', { accessToken: 'old-memory-token' }),
    ).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('preserves canonical success and paginated JSON envelopes for existing wrappers', async () => {
    const payload = success([{ id: 'c1' }], 'req_0001', {
      page: 1,
      pageSize: 20,
      totalItems: 1,
      totalPages: 1,
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(200, payload)));

    await expect(apiRequest('/cinemas')).resolves.toEqual(payload);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].credentials).toBe('include');
  });

  it('accepts canonical data:null while preserving its envelope and metadata', async () => {
    const payload = success(null, 'req_null');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(200, payload)));

    await expect(apiRequest('/resource')).resolves.toEqual(payload);
  });

  it.each([
    ['JSON null body', null, null],
    ['unexpected object', { unexpected: true }, null],
    ['missing metadata', { data: [] }, null],
    ['missing request ID', { data: [], meta: {} }, null],
    ['ambiguous success/error', { ...success([]), error: { code: 'X' } }, null],
  ])('rejects malformed successful envelope: %s', async (_label, body, requestId) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(200, body)));

    await expect(apiRequest('/resource')).rejects.toMatchObject({
      status: 200,
      code: 'INVALID_RESPONSE',
      requestId,
    });
  });

  it.each([
    ['object', { nested: 'not-an-id' }],
    ['array', ['req_array']],
    ['malformed string', 'not-a-request-id'],
    ['missing data', 'req_body_correlation'],
  ])(
    'does not trust a %s request ID from an invalid success envelope',
    async (_label, requestId) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(200, { meta: { requestId } })));

      await expect(apiRequest('/resource')).rejects.toMatchObject({
        status: 200,
        code: 'INVALID_RESPONSE',
        requestId: null,
      });
    },
  );

  it.each([
    ['object', { nested: 'not-an-id' }],
    ['array', ['req_array']],
  ])(
    'rejects a canonical success envelope with a non-string request ID: %s',
    async (_label, requestId) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(response(200, { data: [], meta: { requestId } })),
      );

      await expect(apiRequestResult('/resource')).rejects.toMatchObject({
        status: 200,
        code: 'INVALID_RESPONSE',
        requestId: null,
      });
    },
  );

  it('preserves a canonical success payload but omits an M06.2-invalid string request ID', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(response(200, success([{ id: 'item-1' }], 'r1'))),
    );

    await expect(apiRequestResult('/resource')).resolves.toMatchObject({
      status: 200,
      requestId: null,
      data: { data: [{ id: 'item-1' }], meta: { requestId: 'r1' } },
    });
  });

  it('preserves a valid correlation ID from a canonical success envelope', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(response(200, success(null, 'req_canonical'))),
    );

    await expect(apiRequestResult('/resource')).resolves.toMatchObject({
      requestId: 'req_canonical',
      status: 200,
    });
  });

  it.each([
    ['object', { nested: 'not-an-id' }, 'HTTP_ERROR'],
    ['array', ['req_array'], 'HTTP_ERROR'],
    ['malformed string', 'invalid-request-id', 'SEAT_CONFLICT'],
  ])('does not expose an %s Request ID from an error envelope', async (_label, requestId, code) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        response(409, {
          error: { code: 'SEAT_CONFLICT', message: 'Conflict.', requestId },
        }),
      ),
    );

    await expect(apiRequest('/holds')).rejects.toMatchObject({
      status: 409,
      code,
      requestId: null,
    });
  });

  it('falls back from a malformed header ID to a valid canonical envelope ID', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          response(200, success([], 'req_body_valid'), { 'X-Request-Id': 'not-a-request-id' }),
        ),
    );

    await expect(apiRequestResult('/resource')).resolves.toMatchObject({
      requestId: 'req_body_valid',
      status: 200,
    });
  });

  it.each([
    ['legacy LF', 'req_valid\n'],
    ['legacy CR', 'req_valid\r'],
    ['UUID v4 LF', '123e4567-e89b-42d3-a456-426614174000\n'],
  ])(
    'does not treat a trailing line terminator as a valid regex end boundary: %s',
    async (_label, id) => {
      const payload = success([{ id: 'resource-1' }], id);
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(200, payload)));

      const result = await apiRequestResult('/resource');

      expect(result.requestId).toBeNull();
      expect(result.data.meta.requestId).toBe(id);
      expect(result.data.data).toEqual([{ id: 'resource-1' }]);
    },
  );

  it.each([
    ['valid M06.2 ID', 'req_204valid', 'req_204valid'],
    ['invalid short ID', 'r1', null],
  ])('validates Request ID metadata for 204: %s', async (_label, headerId, expectedId) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(response(204, undefined, { 'X-Request-Id': headerId })),
    );

    await expect(apiRequestResult('/resource', { method: 'DELETE' })).resolves.toMatchObject({
      status: 204,
      requestId: expectedId,
    });
  });

  it.each([
    ['valid M06.2 ID', 'req_304valid', 'req_304valid'],
    ['invalid short ID', 'r1', null],
  ])(
    'validates Request ID metadata for an unexpected 304: %s',
    async (_label, headerId, expectedId) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(response(304, undefined, { 'X-Request-Id': headerId })),
      );

      await expect(apiRequestResult('/resource')).rejects.toMatchObject({
        status: 304,
        code: 'NOT_MODIFIED_WITHOUT_CACHE',
        requestId: expectedId,
      });
    },
  );

  it.each([
    ['valid M06.2 ID', 'req_304cache', 'req_304cache'],
    ['invalid short ID', 'r1', null],
  ])(
    'validates Request ID metadata for a valid cached 304: %s',
    async (_label, headerId, expectedId) => {
      const cacheKey = 'seat-map-key';
      const cachedResponse = cachedRepresentation({ cacheKey });
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            response(304, undefined, { ETag: 'W/"seat-v6"', 'X-Request-Id': headerId }),
          ),
      );

      await expect(
        apiRequestResult('/showtimes/s1/seats', {
          ifNoneMatch: '"seat-v6"',
          cachedResponse,
          cacheKey,
        }),
      ).resolves.toMatchObject({ status: 304, requestId: expectedId, notModified: true });
    },
  );

  it.each([
    ['valid M06.2 ID', 'req_304etag', 'req_304etag'],
    ['invalid short ID', 'r1', null],
  ])(
    'validates Request ID metadata for an inconsistent 304 ETag: %s',
    async (_label, headerId, expectedId) => {
      const cacheKey = 'seat-map-key';
      const cachedResponse = cachedRepresentation({ cacheKey });
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            response(304, undefined, { ETag: '"seat-v7"', 'X-Request-Id': headerId }),
          ),
      );

      await expect(
        apiRequestResult('/showtimes/s1/seats', {
          ifNoneMatch: '"seat-v6"',
          cachedResponse,
          cacheKey,
        }),
      ).rejects.toMatchObject({
        status: 304,
        code: 'INCONSISTENT_NOT_MODIFIED',
        requestId: expectedId,
      });
    },
  );

  it.each([
    ['valid M06.2 ID', 'req_nonjson', 'req_nonjson'],
    ['invalid short ID', 'r1', null],
  ])(
    'validates Request ID metadata for non-JSON success: %s',
    async (_label, headerId, expectedId) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          response(200, '<html>private</html>', {
            'Content-Type': 'text/html',
            'X-Request-Id': headerId,
          }),
        ),
      );

      await expect(apiRequestResult('/resource')).rejects.toMatchObject({
        status: 200,
        code: 'INVALID_RESPONSE',
        requestId: expectedId,
      });
    },
  );

  it.each([
    ['valid M06.2 ID', 'req_httpread', 'req_httpread'],
    ['invalid short ID', 'r1', null],
  ])(
    'validates Request ID metadata when an HTTP error body read fails: %s',
    async (_label, headerId, expectedId) => {
      const failedBody = response(503, undefined, { 'X-Request-Id': headerId });
      failedBody.text.mockRejectedValue(new TypeError('private upstream body failure'));
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(failedBody));

      await expect(apiRequestResult('/resource')).rejects.toMatchObject({
        status: 503,
        code: 'HTTP_ERROR',
        requestId: expectedId,
      });
    },
  );

  it.each([
    ['valid M06.2 ID', 'req_successread', 'req_successread'],
    ['invalid short ID', 'r1', null],
  ])(
    'validates Request ID metadata when a success body read fails: %s',
    async (_label, headerId, expectedId) => {
      const failedBody = response(200, undefined, { 'X-Request-Id': headerId });
      failedBody.text.mockRejectedValue(new TypeError('private upstream body failure'));
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(failedBody));

      await expect(apiRequestResult('/resource')).rejects.toMatchObject({
        status: 0,
        code: 'NETWORK_ERROR',
        requestId: expectedId,
      });
    },
  );

  it('rejects a valid-looking success body delivered with a non-JSON media type', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        response(200, success({ safe: true }, 'req_body'), {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Request-Id': 'req_header',
        }),
      ),
    );

    await expect(apiRequest('/resource')).rejects.toMatchObject({
      status: 200,
      code: 'INVALID_RESPONSE',
      requestId: 'req_header',
    });
  });

  it.each([
    ['empty body', ''],
    ['malformed JSON', '{'],
  ])('rejects successful %s as INVALID_RESPONSE', async (_label, body) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(200, body)));

    await expect(apiRequest('/resource')).rejects.toMatchObject({
      status: 200,
      code: 'INVALID_RESPONSE',
    });
  });

  it.each([400, 422, 429])(
    'preserves canonical validation fields and request ID for HTTP %i',
    async (status) => {
      const details = [{ path: 'name', issue: 'Required' }];
      const payload = {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Safe contract message',
          details,
          requestId: 'req_body',
        },
      };
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          response(status, payload, {
            'X-Request-Id': 'req_header',
            ...(status === 429 ? { 'Retry-After': '30' } : {}),
          }),
        ),
      );

      await expect(apiRequest('/resource')).rejects.toMatchObject({
        status,
        code: 'VALIDATION_ERROR',
        message: 'Safe contract message',
        details,
        requestId: 'req_header',
        retryAfter: status === 429 ? '30' : null,
      });
    },
  );

  it('preserves a canonical business code and safe message without exposing uncontracted details', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        response(409, {
          error: {
            code: 'SEAT_CONFLICT',
            message: 'One or more seats are unavailable.',
            details: { rawHoldToken: 'not-for-ui', privateState: 'internal' },
            requestId: 'req_conflict',
          },
        }),
      ),
    );

    await expect(apiRequest('/holds')).rejects.toMatchObject({
      status: 409,
      code: 'SEAT_CONFLICT',
      message: 'One or more seats are unavailable.',
      details: undefined,
      requestId: 'req_conflict',
    });
  });

  it('rejects a validation error whose details do not match the shared strict field shape', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        response(
          422,
          {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Raw field data must not be treated as validation.',
              details: { path: 'password', issue: 'private diagnostic' },
              requestId: 'req_body',
            },
          },
          { 'X-Request-Id': 'req_header' },
        ),
      ),
    );

    await expect(apiRequest('/auth/change-password')).rejects.toMatchObject({
      status: 422,
      code: 'HTTP_ERROR',
      message: 'Yêu cầu thất bại. Vui lòng thử lại.',
      details: undefined,
      requestId: 'req_header',
    });
  });

  it('preserves canonical 5xx code and correlation while replacing message and dropping details', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        response(
          503,
          {
            error: {
              code: 'INTERNAL_ERROR',
              message: 'SELECT * FROM users; stack at internal/payment.js',
              details: { sql: 'SELECT *', upstreamBody: '<html>secret</html>' },
              requestId: 'req_body',
            },
          },
          { 'X-Request-Id': 'req_5030', 'Retry-After': '60' },
        ),
      ),
    );

    await expect(apiRequest('/resource')).rejects.toMatchObject({
      status: 503,
      code: 'INTERNAL_ERROR',
      message: 'Yêu cầu thất bại. Vui lòng thử lại.',
      details: undefined,
      requestId: 'req_5030',
      retryAfter: '60',
    });
  });

  it.each([
    ['empty', undefined],
    ['non-JSON', '<html>private proxy diagnostics</html>'],
    ['malformed JSON', '{'],
    [
      'missing canonical fields',
      { error: { message: 'select secret', details: { password: 'secret' } } },
    ],
  ])('uses safe fallback for %s error response', async (_label, body) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          response(503, body, { 'X-Request-Id': 'req_safe', 'Retry-After': '12' }),
        ),
    );

    await expect(apiRequest('/resource')).rejects.toMatchObject({
      status: 503,
      code: 'HTTP_ERROR',
      message: 'Yêu cầu thất bại. Vui lòng thử lại.',
      details: undefined,
      requestId: 'req_safe',
      retryAfter: '12',
    });
  });

  it('does not parse or expose a canonical-looking error body served as HTML', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        response(
          503,
          {
            error: {
              code: 'INTERNAL_ERROR',
              message: 'SQL password=secret',
              requestId: 'req_body',
            },
          },
          { 'Content-Type': 'text/html', 'X-Request-Id': 'req_header' },
        ),
      ),
    );

    await expect(apiRequest('/resource')).rejects.toMatchObject({
      status: 503,
      code: 'HTTP_ERROR',
      message: 'Yêu cầu thất bại. Vui lòng thử lại.',
      requestId: 'req_header',
    });
  });

  it('preserves HTTP status when reading an error body fails', async () => {
    const failedBody = response(503, undefined, {
      'X-Request-Id': 'req_stream_failure',
      'Retry-After': '10',
    });
    failedBody.text.mockRejectedValue(new TypeError('private upstream parser detail'));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(failedBody));

    await expect(apiRequest('/resource')).rejects.toMatchObject({
      status: 503,
      code: 'HTTP_ERROR',
      message: 'Yêu cầu thất bại. Vui lòng thử lại.',
      requestId: 'req_stream_failure',
      retryAfter: '10',
    });
  });

  it('returns null for 204 without parsing a response body', async () => {
    const noContent = response(204, undefined);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(noContent));

    await expect(apiRequest('/resource', { method: 'DELETE' })).resolves.toBeNull();
    expect(noContent.text).not.toHaveBeenCalled();
  });

  it('reuses a matching scoped representation on 304 without parsing a body', async () => {
    const notModified = response(304, 'must not be parsed', { ETag: 'W/"seat-v6"' });
    const data = success([{ id: 'seat-1' }], 'req_old0');
    const cacheKey = '["seat-map","session","scope-a","detail","showtime-a"]';
    const cachedResponse = cachedRepresentation({ data, etag: '"seat-v6"', cacheKey });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(notModified));

    await expect(
      apiRequestResult('/showtimes/showtime-a/seats', {
        ifNoneMatch: '"seat-v6"',
        cachedResponse,
        cacheKey,
      }),
    ).resolves.toEqual({
      data,
      status: 304,
      etag: 'W/"seat-v6"',
      requestId: null,
      retryAfter: null,
      notModified: true,
    });
    expect(notModified.text).not.toHaveBeenCalled();
    expect(fetch.mock.calls[0][1].headers.get('If-None-Match')).toBe('"seat-v6"');
  });

  it('uses the cached validator when a matching 304 omits ETag', async () => {
    const cachedResponse = cachedRepresentation({ cacheKey: 'seat-map-key' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(304, undefined)));

    await expect(
      apiRequestResult('/showtimes/s1/seats', {
        ifNoneMatch: 'W/"seat-v6"',
        cachedResponse,
        cacheKey: 'seat-map-key',
      }),
    ).resolves.toMatchObject({ status: 304, etag: '"seat-v6"', data: cachedResponse.data });
  });

  it.each([
    ['plain object / mixed case', { 'iF-nOnE-mAtCh': '"seat-v6"' }, '"seat-v6"'],
    ['Headers instance', new Headers({ 'IF-NONE-MATCH': 'W/"seat-v6"' }), 'W/"seat-v6"'],
    ['header tuple array', [['If-None-Match', '"seat-v6"']], '"seat-v6"'],
  ])(
    'validates custom %s and reuses the matching cache on 304',
    async (_label, headers, expectedTag) => {
      const cacheKey = '["seat-map","session","scope-a","detail","showtime-a"]';
      const cachedResponse = cachedRepresentation({ cacheKey });
      const fetchMock = vi
        .fn()
        .mockResolvedValue(response(304, undefined, { ETag: 'W/"seat-v6"' }));
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        apiRequestResult('/showtimes/showtime-a/seats', {
          headers,
          cachedResponse,
          cacheKey,
        }),
      ).resolves.toMatchObject({ status: 304, data: cachedResponse.data, notModified: true });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][1].headers.get('If-None-Match')).toBe(expectedTag);
    },
  );

  it.each([
    ['plain object', { 'If-None-Match': '"seat-v6"' }],
    ['Headers instance', new Headers({ 'if-none-match': '"seat-v6"' })],
    ['header tuple array', [['iF-nOnE-mAtCh', '"seat-v6"']]],
  ])('rejects custom %s without a cache before fetch', async (_label, headers) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiRequestResult('/showtimes/s1/seats', { headers })).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects conflicting explicit and custom validators before fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      apiRequestResult('/showtimes/s1/seats', {
        ifNoneMatch: '"seat-v6"',
        headers: { 'if-none-match': '"seat-v7"' },
        cachedResponse: cachedRepresentation({ cacheKey: 'seat-map-key' }),
        cacheKey: 'seat-map-key',
      }),
    ).rejects.toThrow(/must match/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects 304 if the returned ETag conflicts with the sent validator', async () => {
    const cachedResponse = cachedRepresentation({ cacheKey: 'seat-map-key' });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(response(304, undefined, { ETag: '"seat-v7"' })),
    );

    await expect(
      apiRequestResult('/showtimes/s1/seats', {
        ifNoneMatch: '"seat-v6"',
        cachedResponse,
        cacheKey: 'seat-map-key',
      }),
    ).rejects.toMatchObject({ status: 304, code: 'INCONSISTENT_NOT_MODIFIED' });
  });

  it.each([
    ['missing cached representation', { ifNoneMatch: '"seat-v6"', cacheKey: 'seat-map-key' }],
    [
      'missing validator',
      {
        cachedResponse: cachedRepresentation({ cacheKey: 'seat-map-key' }),
        cacheKey: 'seat-map-key',
      },
    ],
    [
      'different query/session key',
      {
        ifNoneMatch: '"seat-v6"',
        cachedResponse: cachedRepresentation({ cacheKey: 'other-session-key' }),
        cacheKey: 'seat-map-key',
      },
    ],
    [
      'cached ETag mismatch',
      {
        ifNoneMatch: '"seat-v7"',
        cachedResponse: cachedRepresentation({ cacheKey: 'seat-map-key' }),
        cacheKey: 'seat-map-key',
      },
    ],
    [
      'list-valued validator',
      {
        ifNoneMatch: '"seat-v6", "seat-v7"',
        cachedResponse: cachedRepresentation({ cacheKey: 'seat-map-key' }),
        cacheKey: 'seat-map-key',
      },
    ],
    [
      'wildcard validator',
      {
        ifNoneMatch: '*',
        cachedResponse: cachedRepresentation({ cacheKey: 'seat-map-key' }),
        cacheKey: 'seat-map-key',
      },
    ],
  ])('fails safely before fetch for %s', async (_label, options) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiRequestResult('/showtimes/s1/seats', options)).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not apply a conditional cache validator to a mutation', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const cachedResponse = cachedRepresentation({ cacheKey: 'seat-map-key' });

    await expect(
      apiRequestResult('/showtimes/s1/seats', {
        method: 'POST',
        ifNoneMatch: '"seat-v6"',
        cachedResponse,
        cacheKey: 'seat-map-key',
      }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a 304 that arrives without an If-None-Match request', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(304, '')));

    await expect(apiRequestResult('/resource')).rejects.toMatchObject({
      status: 304,
      code: 'NOT_MODIFIED_WITHOUT_CACHE',
    });
  });

  it('replaces a cached representation on a changed 200 response', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(response(200, success([{ id: 'new-seat' }]), { ETag: '"seat-v7"' })),
    );
    const cachedResponse = cachedRepresentation({ cacheKey: 'seat-map-key' });

    await expect(
      apiRequestResult('/showtimes/s1/seats', {
        ifNoneMatch: '"seat-v6"',
        cachedResponse,
        cacheKey: 'seat-map-key',
      }),
    ).resolves.toMatchObject({
      status: 200,
      etag: '"seat-v7"',
      data: success([{ id: 'new-seat' }]),
      notModified: false,
    });
  });

  it('preserves AbortSignal cancellation without converting it to a retryable API error', async () => {
    const controller = new AbortController();
    const abort = new DOMException('Aborted', 'AbortError');
    const fetchMock = vi.fn().mockRejectedValue(abort);
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      apiRequest('/resource', { signal: controller.signal, timeoutMs: false }),
    ).rejects.toBe(abort);
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
  });

  it('normalizes network failure without exposing the original exception text', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('private network detail')));

    await expect(apiRequest('/resource')).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
      message: expect.not.stringContaining('private network detail'),
    });
  });

  it('normalizes query parameters and required headers without creating a request ID', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(200, success([])));
    vi.stubGlobal('fetch', fetchMock);

    expect(buildQueryString({ z: 2, q: 'a b', omit: '', active: false, tag: ['B', 'A'] })).toBe(
      '?active=false&q=a+b&tag=B&tag=A&z=2',
    );
    await apiRequest('/resource', {
      query: { z: 2, page: 1 },
      accessToken: 'memory-token',
      idempotencyKey: 'attempt-1',
      holdToken: 'memory-hold-token',
      ifNoneMatch: '"seat-v6"',
      cachedResponse: cachedRepresentation({ cacheKey: 'seat-map-key' }),
      cacheKey: 'seat-map-key',
      headers: { 'X-Feature': 'seat' },
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:3001/api/v1/resource?page=1&z=2');
    expect(init.headers.get('Authorization')).toBe('Bearer memory-token');
    expect(init.headers.get('Idempotency-Key')).toBe('attempt-1');
    expect(init.headers.get('X-Hold-Token')).toBe('memory-hold-token');
    expect(init.headers.get('If-None-Match')).toBe('"seat-v6"');
    expect(init.headers.get('X-Feature')).toBe('seat');
    expect(init.headers.has('X-Request-Id')).toBe(false);
  });

  it('makes exactly one request per call and never replays an unsafe mutation', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('offline'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      apiRequest('/bookings', {
        method: 'POST',
        body: { showtimeId: 's1' },
        idempotencyKey: 'same-logical-attempt',
      }),
    ).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].headers.get('Idempotency-Key')).toBe('same-logical-attempt');
  });

  it('keeps guest lifecycle errors distinct from access-token expiry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        response(401, {
          error: {
            code: 'GUEST_SESSION_REQUIRED',
            message: 'Guest session required',
            requestId: 'req_guest',
          },
        }),
      ),
    );

    await expect(apiRequest('/seat-holds')).rejects.toMatchObject({
      code: 'GUEST_SESSION_REQUIRED',
      status: 401,
      details: undefined,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('uses only the API path and serializes a JSON body once', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(201, success({ id: 'new' })));
    vi.stubGlobal('fetch', fetchMock);

    await apiRequest('clusters', { method: 'POST', body: { name: 'North' } });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:3001/api/v1/clusters');
    expect(init.headers.get('Content-Type')).toBe('application/json');
    expect(init.body).toBe('{"name":"North"}');
  });

  it.each([
    [false, undefined, 15000],
    [true, undefined, 15000],
    [true, 320, 320],
  ])(
    'enforces the deadline with caller signal %s and timeout %s',
    async (withSignal, timeoutMs, deadline) => {
      vi.useFakeTimers();
      try {
        const caller = new AbortController();
        const remove = vi.spyOn(caller.signal, 'removeEventListener');
        const send = vi.fn(
          (_url, { signal }) =>
            new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            }),
        );
        vi.stubGlobal('fetch', send);
        const pending = apiRequest('/movies', {
          method: 'POST',
          signal: withSignal ? caller.signal : undefined,
          timeoutMs,
        });
        const check = expect(pending).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT', status: 0 });
        await vi.advanceTimersByTimeAsync(deadline - 1);
        expect(send.mock.calls[0][1].signal.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await check;
        expect(send).toHaveBeenCalledTimes(1);
        expect(caller.signal.aborted).toBe(false);
        if (withSignal) expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('propagates caller cancellation and rejects already aborted requests before fetch', async () => {
    vi.useFakeTimers();
    try {
      const caller = new AbortController();
      const remove = vi.spyOn(caller.signal, 'removeEventListener');
      const send = vi.fn(
        (_url, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
      );
      vi.stubGlobal('fetch', send);
      const pending = apiRequest('/movies', { signal: caller.signal });
      caller.abort();
      await expect(pending).rejects.toBe(caller.signal.reason);
      expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
      expect(vi.getTimerCount()).toBe(0);
      await expect(apiRequest('/movies', { signal: caller.signal, timeoutMs: 0 })).rejects.toBe(
        caller.signal.reason,
      );
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the deadline on success and allows explicit zero opt-out', async () => {
    vi.useFakeTimers();
    try {
      const caller = new AbortController();
      const remove = vi.spyOn(caller.signal, 'removeEventListener');
      const send = vi.fn().mockImplementation(() => Promise.resolve(response(200, success([]))));
      vi.stubGlobal('fetch', send);
      await apiRequest('/movies', { signal: caller.signal });
      expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
      expect(vi.getTimerCount()).toBe(0);
      await apiRequest('/movies', { signal: caller.signal, timeoutMs: 0 });
      expect(send.mock.calls[1][1].signal).toBe(caller.signal);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the deadline active while reading the JSON body', async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn(async (_url, { signal }) => {
        const res = response(200, success([]));
        res.text = () =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
        return res;
      });
      vi.stubGlobal('fetch', send);
      const check = expect(apiRequest('/movies')).rejects.toMatchObject({
        code: 'REQUEST_TIMEOUT',
      });
      await vi.advanceTimersByTimeAsync(15000);
      await check;
      expect(send).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts hung requests with REQUEST_TIMEOUT when timeoutMs elapses', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn((_url, init) => {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const pending = apiRequest('/movies', { timeoutMs: 250 });
      const assertion = expect(pending).rejects.toMatchObject({
        status: 0,
        code: 'REQUEST_TIMEOUT',
        requestId: null,
      });
      await vi.advanceTimersByTimeAsync(250);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('combines caller signal and explicit timeoutMs, and skips timer when timeoutMs is false', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn().mockResolvedValue(response(200, success([])));
    vi.stubGlobal('fetch', fetchMock);

    await apiRequest('/movies', { signal: controller.signal, timeoutMs: 5000 });
    expect(fetchMock.mock.calls[0][1].signal).not.toBe(controller.signal);

    await apiRequest('/movies', { timeoutMs: false });
    expect(fetchMock.mock.calls[1][1].signal).toBeUndefined();
  });
});
