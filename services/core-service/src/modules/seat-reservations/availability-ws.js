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

function normalizeIp(rawIp) {
  if (typeof rawIp !== 'string') return '';
  const trimmed = rawIp.trim().toLowerCase();
  if (!trimmed) return '';
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}

function resolveTrustedProxySet(trustedProxyIps) {
  const result = new Set();
  const list = Array.isArray(trustedProxyIps)
    ? trustedProxyIps
    : typeof trustedProxyIps === 'string'
      ? trustedProxyIps.split(',')
      : [];
  for (const item of list) {
    const normalized = normalizeIp(item);
    if (normalized) result.add(normalized);
  }
  return result;
}

function resolveClientIp(req, trustedProxySet) {
  const remoteAddr = normalizeIp(req.socket?.remoteAddress || '');
  if (!remoteAddr) return 'unknown';
  // Fail-closed: ignore forwarded headers unless the immediate socket peer is explicitly trusted.
  if (!trustedProxySet || !trustedProxySet.has(remoteAddr)) {
    return remoteAddr;
  }

  const forwardedHeader = req.headers?.['x-forwarded-for'];
  const rawForwarded = Array.isArray(forwardedHeader)
    ? forwardedHeader.join(',')
    : typeof forwardedHeader === 'string'
      ? forwardedHeader
      : '';
  if (!rawForwarded) return remoteAddr;

  // Walk right-to-left skipping trusted proxy hops so spoofed client prefixes cannot bypass caps.
  const hops = rawForwarded.split(',').map(normalizeIp).filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i -= 1) {
    if (!trustedProxySet.has(hops[i])) {
      return hops[i];
    }
  }
  return remoteAddr;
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
  trustedProxyIps = [],
  maxTotalConnections = 500,
  maxConnectionsPerIp = 10,
  maxConnectionsPerShowtime = 200,
  maxPayloadBytes = 1024,
  maxBufferedAmountBytes = 64 * 1024,
  upgradeTimeoutMs = 5_000,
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
  const trustedProxySet = resolveTrustedProxySet(trustedProxyIps);
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxPayloadBytes });
  const ipCounts = new Map();
  const showtimeCounts = new Map();
  const inFlightChecksByIp = new Map();
  const inFlightChecksByShowtime = new Map();
  const pendingUpgradeCleanups = new Map();
  let inFlightChecksTotal = 0;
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
    if (wss.clients.size + inFlightChecksTotal >= maxTotalConnections) {
      return { ok: false, status: 503, message: 'WebSocket connection capacity reached' };
    }
    if (
      (ipCounts.get(clientIp) ?? 0) + (inFlightChecksByIp.get(clientIp) ?? 0) >=
      maxConnectionsPerIp
    ) {
      return { ok: false, status: 429, message: 'Too many active WebSocket connections for IP' };
    }
    if (
      (showtimeCounts.get(showtimeId) ?? 0) + (inFlightChecksByShowtime.get(showtimeId) ?? 0) >=
      maxConnectionsPerShowtime
    ) {
      return { ok: false, status: 429, message: 'Showtime WebSocket subscriber limit reached' };
    }
    return { ok: true };
  }

  function safeSendJson(ws, payload, onFatalError = null) {
    if (ws.readyState !== WebSocket.OPEN) return;
    let serialized;
    try {
      serialized = JSON.stringify(payload);
    } catch (error) {
      logger?.warn?.(
        { component: 'seat-availability-ws', errorMessage: error?.message },
        'failed to serialize seat availability event',
      );
      return;
    }

    const payloadBytes = Buffer.byteLength(serialized, 'utf8');
    const bufferedBytes = Number(ws.bufferedAmount ?? 0);
    if (
      maxBufferedAmountBytes > 0 &&
      (bufferedBytes > maxBufferedAmountBytes ||
        bufferedBytes + payloadBytes > maxBufferedAmountBytes)
    ) {
      logger?.warn?.(
        {
          component: 'seat-availability-ws',
          bufferedBytes,
          payloadBytes,
          maxBufferedAmountBytes,
        },
        'terminating slow WebSocket consumer exceeding outgoing buffer limit',
      );
      onFatalError?.();
      try {
        ws.terminate();
      } catch {
        // Ignore termination errors on already-closing sockets.
      }
      return;
    }

    try {
      ws.send(serialized, (err) => {
        if (!err) return;
        logger?.warn?.(
          { component: 'seat-availability-ws', errorMessage: err?.message },
          'asynchronous WebSocket send failed',
        );
        onFatalError?.();
        try {
          ws.terminate();
        } catch {
          // Ignore termination errors on already-closing sockets.
        }
      });
    } catch (error) {
      logger?.warn?.(
        { component: 'seat-availability-ws', errorMessage: error?.message },
        'failed to send seat availability event',
      );
      onFatalError?.();
      try {
        ws.terminate();
      } catch {
        // Ignore termination errors on already-closing sockets.
      }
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

    const clientIp = resolveClientIp(req, trustedProxySet);
    const initialCap = canAcceptConnection(clientIp, showtimeId);
    if (!initialCap.ok) {
      rejectUpgrade(socket, initialCap.status, initialCap.message);
      return true;
    }

    // Reserve a dedicated in-flight check slot that stays held until the async DB check settles
    // (never released early on socket close/timeout) so rapid disconnects cannot flood the DB.
    inFlightChecksTotal += 1;
    incrementCount(inFlightChecksByIp, clientIp);
    incrementCount(inFlightChecksByShowtime, showtimeId);
    const abortController = new AbortController();
    let inFlightActive = true;
    let settled = false;
    let upgradeTimer = null;

    const clearUpgradeTimer = () => {
      if (upgradeTimer) {
        clearTimeout(upgradeTimer);
        upgradeTimer = null;
      }
    };

    const releaseInFlightCheck = () => {
      if (!inFlightActive) return;
      inFlightActive = false;
      inFlightChecksTotal -= 1;
      decrementCount(inFlightChecksByIp, clientIp);
      decrementCount(inFlightChecksByShowtime, showtimeId);
    };

    const cleanupPendingSocket = () => {
      clearUpgradeTimer();
      pendingUpgradeCleanups.delete(socket);
      socket.off('close', onSocketCloseBeforeUpgrade);
    };

    const onSocketCloseBeforeUpgrade = () => {
      settled = true;
      cleanupPendingSocket();
      abortController.abort();
    };

    pendingUpgradeCleanups.set(socket, () => {
      settled = true;
      cleanupPendingSocket();
      abortController.abort();
    });
    socket.once('close', onSocketCloseBeforeUpgrade);

    if (upgradeTimeoutMs > 0) {
      upgradeTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanupPendingSocket();
        abortController.abort();
        logger?.warn?.(
          { component: 'seat-availability-ws', showtimeId, upgradeTimeoutMs },
          'pending WebSocket upgrade timed out waiting for showtime check',
        );
        rejectUpgrade(socket, 503, 'Showtime availability check timed out');
      }, upgradeTimeoutMs);
      upgradeTimer.unref?.();
    }

    Promise.resolve()
      .then(() =>
        checkShowtimeAccess(showtimeId, {
          signal: abortController.signal,
          timeoutMs: upgradeTimeoutMs,
        }),
      )
      .then((accessInfo) => {
        if (settled) return;
        settled = true;
        cleanupPendingSocket();
        // Release the in-flight check slot right before re-checking cap & upgrading so the slot
        // transitions atomically into ipCounts/showtimeCounts/wss.clients.
        releaseInFlightCheck();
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

          let cleanedUp = false;
          let unsubscribe = () => {};
          const cleanup = () => {
            if (cleanedUp) return;
            cleanedUp = true;
            unsubscribe();
            decrementCount(ipCounts, clientIp);
            decrementCount(showtimeCounts, showtimeId);
          };

          unsubscribe = bus.subscribe(showtimeId, (event) => {
            safeSendJson(ws, event, cleanup);
          });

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
              safeSendJson(ws, { type: 'pong', version: 1 }, cleanup);
              return;
            }
            ws.close(1008, 'Unsupported WebSocket client message');
          });
          ws.on('close', cleanup);
          ws.on('error', () => {
            cleanup();
          });

          safeSendJson(
            ws,
            {
              type: 'seat_availability.connected',
              version: 1,
              showtimeId,
              serverTime: accessInfo?.serverTime
                ? new Date(accessInfo.serverTime).toISOString()
                : new Date().toISOString(),
            },
            cleanup,
          );
        });
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        cleanupPendingSocket();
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
      })
      .finally(() => {
        releaseInFlightCheck();
      });

    return true;
  }

  function onServerUpgrade(req, socket, head) {
    const handled = handleUpgrade(req, socket, head);
    if (!handled && !socket.destroyed) {
      socket.destroy();
    }
  }

  let originalServerClose = null;

  function attachToServer(httpServer, { lifecycle } = {}) {
    if (!httpServer || typeof httpServer.on !== 'function') {
      throw new TypeError('attachToServer requires a Node HTTP server');
    }
    attachedServer = httpServer;
    httpServer.on('upgrade', onServerUpgrade);
    // Ensure signal-triggered server.close() drains upgraded WS clients immediately instead of
    // waiting forever when lifecycle.shutdown() calls server.close() before cleanupHooks.
    if (typeof httpServer.close === 'function') {
      const boundClose = httpServer.close.bind(httpServer);
      originalServerClose = boundClose;
      const wrappedClose = (...args) => {
        if (!closed) {
          void close().catch(() => {});
        }
        return boundClose(...args);
      };
      httpServer.close = wrappedClose;
    }
    startHeartbeat();
    lifecycle?.registerCleanupHook?.('core-seat-availability-ws', () => close());
    return () => close();
  }

  let shutdownPromise = null;

  function close() {
    if (shutdownPromise) return shutdownPromise;
    closed = true;
    stopHeartbeat();
    if (attachedServer) {
      if (typeof attachedServer.off === 'function') {
        attachedServer.off('upgrade', onServerUpgrade);
      }
      if (originalServerClose) {
        attachedServer.close = originalServerClose;
        originalServerClose = null;
      }
      attachedServer = null;
    }
    for (const [socket, abortPendingUpgrade] of [...pendingUpgradeCleanups]) {
      abortPendingUpgrade();
      socket.destroy();
    }
    for (const client of wss.clients) {
      try {
        client.close(1001, 'Server shutting down');
      } catch {
        client.terminate();
      }
    }
    shutdownPromise = new Promise((resolve) => {
      wss.close(() => resolve());
    }).then(() => {
      logger?.info?.(
        { component: 'seat-availability-ws' },
        'seat availability WebSocket server closed',
      );
    });
    return shutdownPromise;
  }

  function getStats() {
    return {
      closed,
      connectedClients: wss.clients.size,
      inFlightChecks: inFlightChecksTotal,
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
