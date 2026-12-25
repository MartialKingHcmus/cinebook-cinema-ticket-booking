import { resolveCanonicalRequestId } from './http-errors.js';
import { REQUEST_ID_HEADER } from './request-context.js';

function resolveAndSyncRequestId(res, req) {
  const requestId = resolveCanonicalRequestId(req, res);
  if (res && !res.headersSent && typeof res.setHeader === 'function') {
    res.setHeader(REQUEST_ID_HEADER, requestId);
  }
  return requestId;
}

function assertSuccessStatus(status) {
  if (
    typeof status !== 'number' ||
    !Number.isSafeInteger(status) ||
    status < 200 ||
    status > 299 ||
    status === 204 ||
    status === 205
  ) {
    throw new RangeError(
      'Success envelope status must be a safe integer between 200 and 299 (excluding 204/205)',
    );
  }
}

export function buildPaginationMeta({ page, pageSize, totalItems, requestId }) {
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new RangeError('Pagination page must be a safe positive integer >= 1');
  }
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new RangeError('Pagination pageSize must be a safe integer between 1 and 100');
  }
  if (!Number.isSafeInteger(totalItems) || totalItems < 0) {
    throw new RangeError('Pagination totalItems must be a safe non-negative integer');
  }
  const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / pageSize);
  if (!Number.isFinite(totalPages) || !Number.isSafeInteger(totalPages) || totalPages < 0) {
    throw new RangeError('Derived pagination totalPages must be a safe non-negative integer');
  }
  return {
    page,
    pageSize,
    totalItems,
    totalPages,
    requestId,
  };
}

export function sendSuccess(res, req, data, { status = 200, noStore = false } = {}) {
  assertSuccessStatus(status);
  if (data === undefined) {
    throw new TypeError('sendSuccess data must not be undefined; pass null or use sendNoContent');
  }
  if (res?.headersSent) {
    return undefined;
  }
  const requestId = resolveAndSyncRequestId(res, req);
  if (noStore && typeof res?.setHeader === 'function') {
    res.setHeader('Cache-Control', 'no-store');
  }
  return res.status(status).json({
    data,
    meta: { requestId },
  });
}

export function sendPaginated(
  res,
  req,
  { items, page, pageSize, totalItems },
  { status = 200, noStore = false } = {},
) {
  assertSuccessStatus(status);
  if (!Array.isArray(items)) {
    throw new TypeError('sendPaginated items must be an array');
  }
  const precheckMeta = buildPaginationMeta({ page, pageSize, totalItems, requestId: 'pending' });
  if (res?.headersSent) {
    return undefined;
  }
  const requestId = resolveAndSyncRequestId(res, req);
  if (noStore && typeof res?.setHeader === 'function') {
    res.setHeader('Cache-Control', 'no-store');
  }
  return res.status(status).json({
    data: items,
    meta: {
      page: precheckMeta.page,
      pageSize: precheckMeta.pageSize,
      totalItems: precheckMeta.totalItems,
      totalPages: precheckMeta.totalPages,
      requestId,
    },
  });
}

function isRequestLike(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    ('id' in value || 'headers' in value || 'rawHeaders' in value || 'method' in value)
  );
}

export function sendNoContent(res, reqOrOptions = null, maybeOptions = {}) {
  let req = null;
  let options = maybeOptions;
  if (isRequestLike(reqOrOptions)) {
    req = reqOrOptions;
  } else if (reqOrOptions && typeof reqOrOptions === 'object') {
    options = reqOrOptions;
    req = options.req ?? null;
  }

  const noStore = Boolean(options?.noStore);
  if (res?.headersSent) {
    return undefined;
  }
  resolveAndSyncRequestId(res, req);
  if (noStore && typeof res?.setHeader === 'function') {
    res.setHeader('Cache-Control', 'no-store');
  }
  return res.status(204).end();
}
