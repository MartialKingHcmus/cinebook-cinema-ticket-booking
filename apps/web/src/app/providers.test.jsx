// @vitest-environment jsdom
import { StrictMode, useEffect, useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { useAuth } from './auth-context.js';
import { AppProviders } from './providers.jsx';

function SessionProbe({ onClient }) {
  const auth = useAuth();
  const queryClient = useQueryClient();

  useEffect(() => {
    onClient(queryClient);
  }, [onClient, queryClient]);

  return (
    <>
      <output data-testid="access-token">{auth.accessToken ?? 'none'}</output>
      <output data-testid="session-scope">{auth.sessionScope ?? 'none'}</output>
      <button type="button" onClick={() => auth.startSession('fixture-access-token')}>
        Start session
      </button>
      <button type="button" onClick={() => auth.setAccessToken('fixture-access-token')}>
        Set access token
      </button>
      <button type="button" onClick={() => auth.refreshAccessToken('rotated-access-token')}>
        Refresh access token
      </button>
      <button type="button" onClick={() => auth.setAccessToken((current) => current)}>
        Keep access token
      </button>
      <button type="button" onClick={() => auth.startSession('replacement-access-token')}>
        Replace session
      </button>
      <button type="button" onClick={auth.endSession}>
        End session
      </button>
    </>
  );
}

function LateMutationProbe({ onClient, onMutationStart, onMutationSuccess }) {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const [result, setResult] = useState('none');
  const mutation = useMutation({
    mutationFn: () => new Promise((resolve) => onMutationStart(resolve)),
    onSuccess: (data) => {
      queryClient.setQueryData(['late-mutation-result'], data);
      setResult(data);
      onMutationSuccess(data);
    },
  });

  useEffect(() => {
    onClient(queryClient);
  }, [onClient, queryClient]);

  return (
    <>
      <output data-testid="late-session">{auth.accessToken ?? 'none'}</output>
      <output data-testid="late-mutation-result">{result}</output>
      <button type="button" onClick={() => auth.startSession('session-A-token')}>
        Start mutation session A
      </button>
      <button type="button" onClick={() => auth.startSession('session-B-token')}>
        Start mutation session B
      </button>
      <button type="button" onClick={() => mutation.mutate()}>
        Start deferred mutation
      </button>
    </>
  );
}

function mount() {
  const clients = [];
  const onClient = (queryClient) => clients.push(queryClient);
  render(
    <StrictMode>
      <AppProviders initializeAuth={false}>
        <SessionProbe onClient={onClient} />
      </AppProviders>
    </StrictMode>,
  );
  return clients;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

it('starts anonymous and never persists the access token or session scope', async () => {
  const clients = mount();
  expect(screen.getByTestId('access-token').textContent).toBe('none');
  expect(screen.getByTestId('session-scope').textContent).toBe('none');

  fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
  expect(screen.getByTestId('access-token').textContent).toBe('fixture-access-token');
  const scope = screen.getByTestId('session-scope').textContent;
  expect(scope).toMatch(/^[a-f0-9]{32}$/);
  expect(scope).not.toContain('fixture-access-token');
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
  await waitFor(() => expect(clients.length).toBeGreaterThan(1));
});

it('preserves the existing setAccessToken interface without rotating an unchanged token', async () => {
  const clients = mount();
  await waitFor(() => expect(clients.length).toBeGreaterThan(0));
  const anonymousClient = clients.at(-1);

  fireEvent.click(screen.getByRole('button', { name: 'Set access token' }));
  await waitFor(() => expect(clients.at(-1)).not.toBe(anonymousClient));
  const sessionClient = clients.at(-1);
  const sessionScope = screen.getByTestId('session-scope').textContent;
  expect(screen.getByTestId('access-token').textContent).toBe('fixture-access-token');

  fireEvent.click(screen.getByRole('button', { name: 'Keep access token' }));
  expect(clients.at(-1)).toBe(sessionClient);
  expect(screen.getByTestId('session-scope').textContent).toBe(sessionScope);
});

it('keeps the active query client and cache scope across an access-token refresh', async () => {
  const clients = mount();
  await waitFor(() => expect(clients.length).toBeGreaterThan(0));
  fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
  await waitFor(() =>
    expect(screen.getByTestId('access-token').textContent).toBe('fixture-access-token'),
  );
  const sessionClient = clients.at(-1);
  const sessionScope = screen.getByTestId('session-scope').textContent;
  sessionClient.setQueryData(['private', sessionScope], 'still scoped');

  fireEvent.click(screen.getByRole('button', { name: 'Refresh access token' }));

  expect(screen.getByTestId('access-token').textContent).toBe('rotated-access-token');
  expect(screen.getByTestId('session-scope').textContent).toBe(sessionScope);
  expect(clients.at(-1)).toBe(sessionClient);
  expect(sessionClient.getQueryData(['private', sessionScope])).toBe('still scoped');
});

it('replaces the query client and clears the previous cache on session transitions', async () => {
  const clients = mount();
  await waitFor(() => expect(clients.length).toBeGreaterThan(0));
  const anonymousClient = clients.at(-1);

  fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
  await waitFor(() => expect(clients.at(-1)).not.toBe(anonymousClient));
  const firstSessionClient = clients.at(-1);
  const firstScope = screen.getByTestId('session-scope').textContent;
  firstSessionClient.setQueryData(['private', firstScope], { name: 'private fixture' });

  fireEvent.click(screen.getByRole('button', { name: 'Replace session' }));
  await waitFor(() => expect(clients.at(-1)).not.toBe(firstSessionClient));
  expect(firstSessionClient.getQueryData(['private', firstScope])).toBeUndefined();
  expect(screen.getByTestId('session-scope').textContent).not.toBe(firstScope);

  const replacementClient = clients.at(-1);
  fireEvent.click(screen.getByRole('button', { name: 'End session' }));
  await waitFor(() => expect(clients.at(-1)).not.toBe(replacementClient));
  expect(screen.getByTestId('access-token').textContent).toBe('none');
  expect(screen.getByTestId('session-scope').textContent).toBe('none');
  expect(replacementClient.getQueryCache().getAll()).toHaveLength(0);
});

it('cancels in-flight queries before retiring an actor-scoped cache', async () => {
  const clients = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
  await waitFor(() => expect(clients.length).toBeGreaterThan(1));
  const currentClient = clients.at(-1);
  let aborted = false;
  const query = currentClient.fetchQuery({
    queryKey: ['private', screen.getByTestId('session-scope').textContent],
    queryFn: ({ signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            aborted = true;
            reject(new DOMException('Query cancelled', 'AbortError'));
          },
          { once: true },
        );
      }),
  });
  void query.catch(() => {});

  fireEvent.click(screen.getByRole('button', { name: 'End session' }));
  await waitFor(() => expect(aborted).toBe(true));
  expect(currentClient.getQueryCache().getAll()).toHaveLength(0);
});
it('keeps a late query that ignores AbortSignal out of the replacement client', async () => {
  const clients = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
  await waitFor(() => expect(clients.at(-1)).toBeDefined());
  const oldClient = clients.at(-1);
  const scope = screen.getByTestId('session-scope').textContent;
  const queryKey = ['private', scope, 'late-ignored-signal'];
  let resolveQuery;
  const request = oldClient.fetchQuery({
    queryKey,
    queryFn: () =>
      new Promise((resolve) => {
        resolveQuery = resolve;
      }),
  });
  void request.catch(() => {});
  await waitFor(() => expect(resolveQuery).toBeTypeOf('function'));

  fireEvent.click(screen.getByRole('button', { name: 'End session' }));
  await waitFor(() => expect(clients.at(-1)).not.toBe(oldClient));
  const anonymousClient = clients.at(-1);
  resolveQuery('late private response');
  await waitFor(() => expect(oldClient.getQueryCache().getAll()).toHaveLength(0));
  expect(oldClient.getQueryData(queryKey)).toBeUndefined();
  expect(anonymousClient.getQueryData(queryKey)).toBeUndefined();
});

