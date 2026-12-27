import { WebSocket, WebSocketServer } from 'ws';
import { showtimeIdParamSchema } from './schemas.js';

const WS_ROUTE_REGEX = /^\/ws\/v1\/showtimes\/([^/]+)\/seats\/?$/;
const WS_SHOWTIME_PREFIX = '/ws/v1/showtimes/';

const HTTP_STATUS_TEXT = Object.freeze({
  400: 'Bad Request',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  429: 'Too Many Requests',
  503: 'Service Unavailable',
});

function normalizeOrigin(origin) {
  if (typeof origin !== 'string' || !origin.trim()) return null;
  try {
    return new URL(origin.trim()).origin;
  } catch {
    return null;
  }
}

function resolveAllowedOrigins(allowedOrigins) {
  const result = new Set();
  const list = Array.isArray(allowedOrigins)
    ? allowedOrigins
    : allowedOrigins
      ? [allowedOrigins]
      : [];
  for (const item of list) {
    const normalized = normalizeOrigin(item);
    if (normalized) result.add(normalized);
  }
  return result;
}

function getClientIp(req) {
  return req.socket?.remoteAddress || 'unknown';
}

function rejectUpgrade(socket, statusCode, message) {
  if (!socket || socket.destroyed) return;
  const reason = HTTP_STATUS_TEXT[statusCode] || 'Error';
  const body = JSON.stringify({
    error: { code: reason.toUpperCase().replace(/\s+/g, '_'), message },
  });
  const response = [
    `HTTP/1.1 ${statusCode} ${reason}`,
    'Connection: close',
    'Content-Type: application/json; charset=utf-8',
    `Content-Length: ${Buffer.byteLength(body, 'utf8')}`,
    'Cache-Control: no-store',
    '',
    body,
  ].join('\r\n');
  try {
    socket.end(response);
  } catch {
    socket.destroy();
  }
}

/**
 * WebSocket gateway broadcasting public per-showtime seat availability invalidations.
 * Enforces UUID path validation, strict Origin allowlist, connection caps, tiny ping-only
 * client frames, and graceful shutdown cleanup.
 */
