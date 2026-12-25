import { createContext, useContext, useMemo, useReducer } from 'react';
import { Outlet } from 'react-router';
import { createIdempotencyKey } from './booking.api.js';

const BookingContext = createContext(null);

const initialState = {
  showtimeId: null,
  selectedSeatIds: [],
  activeHold: null,
  comboQuantities: {},
  holdIdempotencyKey: null,
  checkoutIdempotencyKey: null,
  notice: null,
};

function bookingReducer(state, action) {
  switch (action.type) {
    case 'INIT_SHOWTIME': {
      if (state.showtimeId === action.showtimeId) return state;
      return {
        ...initialState,
        showtimeId: action.showtimeId,
      };
    }
    case 'SET_SELECTED_SEATS':
      return {
        ...state,
        selectedSeatIds: action.seatIds,
        holdIdempotencyKey: null,
        notice: action.notice ?? null,
      };
    case 'HOLD_CREATED':
      return {
        ...state,
        showtimeId: action.hold.showtimeId,
        selectedSeatIds: action.hold.seatIds,
        activeHold: action.hold,
        holdIdempotencyKey: null,
        checkoutIdempotencyKey: null,
        notice: null,
      };
    case 'HOLD_CLEARED':
      return {
        ...state,
        selectedSeatIds: action.keepSelection ? state.selectedSeatIds : [],
        activeHold: null,
        comboQuantities: {},
        holdIdempotencyKey: null,
        checkoutIdempotencyKey: null,
        notice: action.notice ?? null,
      };
    case 'SET_COMBO_QUANTITY': {
      const next = { ...state.comboQuantities };
      if (action.quantity <= 0) {
        delete next[action.comboId];
      } else {
        next[action.comboId] = action.quantity;
      }
      return {
        ...state,
        comboQuantities: next,
        checkoutIdempotencyKey: null,
      };
    }
    case 'ENSURE_HOLD_KEY':
      return state.holdIdempotencyKey
        ? state
        : { ...state, holdIdempotencyKey: createIdempotencyKey() };
    case 'ROTATE_HOLD_KEY':
      return { ...state, holdIdempotencyKey: createIdempotencyKey() };
    case 'ENSURE_CHECKOUT_KEY':
      return state.checkoutIdempotencyKey
        ? state
        : { ...state, checkoutIdempotencyKey: createIdempotencyKey() };
    case 'ROTATE_CHECKOUT_KEY':
      return { ...state, checkoutIdempotencyKey: createIdempotencyKey() };
    case 'SET_NOTICE':
      return { ...state, notice: action.notice };
    case 'RESET':
      return initialState;
    default:
      return state;
  }
}

// Holds and selection tokens live strictly in React memory (never persisted to localStorage/sessionStorage).
export function BookingProvider({ children }) {
  const [state, dispatch] = useReducer(bookingReducer, initialState);
  const value = useMemo(() => ({ state, dispatch }), [state]);
  return <BookingContext.Provider value={value}>{children}</BookingContext.Provider>;
}

export function useBooking() {
  const context = useContext(BookingContext);
  if (!context) {
    throw new Error('useBooking must be used inside BookingProvider');
  }
  return context;
}

export function BookingLayout() {
  return (
    <BookingProvider>
      <Outlet />
    </BookingProvider>
  );
}
