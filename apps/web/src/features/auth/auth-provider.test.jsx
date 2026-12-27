// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { apiRequest } from '../../lib/api-client.js';
import { AppProviders } from '../../app/providers.jsx';
import { useAuthRuntime } from './auth-runtime-context.jsx';

function envelope(data) {
  return { data, meta: { requestId: 'req_auth_01' } };
}

function response(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'Content-Type': 'application/json' }),
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  };
}

const user = {
  id: '0ba1d8ef-83e2-4b71-87b4-00cdd2e42bd4',
  email: 'khoa@example.test',
  fullName: 'Võ Minh Khoa',
  status: 'ACTIVE',
  roles: ['customer'],
};
const tokenResponse = (accessToken) => ({ accessToken, tokenType: 'Bearer', expiresIn: 900, user });

function installBroadcastChannel({ constructorError, postMessageError } = {}) {
  const channels = [];
  class MockBroadcastChannel {
    constructor(name) {
      if (constructorError) throw constructorError;
      this.name = name;
      this.closed = false;
      this.sent = [];
      channels.push(this);
    }
    postMessage(data) {
      if (postMessageError) throw postMessageError;
      this.sent.push(data);
      for (const channel of channels) {
        if (!channel.closed && channel !== this && channel.name === this.name) {
          channel.onmessage?.({ data: { ...data } });
        }
      }
    }
    close() {
      this.closed = true;
    }
  }
  vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);
  return channels;
}

function installLocks(
  request = (_name, _options, callback) => callback(),
  { broadcastChannel = true } = {},
) {
  if (broadcastChannel) installBroadcastChannel();
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: vi.fn(request) },
  });
  return navigator.locks;
}

function AuthProbe() {
  const auth = useAuthRuntime();
  return (
    <>
      <output data-testid="auth-status">{auth.status}</output>
      <output data-testid="auth-error">{auth.error?.code ?? 'none'}</output>
      <output data-testid="auth-token">{auth.accessToken ?? 'none'}</output>
      <output data-testid="auth-scope">{auth.sessionScope ?? 'none'}</output>
      <button
        type="button"
        onClick={() =>
          auth.login({ email: user.email, password: 'Long test passphrase 123!' }).catch(() => {})
        }
      >
        Login
      </button>
      <button
        type="button"
        onClick={async () => {
          try {
            const [first, second] = await Promise.all([
              apiRequest('/users/me', { accessToken: auth.accessToken }),
              apiRequest('/users/me', { accessToken: auth.accessToken }),
            ]);
            document.querySelector('[data-testid="operation-result"]').textContent =
              `${first.data.id}:${second.data.id}`;
          } catch (error) {
            document.querySelector('[data-testid="operation-result"]').textContent = error.code;
          }
        }}
      >
        Run safe reads
      </button>
      <button
        type="button"
        onClick={async () => {
          try {
            await apiRequest('/users/me', {
              method: 'PATCH',
              body: { fullName: 'Khoa' },
              accessToken: auth.accessToken,
            });
            document.querySelector('[data-testid="operation-result"]').textContent =
              'unexpected-success';
          } catch (error) {
            document.querySelector('[data-testid="operation-result"]').textContent = error.code;
          }
        }}
      >
        Run mutation
      </button>
      <button type="button" onClick={() => auth.logout()}>
        Logout
      </button>
      <output data-testid="operation-result">none</output>
    </>
  );
}

function mount({ initializeAuth = false } = {}) {
  render(
    <StrictMode>
      <AppProviders initializeAuth={initializeAuth}>
        <AuthProbe />
      </AppProviders>
    </StrictMode>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  try {
    delete navigator.locks;
  } catch {
    // JSDOM may expose a non-configurable browser property.
  }
  localStorage.clear();
  sessionStorage.clear();
});

