// @vitest-environment jsdom
import { useState } from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthContext } from './auth-context.js';
import {
  AdminCinemasRoute,
  AdminRoomsRoute,
  AdminPricingRoute,
  AdminCombosRoute,
} from './tv2-admin-route-adapters.jsx';
function Probe({ accessToken }) {
  const [draft, setDraft] = useState(0);
  return (
    <button onClick={() => setDraft(draft + 1)}>
      {accessToken}:{draft}
    </button>
  );
}
vi.mock('../features/cinemas/index.js', () => ({
  CinemasAdminPage: (props) => <Probe {...props} />,
}));
vi.mock('../features/rooms/index.js', () => ({ RoomsAdminPage: (props) => <Probe {...props} /> }));
vi.mock('../features/pricing/index.js', () => ({
  PricingAdminPage: (props) => <Probe {...props} />,
}));
vi.mock('../features/combos/index.js', () => ({
  CombosAdminPage: (props) => <Probe {...props} />,
}));
afterEach(cleanup);
it.each([AdminCinemasRoute, AdminRoomsRoute, AdminPricingRoute, AdminCombosRoute])(
  'resets %s feature draft on a new session while preserving draft during token refresh',
  (Page) => {
    const view = (token, scope) => (
      <AuthContext.Provider value={{ accessToken: token, sessionScope: scope }}>
        <Page />
      </AuthContext.Provider>
    );
    const { rerender } = render(view('token-A', 'session-A'));
    fireEvent.click(screen.getByRole('button'));
    rerender(view('refreshed-A', 'session-A'));
    expect(screen.getByRole('button').textContent).toBe('refreshed-A:1');
    rerender(view('token-B', 'session-B'));
    expect(screen.getByRole('button').textContent).toBe('token-B:0');
  },
);
