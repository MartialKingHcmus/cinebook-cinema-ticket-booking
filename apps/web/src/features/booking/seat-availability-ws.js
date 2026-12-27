import { useEffect, useRef, useState } from 'react';
import { isValidUuid } from './booking.helpers.js';

const WS_RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];
const DEFAULT_API_BASE_URL = 'http://localhost:3001/api/v1';

export function resolveSeatAvailabilityWsUrl(
  showtimeId,
  {
    apiBaseUrl = import.meta.env.VITE_API_BASE_URL || DEFAULT_API_BASE_URL,
    wsBaseUrl = import.meta.env.VITE_WS_BASE_URL || '',
  } = {},
) {
  if (!isValidUuid(showtimeId)) return null;
  const normalizedShowtimeId = showtimeId.trim().toLowerCase();
  const originHint =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173';
  const rawBase = wsBaseUrl?.trim() || apiBaseUrl?.trim() || DEFAULT_API_BASE_URL;
  try {
    const parsed = new URL(rawBase, originHint);
    const protocol = parsed.protocol === 'https:' || parsed.protocol === 'wss:' ? 'wss:' : 'ws:';
    return `${protocol}//${parsed.host}/ws/v1/showtimes/${encodeURIComponent(normalizedShowtimeId)}/seats`;
  } catch {
    return null;
  }
}

export function useSeatAvailabilitySocket({
  showtimeId,
  enabled = true,
  onChanged,
  onReconnected,
  wsFactory,
} = {}) {
  const [status, setStatus] = useState('idle');
  const onChangedRef = useRef(onChanged);
  const onReconnectedRef = useRef(onReconnected);

  useEffect(() => {
    onChangedRef.current = onChanged;
    onReconnectedRef.current = onReconnected;
  }, [onChanged, onReconnected]);

  const normalizedShowtimeId =
    typeof showtimeId === 'string' && isValidUuid(showtimeId)
      ? showtimeId.trim().toLowerCase()
      : '';

  useEffect(() => {
    const WebSocketCtor =
      wsFactory ?? (typeof globalThis !== 'undefined' ? globalThis.WebSocket : undefined);

    if (!enabled || !normalizedShowtimeId) {
      setStatus('idle');
      return undefined;
    }

    if (typeof WebSocketCtor !== 'function') {
      setStatus('unavailable');
      return undefined;
    }

    const url = resolveSeatAvailabilityWsUrl(normalizedShowtimeId);
    if (!url) {
      setStatus('unavailable');
      return undefined;
    }

    let disposed = false;
    let activeSocket = null;
    let reconnectTimer = null;
    let attempt = 0;
    let hasConnectedOnce = false;

    const clearReconnect = () => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const connect = () => {
      if (disposed) return;
      setStatus(hasConnectedOnce ? 'reconnecting' : 'connecting');

      let ws;
      try {
        ws = new WebSocketCtor(url);
      } catch {
        setStatus('unavailable');
        return;
      }
      activeSocket = ws;

      ws.addEventListener?.('open', () => {
        if (disposed || activeSocket !== ws) return;
        const isReconnect = hasConnectedOnce;
        hasConnectedOnce = true;
        attempt = 0;
        setStatus('connected');
        if (isReconnect) {
          onReconnectedRef.current?.({ showtimeId: normalizedShowtimeId });
        }
      });

      ws.addEventListener?.('message', (event) => {
        if (disposed || activeSocket !== ws) return;
        let payload;
        try {
          payload = JSON.parse(String(event?.data ?? ''));
        } catch {
          return;
        }
        const payloadShowtimeId =
          typeof payload?.showtimeId === 'string' ? payload.showtimeId.trim().toLowerCase() : '';
        if (
          payload?.type === 'seat_availability.changed' &&
          payloadShowtimeId === normalizedShowtimeId
        ) {
          onChangedRef.current?.(payload);
        }
      });

      ws.addEventListener?.('close', () => {
        if (disposed || activeSocket !== ws) return;
        activeSocket = null;
        const delayMs =
          WS_RECONNECT_DELAYS_MS[Math.min(attempt, WS_RECONNECT_DELAYS_MS.length - 1)];
        attempt += 1;
        setStatus('reconnecting');
        clearReconnect();
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connect();
        }, delayMs);
      });

      ws.addEventListener?.('error', () => {
        // Browsers dispatch close right after error; wait for close handler to schedule backoff.
      });
    };

    connect();

    return () => {
      disposed = true;
      clearReconnect();
      if (activeSocket) {
        try {
          activeSocket.close(1000, 'SeatMap unmounted');
        } catch {
          // Ignore already-closed sockets during unmount.
        }
        activeSocket = null;
      }
    };
  }, [enabled, normalizedShowtimeId, wsFactory]);

  return { status };
}