it('keeps the access token in memory and sends credentialed login to M07', async () => {
  const locks = installLocks();
  const fetchMock = vi
    .fn()
    .mockResolvedValue(response(200, envelope(tokenResponse('memory-token-a'))));
  vi.stubGlobal('fetch', fetchMock);
  mount();

  fireEvent.click(screen.getByRole('button', { name: 'Login' }));
  await waitFor(() => expect(screen.getByTestId('auth-status').textContent).toBe('authenticated'));
  expect(screen.getByTestId('auth-token').textContent).toBe('memory-token-a');
  expect(fetchMock.mock.calls[0][0]).toContain('/auth/login');
  expect(fetchMock.mock.calls[0][1].credentials).toBe('include');
  expect(locks.request).toHaveBeenCalledWith(
    'cinebook-auth-session-mutation-v1',
    { mode: 'exclusive' },
    expect.any(Function),
  );
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
});

it('single-flights concurrent safe reads through one refresh and replays each once', async () => {
  installLocks();
  let oldTokenGets = 0;
  let refreshCount = 0;
  const fetchMock = vi.fn(async (url, init) => {
    if (url.endsWith('/auth/login'))
      return response(200, envelope(tokenResponse('memory-token-a')));
    if (url.endsWith('/auth/refresh')) {
      refreshCount += 1;
      return response(200, envelope(tokenResponse('memory-token-b')));
    }
    if (
      url.endsWith('/users/me') &&
      init.headers.get('Authorization') === 'Bearer memory-token-a'
    ) {
      oldTokenGets += 1;
      return response(401, {
        error: { code: 'UNAUTHENTICATED', message: 'expired', requestId: 'req_old' },
      });
    }
    return response(200, envelope(user));
  });
  vi.stubGlobal('fetch', fetchMock);
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Login' }));
  await waitFor(() => expect(screen.getByTestId('auth-token').textContent).toBe('memory-token-a'));
  const originalSessionScope = screen.getByTestId('auth-scope').textContent;

  fireEvent.click(screen.getByRole('button', { name: 'Run safe reads' }));
  await waitFor(() =>
    expect(screen.getByTestId('operation-result').textContent).toBe(`${user.id}:${user.id}`),
  );
  expect(oldTokenGets).toBe(2);
  expect(refreshCount).toBe(1);
  expect(screen.getByTestId('auth-token').textContent).toBe('memory-token-b');
  expect(screen.getByTestId('auth-scope').textContent).toBe(originalSessionScope);
});

it('never refreshes or replays a pending account A GET after login replaces the session with B', async () => {
  installLocks();
  const pendingReads = [];
  let loginCount = 0;
  const fetchMock = vi.fn((url, init) => {
    if (url.endsWith('/auth/login')) {
      loginCount += 1;
      return Promise.resolve(response(200, envelope(tokenResponse(`memory-token-${loginCount}`))));
    }
    if (url.endsWith('/users/me')) {
      return new Promise((resolve) => pendingReads.push({ resolve, init }));
    }
    if (url.endsWith('/auth/logout'))
      return Promise.resolve({
        status: 204,
        ok: true,
        headers: new Headers(),
        text: async () => '',
      });
    if (url.endsWith('/auth/refresh'))
      return Promise.resolve(response(200, envelope(tokenResponse('unexpected-refreshed-token'))));
    throw new Error('Unexpected Auth request: ' + url);
  });
  vi.stubGlobal('fetch', fetchMock);
  mount();

  fireEvent.click(screen.getByRole('button', { name: 'Login' }));
  await waitFor(() => expect(screen.getByTestId('auth-token').textContent).toBe('memory-token-1'));
  const scopeA = screen.getByTestId('auth-scope').textContent;
  fireEvent.click(screen.getByRole('button', { name: 'Run safe reads' }));
  await waitFor(() => expect(pendingReads).toHaveLength(2));

  fireEvent.click(screen.getByRole('button', { name: 'Login' }));
  await waitFor(() => expect(screen.getByTestId('auth-token').textContent).toBe('memory-token-2'));
  expect(screen.getByTestId('auth-scope').textContent).not.toBe(scopeA);
  for (const pending of pendingReads) {
    pending.resolve(
      response(401, {
        error: { code: 'UNAUTHENTICATED', message: 'expired', requestId: 'req_session_swap' },
      }),
    );
  }

  await waitFor(() =>
    expect(screen.getByTestId('operation-result').textContent).toBe('AUTH_SESSION_CHANGED'),
  );
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/auth/refresh'))).toHaveLength(0);
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/users/me'))).toHaveLength(2);
  expect(
    pendingReads.every(({ init }) => init.headers.get('Authorization') === 'Bearer memory-token-1'),
  ).toBe(true);
});

