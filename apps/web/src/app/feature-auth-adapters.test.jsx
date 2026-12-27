// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { AuthContext, useAuth } from './auth-context.js';
import { AuthRuntimeContext } from '../features/auth/auth-runtime-context.jsx';
import { MemberAuthBridge, PublicBookingBoundary } from './feature-auth-adapters.jsx';

afterEach(cleanup);
function Probe({ id = 'member' }) {
  const auth = useAuth();
  return (
    <output data-testid={id}>
      {JSON.stringify({
        token: auth.accessToken,
        scope: auth.sessionScope,
        user: auth.user,
        authenticated: auth.isAuthenticated,
      })}
    </output>
  );
}
function fixture(runtime) {
  return (
    <AuthContext.Provider value={{ accessToken: 'memory-fixture', sessionScope: 'session-A' }}>
      <AuthRuntimeContext.Provider value={runtime}>
        <MemberAuthBridge>
          <Probe />
          <PublicBookingBoundary>
            <Probe id="guest" />
          </PublicBookingBoundary>
        </MemberAuthBridge>
      </AuthRuntimeContext.Provider>
    </AuthContext.Provider>
  );
}
it('bridges server Auth runtime user changes without replacing the session scope', () => {
  const first = {
    isAuthenticated: true,
    status: 'authenticated',
    user: { id: 'A', roles: ['customer'] },
  };
  const view = render(fixture(first));
  expect(JSON.parse(screen.getByTestId('member').textContent)).toEqual({
    token: 'memory-fixture',
    scope: 'session-A',
    user: first.user,
    authenticated: true,
  });
  view.rerender(fixture({ ...first, user: { id: 'A', roles: ['staff'] } }));
  expect(JSON.parse(screen.getByTestId('member').textContent).user.roles).toEqual(['staff']);
});
it('passes an accepted customer session through the booking boundary', () => {
  render(
    fixture({
      isAuthenticated: true,
      status: 'authenticated',
      user: { id: 'A', roles: ['customer'] },
    }),
  );
  expect(JSON.parse(screen.getByTestId('guest').textContent)).toEqual({
    token: 'memory-fixture',
    scope: 'session-A',
    user: { id: 'A', roles: ['customer'] },
    authenticated: true,
  });
  expect(JSON.parse(screen.getByTestId('member').textContent).token).toBe('memory-fixture');
});

it('keeps anonymous guest proof paths free of authenticated ticket context', () => {
  render(
    fixture({
      isAuthenticated: false,
      status: 'anonymous',
      user: null,
    }),
  );
  expect(JSON.parse(screen.getByTestId('guest').textContent)).toEqual({
    token: null,
    scope: null,
    user: null,
    authenticated: false,
  });
});
it('does not expose a stale user while Auth runtime initializes or expires', () => {
  render(fixture({ isAuthenticated: false, status: 'expired', user: { id: 'old-user' } }));
  expect(JSON.parse(screen.getByTestId('member').textContent).user).toBeNull();
  expect(JSON.parse(screen.getByTestId('guest').textContent).token).toBeNull();
});

it('waits for session restoration before letting booking issue guest requests', () => {
  const view = render(fixture({ status: 'initializing', isAuthenticated: false }));
  expect(screen.queryByTestId('guest')).toBeNull();
  view.rerender(fixture({ status: 'anonymous', isAuthenticated: false }));
  expect(screen.getByTestId('guest')).toBeTruthy();
});