it('keeps a late mutation callback on the retired session subtree', async () => {
  const clients = [];
  let resolveMutation;
  const onMutationSuccess = vi.fn();
  render(
    <StrictMode>
      <AppProviders initializeAuth={false}>
        <LateMutationProbe
          onClient={(client) => clients.push(client)}
          onMutationStart={(resolve) => {
            resolveMutation = resolve;
          }}
          onMutationSuccess={onMutationSuccess}
        />
      </AppProviders>
    </StrictMode>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Start mutation session A' }));
  await waitFor(() =>
    expect(screen.getByTestId('late-session').textContent).toBe('session-A-token'),
  );
  const clientA = clients.at(-1);
  fireEvent.click(screen.getByRole('button', { name: 'Start deferred mutation' }));
  await waitFor(() => expect(resolveMutation).toBeTypeOf('function'));

  fireEvent.click(screen.getByRole('button', { name: 'Start mutation session B' }));
  await waitFor(() =>
    expect(screen.getByTestId('late-session').textContent).toBe('session-B-token'),
  );
  const clientB = clients.at(-1);
  expect(clientB).not.toBe(clientA);
  expect(screen.getByTestId('late-mutation-result').textContent).toBe('none');

  resolveMutation('late result from A');
  await waitFor(() => expect(onMutationSuccess).toHaveBeenCalledWith('late result from A'));
  expect(screen.getByTestId('late-mutation-result').textContent).toBe('none');
  expect(clientB.getQueryData(['late-mutation-result'])).toBeUndefined();
});