it('refreshes the session after a mutation 401 but never replays that mutation', async () => {
  installLocks();
  const fetchMock = vi.fn(async (url, init) => {
    if (url.endsWith('/auth/login'))
      return response(200, envelope(tokenResponse('memory-token-a')));
    if (url.endsWith('/auth/refresh'))
      return response(200, envelope(tokenResponse('memory-token-b')));
    if (url.endsWith('/users/me') && init.method === 'PATCH')
      return response(401, {
        error: { code: 'UNAUTHENTICATED', message: 'expired', requestId: 'req_old' },
      });
    return response(200, envelope(user));
  });
  vi.stubGlobal('fetch', fetchMock);
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Login' }));
  await waitFor(() => expect(screen.getByTestId('auth-token').textContent).toBe('memory-token-a'));

  fireEvent.click(screen.getByRole('button', { name: 'Run mutation' }));
  await waitFor(() => expect(screen.getByTestId('auth-token').textContent).toBe('memory-token-b'));
  expect(screen.getByTestId('operation-result').textContent).toBe('UNAUTHENTICATED');
  expect(
    fetchMock.mock.calls.filter(
      ([url, init]) => url.endsWith('/users/me') && init.method === 'PATCH',
    ),
  ).toHaveLength(1);
});

it('does not restore a session when logout wins a race with an in-flight refresh', async () => {
  let lockTail = Promise.resolve();
  installLocks((_name, _options, callback) => {
    const current = lockTail.then(callback);
    lockTail = current.catch(() => {});
    return current;
  });
  let resolveRefresh;
  const fetchMock = vi.fn((url) => {
    if (url.endsWith('/auth/login'))
      return Promise.resolve(response(200, envelope(tokenResponse('memory-token-a'))));
    if (url.endsWith('/users/me'))
      return Promise.resolve(
        response(401, {
          error: { code: 'UNAUTHENTICATED', message: 'expired', requestId: 'req_old' },
        }),
      );
    if (url.endsWith('/auth/refresh'))
      return new Promise((resolve) => {
        resolveRefresh = () => resolve(response(200, envelope(tokenResponse('late-token'))));
      });
    if (url.endsWith('/auth/logout'))
      return Promise.resolve({
        status: 204,
        ok: true,
        headers: new Headers(),
        text: async () => '',
      });
    return Promise.resolve(response(200, envelope(user)));
  });
  vi.stubGlobal('fetch', fetchMock);
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Login' }));
  await waitFor(() => expect(screen.getByTestId('auth-token').textContent).toBe('memory-token-a'));
  fireEvent.click(screen.getByRole('button', { name: 'Run safe reads' }));
  await waitFor(() => expect(resolveRefresh).toBeTypeOf('function'));
  fireEvent.click(screen.getByRole('button', { name: 'Logout' }));
  await waitFor(() => expect(screen.getByTestId('auth-token').textContent).toBe('none'));
  resolveRefresh();
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/auth/logout'))).toBe(true),
  );
  await waitFor(() => expect(screen.getByTestId('auth-status').textContent).toBe('anonymous'));
  expect(screen.getByTestId('auth-token').textContent).toBe('none');
});