export function createSeatAvailabilityWsServer({
  bus,
  checkShowtimeAccess,
  allowedOrigins = [],
  maxTotalConnections = 500,
  maxConnectionsPerIp = 10,
  maxConnectionsPerShowtime = 200,
  maxPayloadBytes = 1024,
  heartbeatIntervalMs = 30_000,
  logger = null,
} = {}) {
  if (!bus || typeof bus.subscribe !== 'function') {
    throw new TypeError('createSeatAvailabilityWsServer requires an availability bus');
  }
  if (typeof checkShowtimeAccess !== 'function') {
    throw new TypeError('createSeatAvailabilityWsServer requires checkShowtimeAccess()');
  }

  const originAllowlist = resolveAllowedOrigins(allowedOrigins);
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxPayloadBytes });
  const ipCounts = new Map();
  const showtimeCounts = new Map();
  const pendingIpCounts = new Map();
  const pendingShowtimeCounts = new Map();
  const pendingUpgradeReservations = new Map();
  let pendingTotalConnections = 0;
  let closed = false;
  let attachedServer = null;
  let heartbeatTimer = null;

  function incrementCount(map, key) {
    map.set(key, (map.get(key) ?? 0) + 1);
  }

  function decrementCount(map, key) {
    const next = (map.get(key) ?? 0) - 1;
    if (next <= 0) map.delete(key);
    else map.set(key, next);
  }

  function canAcceptConnection(clientIp, showtimeId) {
    if (wss.clients.size + pendingTotalConnections >= maxTotalConnections) {
      return { ok: false, status: 503, message: 'WebSocket connection capacity reached' };
    }
    if (
      (ipCounts.get(clientIp) ?? 0) + (pendingIpCounts.get(clientIp) ?? 0) >=
      maxConnectionsPerIp
    ) {
      return { ok: false, status: 429, message: 'Too many active WebSocket connections for IP' };
    }
    if (
      (showtimeCounts.get(showtimeId) ?? 0) + (pendingShowtimeCounts.get(showtimeId) ?? 0) >=
      maxConnectionsPerShowtime
    ) {
      return { ok: false, status: 429, message: 'Showtime WebSocket subscriber limit reached' };
    }
    return { ok: true };
  }

  function safeSendJson(ws, payload) {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch (error) {
      logger?.warn?.(
        { component: 'seat-availability-ws', errorMessage: error?.message },
        'failed to send seat availability event',
      );
      ws.terminate();
    }
  }

  function startHeartbeat() {
    if (heartbeatTimer || heartbeatIntervalMs <= 0) return;
    heartbeatTimer = setInterval(() => {
      for (const client of wss.clients) {
        if (client.__isAlive === false) {
          client.terminate();
          continue;
        }
        client.__isAlive = false;
        try {
          client.ping();
        } catch {
          client.terminate();
        }
      }
    }, heartbeatIntervalMs);
    heartbeatTimer.unref?.();
  }

  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function handleUpgrade(req, socket, head) {
    const pathname = (req.url || '/').split('?')[0];
    const match = pathname.match(WS_ROUTE_REGEX);
    if (!match) {
      if (pathname.startsWith(WS_SHOWTIME_PREFIX)) {
        rejectUpgrade(socket, 400, 'Invalid seat availability WebSocket path');
        return true;
      }
      return false;
    }

    if (closed) {
      rejectUpgrade(socket, 503, 'Seat availability WebSocket server is shutting down');
      return true;
    }

    let decodedShowtimeId;
    try {
      decodedShowtimeId = decodeURIComponent(match[1]);
    } catch {
      rejectUpgrade(socket, 400, 'Malformed showtimeId parameter');
      return true;
    }

    const parsedParam = showtimeIdParamSchema.safeParse({ showtimeId: decodedShowtimeId });
    if (!parsedParam.success) {
      rejectUpgrade(socket, 400, 'Invalid showtimeId parameter');
      return true;
    }
    const showtimeId = parsedParam.data.showtimeId.trim().toLowerCase();

    const requestOrigin = normalizeOrigin(req.headers?.origin);
    if (!requestOrigin || !originAllowlist.has(requestOrigin)) {
      rejectUpgrade(socket, 403, 'WebSocket origin is not allowed');
      return true;
    }

    const clientIp = getClientIp(req);
    const initialCap = canAcceptConnection(clientIp, showtimeId);
    if (!initialCap.ok) {
      rejectUpgrade(socket, initialCap.status, initialCap.message);
      return true;
    }

    pendingTotalConnections += 1;
    incrementCount(pendingIpCounts, clientIp);
    incrementCount(pendingShowtimeCounts, showtimeId);
    let reservationActive = true;
    const releasePendingReservation = () => {
      if (!reservationActive) return;
      reservationActive = false;
      pendingTotalConnections -= 1;
      decrementCount(pendingIpCounts, clientIp);
      decrementCount(pendingShowtimeCounts, showtimeId);
      pendingUpgradeReservations.delete(socket);
    };
    pendingUpgradeReservations.set(socket, releasePendingReservation);
    socket.once('close', releasePendingReservation);

    Promise.resolve()
      .then(() => checkShowtimeAccess(showtimeId))
      .then((accessInfo) => {
        releasePendingReservation();
        if (closed || socket.destroyed) {
          rejectUpgrade(socket, 503, 'Seat availability WebSocket server unavailable');
          return;
        }
        const recheckedCap = canAcceptConnection(clientIp, showtimeId);
        if (!recheckedCap.ok) {
          rejectUpgrade(socket, recheckedCap.status, recheckedCap.message);
          return;
        }

        wss.handleUpgrade(req, socket, head, (ws) => {
          if (closed) {
            ws.close(1001, 'Server shutting down');
            return;
          }

          ws.__isAlive = true;
          incrementCount(ipCounts, clientIp);
          incrementCount(showtimeCounts, showtimeId);

          const unsubscribe = bus.subscribe(showtimeId, (event) => {
            safeSendJson(ws, event);
          });

          let cleanedUp = false;
          const cleanup = () => {
            if (cleanedUp) return;
            cleanedUp = true;
            unsubscribe();
            decrementCount(ipCounts, clientIp);
            decrementCount(showtimeCounts, showtimeId);
          };

          ws.on('pong', () => {
            ws.__isAlive = true;
          });
          ws.on('message', (rawData) => {
            let parsed;
            try {
              parsed = JSON.parse(String(rawData));
            } catch {
              ws.close(1008, 'Invalid JSON control frame');
              return;
            }
            if (parsed?.type === 'ping') {
              safeSendJson(ws, { type: 'pong', version: 1 });
              return;
            }
            ws.close(1008, 'Unsupported WebSocket client message');
          });
          ws.on('close', cleanup);
          ws.on('error', () => {
            cleanup();
          });

          safeSendJson(ws, {
            type: 'seat_availability.connected',
            version: 1,
            showtimeId,
            serverTime: accessInfo?.serverTime
              ? new Date(accessInfo.serverTime).toISOString()
              : new Date().toISOString(),
          });
        });
      })
      .catch((err) => {
        releasePendingReservation();
        const status = err?.status === 404 || err?.status === 409 ? err.status : 503;
        if (status === 503) {
          logger?.warn?.(
            { component: 'seat-availability-ws', showtimeId, errorCode: err?.code },
            'failed to verify seat availability WebSocket subscription',
          );
        }
        const msg =
          status === 404
            ? 'Showtime not found'
            : status === 409
              ? 'Showtime is not available for booking'
              : 'Unable to verify showtime availability';
        rejectUpgrade(socket, status, msg);
      });

    return true;
  }

  function onServerUpgrade(req, socket, head) {
    const handled = handleUpgrade(req, socket, head);
    if (!handled && !socket.destroyed) {
      socket.destroy();
    }
  }

  function attachToServer(httpServer, { lifecycle } = {}) {
    if (!httpServer || typeof httpServer.on !== 'function') {
      throw new TypeError('attachToServer requires a Node HTTP server');
    }
    attachedServer = httpServer;
    httpServer.on('upgrade', onServerUpgrade);
    startHeartbeat();
    lifecycle?.registerCleanupHook?.('core-seat-availability-ws', () => close());
    return () => close();
  }

  async function close() {
    if (closed) return;
    closed = true;
    stopHeartbeat();
    if (attachedServer && typeof attachedServer.off === 'function') {
      attachedServer.off('upgrade', onServerUpgrade);
      attachedServer = null;
    }
    for (const [socket, releaseReservation] of pendingUpgradeReservations) {
      releaseReservation();
      socket.destroy();
    }
    for (const client of wss.clients) {
      try {
        client.close(1001, 'Server shutting down');
      } catch {
        client.terminate();
      }
    }
    await new Promise((resolve) => {
      wss.close(() => resolve());
    });
    logger?.info?.(
      { component: 'seat-availability-ws' },
      'seat availability WebSocket server closed',
    );
  }

  function getStats() {
    return {
      closed,
      connectedClients: wss.clients.size,
      bus: bus.getStats(),
    };
  }

  return Object.freeze({
    handleUpgrade,
    attachToServer,
    close,
    getStats,
  });
}
