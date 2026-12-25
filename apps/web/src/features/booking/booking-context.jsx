import { useMemo, useReducer } from 'react';
import { Outlet } from 'react-router';
import { BookingContext, bookingReducer, initialState } from './booking-context.js';

// Holds and selection tokens live strictly in React memory (never persisted to localStorage/sessionStorage).
export function BookingProvider({ children }) {
  const [state, dispatch] = useReducer(bookingReducer, initialState);
  const value = useMemo(() => ({ state, dispatch }), [state]);
  return <BookingContext.Provider value={value}>{children}</BookingContext.Provider>;
}

export function BookingLayout() {
  return (
    <BookingProvider>
      <Outlet />
    </BookingProvider>
  );
}