it('keeps local logout complete and reports a server logout failure without restoring the token', async () => {
  installLocks();
  const fetchMock = vi.fn(async (url) => {
    if (url.endsWith('/auth/login'))
      return response(200, envelope(tokenResponse('memory-token-a')));
    if (url.endsWith('/auth/logout'))
      return response(503, {
        error: { code: 'SERVICE_UNAVAILABLE', message: 'offline', requestId: 'req_logout_offline' },
      });
    throw new Error('Unexpected Auth request: ' + url);
  });
  vi.stubGlobal('fetch', fetchMock);
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Login' }));
  await waitFor(() => expect(screen.getByTestId('auth-token').textContent).toBe('memory-token-a'));

  fireEvent.click(screen.getByRole('button', { name: 'Logout' }));
  await waitFor(() =>
    expect(screen.getByTestId('auth-error').textContent).toBe('SERVICE_UNAVAILABLE'),
  );
  expect(screen.getByTestId('auth-status').textContent).toBe('anonymous');
  expect(screen.getByTestId('auth-token').textContent).toBe('none');
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/auth/logout'))).toHaveLength(1);
});

it('marks a refresh-token reuse response as an expired and revoked session', async () => {
  installLocks();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      response(401, {
        error: {
          code: 'REFRESH_REUSE_DETECTED',
          message: 'refresh family revoked',
          requestId: 'req_reuse_01',
        },
      }),
    ),
  );
  mount({ initializeAuth: true });

  await waitFor(() => expect(screen.getByTestId('auth-status').textContent).toBe('expired'));
  expect(screen.getByTestId('auth-token').textContent).toBe('none');
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
});

it('fails closed before refresh when Web Locks are unavailable', async () => {
  installBroadcastChannel();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  mount({ initializeAuth: true });

  await waitFor(() =>
    expect(screen.getByTestId('auth-status').textContent).toBe('coordination-unavailable'),
  );
  expect(fetchMock).not.toHaveBeenCalled();
  expect(screen.getByTestId('auth-token').textContent).toBe('none');
});

it('fails closed when BroadcastChannel is missing or cannot initialize', async () => {
  installBroadcastChannel();
  vi.stubGlobal('BroadcastChannel', undefined);
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  mount({ initializeAuth: true });
  await waitFor(() =>
    expect(screen.getByTestId('auth-status').textContent).toBe('coordination-unavailable'),
  );
  expect(fetchMock).not.toHaveBeenCalled();
  cleanup();

  installBroadcastChannel({ constructorError: new Error('channel init failed') });
  mount({ initializeAuth: true });
  await waitFor(() =>
    expect(screen.getByTestId('auth-status').textContent).toBe('coordination-unavailable'),
  );
  expect(fetchMock).not.toHaveBeenCalled();
});

it('fails closed and best-effort revokes the cookie session when channel delivery fails', async () => {
  installBroadcastChannel({ postMessageError: new Error('post failed') });
  installLocks(undefined, { broadcastChannel: false });
  const fetchMock = vi.fn(async (url) => {
    if (url.endsWith('/auth/login'))
      return response(200, envelope(tokenResponse('memory-token-a')));
    if (url.endsWith('/auth/logout')) {
      return { status: 204, ok: true, headers: new Headers(), text: async () => '' };
    }
    return response(200, envelope(user));
  });
  vi.stubGlobal('fetch', fetchMock);
  mount();

  fireEvent.click(screen.getByRole('button', { name: 'Login' }));
  await waitFor(() =>
    expect(screen.getByTestId('auth-status').textContent).toBe('coordination-unavailable'),
  );
  expect(screen.getByTestId('auth-token').textContent).toBe('none');
  expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/auth/logout'))).toBe(true);
});

it('propagates session replacement and logout across tabs without broadcasting secrets', async () => {
  const channels = installBroadcastChannel();
  installLocks(undefined, { broadcastChannel: false });
  const fetchMock = vi.fn(async (url) => {
    if (url.endsWith('/auth/login'))
      return response(200, envelope(tokenResponse('memory-token-a')));
    if (url.endsWith('/auth/refresh'))
      return response(200, envelope(tokenResponse('memory-token-b')));
    if (url.endsWith('/auth/logout')) {
      return { status: 204, ok: true, headers: new Headers(), text: async () => '' };
    }
    return response(200, envelope(user));
  });
  vi.stubGlobal('fetch', fetchMock);

  render(
    <>
      <AppProviders initializeAuth={false}>
        <AuthProbe />
      </AppProviders>
      <AppProviders initializeAuth={false}>
        <AuthProbe />
      </AppProviders>
    </>,
  );

  fireEvent.click(screen.getAllByRole('button', { name: 'Login' })[0]);
  await waitFor(() =>
    expect(screen.getAllByTestId('auth-token')[1].textContent).toBe('memory-token-b'),
  );
  expect(channels.flatMap((channel) => channel.sent)).toEqual(
    expect.arrayContaining([expect.objectContaining({ type: 'session-replaced' })]),
  );
  for (const message of channels.flatMap((channel) => channel.sent)) {
    expect(Object.keys(message).sort()).toEqual(['timestamp', 'type']);
    expect(JSON.stringify(message)).not.toContain('memory-token');
  }

  fireEvent.click(screen.getAllByRole('button', { name: 'Logout' })[0]);
  await waitFor(() => expect(screen.getAllByTestId('auth-token')[1].textContent).toBe('none'));
  expect(screen.getAllByTestId('auth-status')[1].textContent).toBe('anonymous');
});

it.each([200, 401])(
  'clears the old session immediately and isolates its pending refresh with status %s during tab replacement',
  async (status) => {
    const channels = installBroadcastChannel();
    installLocks(undefined, { broadcastChannel: false });
    const pending = Promise.withResolvers();
    let refreshCount = 0;
    const fetchMock = vi.fn((url) => {
      if (url.endsWith('/auth/login'))
        return Promise.resolve(response(200, envelope(tokenResponse('old-token'))));
      if (url.endsWith('/auth/refresh'))
        return ++refreshCount === 1
          ? pending.promise
          : Promise.resolve(response(200, envelope(tokenResponse('replacement-token'))));
      return Promise.resolve(
        response(401, {
          error: { code: 'UNAUTHENTICATED', message: 'expired', requestId: 'req_old' },
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Login' }));
    await waitFor(() => expect(screen.getByTestId('auth-token').textContent).toBe('old-token'));
    const oldScope = screen.getByTestId('auth-scope').textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Run safe reads' }));
    await waitFor(() => expect(refreshCount).toBe(1));
    act(() =>
      channels
        .findLast((channel) => !channel.closed)
        .onmessage({ data: { type: 'session-replaced' } }),
    );
    expect(screen.getByTestId('auth-token').textContent).toBe('none');
    expect(screen.getByTestId('auth-scope').textContent).toBe('none');
    expect(screen.getByTestId('auth-status').textContent).toBe('initializing');
    await act(async () =>
      pending.resolve(
        status === 200
          ? response(200, envelope(tokenResponse('obsolete-token')))
          : response(401, {
              error: { code: 'UNAUTHENTICATED', message: 'expired', requestId: 'req_old' },
            }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId('auth-token').textContent).toBe('replacement-token'),
    );
    expect(screen.getByTestId('auth-scope').textContent).not.toBe(oldScope);
    expect(refreshCount).toBe(2);
  },
);

it('keeps failed cross-tab restoration anonymous instead of retaining the old token', async () => {
  const channels = installBroadcastChannel();
  installLocks(undefined, { broadcastChannel: false });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) =>
      url.endsWith('/auth/login')
        ? response(200, envelope(tokenResponse('old-token')))
        : response(401, {
            error: { code: 'UNAUTHENTICATED', message: 'expired', requestId: 'req_old' },
          }),
    ),
  );
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Login' }));
  await waitFor(() => expect(screen.getByTestId('auth-token').textContent).toBe('old-token'));
  act(() =>
    channels
      .findLast((channel) => !channel.closed)
      .onmessage({ data: { type: 'session-replaced' } }),
  );
  await waitFor(() => expect(screen.getByTestId('auth-status').textContent).toBe('anonymous'));
  expect(screen.getByTestId('auth-token').textContent).toBe('none');
  expect(screen.getByTestId('auth-scope').textContent).toBe('none');
});
