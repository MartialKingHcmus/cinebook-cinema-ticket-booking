export const MAX_SELECTED_SEATS = 8;
export const MAX_COMBO_QUANTITY = 20;
export const SEAT_MAP_POLL_INTERVAL_MS = 5000;

export const SEAT_TYPE_LABELS = {
  NORMAL: 'Thường',
  VIP: 'VIP',
  COUPLE: 'Đôi',
};

export const SEAT_STATUS_LABELS = {
  AVAILABLE: 'Trống',
  SELECTED: 'Đang chọn',
  CURRENT_HOLD: 'Bạn đang giữ',
  HELD: 'Người khác đang giữ',
  BOOKED: 'Đã đặt',
  BLOCKED: 'Ngưng bán',
};

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function groupSeatsByRow(seats = []) {
  const rows = new Map();
  for (const seat of seats) {
    const label = seat.rowLabel || '?';
    const existing = rows.get(label) ?? [];
    existing.push(seat);
    rows.set(label, existing);
  }

  return [...rows.entries()]
    .map(([rowLabel, items]) => {
      const sorted = [...items].sort((a, b) => {
        if ((a.positionX ?? 0) !== (b.positionX ?? 0)) {
          return (a.positionX ?? 0) - (b.positionX ?? 0);
        }
        return (a.seatNumber ?? 0) - (b.seatNumber ?? 0);
      });
      const minY = Math.min(...sorted.map((s) => s.positionY ?? 0));
      return { rowLabel, minY, seats: sorted };
    })
    .sort((a, b) => {
      if (a.minY !== b.minY) return a.minY - b.minY;
      return a.rowLabel.localeCompare(b.rowLabel);
    });
}

export function getCoupleGroupSeatIds(seat, allSeats = []) {
  if (!seat || seat.seatType !== 'COUPLE' || !seat.seatGroupId) {
    return seat ? [seat.seatId] : [];
  }
  const pair = allSeats
    .filter((item) => item.seatType === 'COUPLE' && item.seatGroupId === seat.seatGroupId)
    .map((item) => item.seatId);
  return pair.length > 0 ? pair : [seat.seatId];
}

export function isSeatSelectable(seat, heldSeatIdSet = new Set()) {
  if (!seat || seat.physicalStatus !== 'ACTIVE') return false;
  if (seat.status === 'AVAILABLE') return true;
  if (seat.status === 'HELD' && heldSeatIdSet.has(seat.seatId)) return true;
  return false;
}

export function toggleSeatSelection(currentSelectedIds, seat, allSeats = [], heldSeatIdSet) {
  if (!isSeatSelectable(seat, heldSeatIdSet)) {
    return { nextIds: currentSelectedIds, error: null };
  }
  const groupIds = getCoupleGroupSeatIds(seat, allSeats);
  const currentSet = new Set(currentSelectedIds);
  const isRemoving = groupIds.every((id) => currentSet.has(id));

  if (isRemoving) {
    return {
      nextIds: currentSelectedIds.filter((id) => !groupIds.includes(id)),
      error: null,
    };
  }

  for (const id of groupIds) {
    const member = allSeats.find((item) => item.seatId === id);
    if (!isSeatSelectable(member, heldSeatIdSet)) {
      return {
        nextIds: currentSelectedIds,
        error: 'Ghế đôi cần cả hai ghế đều khả dụng để chọn cùng lúc.',
      };
    }
    currentSet.add(id);
  }

  if (currentSet.size > MAX_SELECTED_SEATS) {
    return {
      nextIds: currentSelectedIds,
      error: `Bạn chỉ có thể giữ tối đa ${MAX_SELECTED_SEATS} ghế trong một lần đặt.`,
    };
  }

  return { nextIds: [...currentSet], error: null };
}

export function computeSeatSubtotal(selectedIds = [], seats = []) {
  const byId = new Map(seats.map((seat) => [seat.seatId, seat]));
  const countedGroups = new Set();
  let total = 0;

  for (const id of selectedIds) {
    const seat = byId.get(id);
    if (!seat) continue;
    if (seat.seatType === 'COUPLE' && seat.seatGroupId) {
      if (countedGroups.has(seat.seatGroupId)) continue;
      if (Number.isInteger(seat.groupPriceVnd)) {
        countedGroups.add(seat.seatGroupId);
        total += seat.groupPriceVnd;
        continue;
      }
    }
    total += seat.priceVnd ?? 0;
  }

  return total;
}

export function computeComboSubtotal(comboQuantities = {}, combos = []) {
  const byId = new Map(combos.map((combo) => [combo.id, combo]));
  let total = 0;
  for (const [comboId, rawQty] of Object.entries(comboQuantities)) {
    const qty = Number(rawQty) || 0;
    if (qty <= 0) continue;
    const combo = byId.get(comboId);
    if (combo) {
      total += (combo.priceVnd ?? 0) * qty;
    }
  }
  return total;
}

export function formatCountdown(expiresAtIso, nowMs = Date.now()) {
  if (!expiresAtIso) return { remainingMs: 0, label: '00:00', expired: true };
  const targetMs = Date.parse(expiresAtIso);
  if (!Number.isFinite(targetMs)) return { remainingMs: 0, label: '00:00', expired: true };
  const remainingMs = Math.max(0, targetMs - nowMs);
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return {
    remainingMs,
    label: `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`,
    expired: remainingMs <= 0,
  };
}

export function computeSeatPovPreview(seat, allSeats = []) {
  if (!seat || allSeats.length === 0) return null;
  const xs = allSeats.map((s) => s.positionX ?? s.seatNumber ?? 0);
  const ys = allSeats.map((s) => s.positionY ?? 0);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  const centerX = (minX + maxX) / 2;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const offsetRatio = ((seat.positionX ?? seat.seatNumber ?? 0) - centerX) / (spanX / 2);
  const depthRatio = ((seat.positionY ?? 0) - minY) / spanY;

  const scale = Number((1 - depthRatio * 0.42).toFixed(2));
  const skewY = Number((offsetRatio * -12).toFixed(1));
  const translateX = Number((offsetRatio * -18).toFixed(1));

  let vantageLabel = 'Chính diện trung tâm';
  if (Math.abs(offsetRatio) > 0.55) {
    vantageLabel = offsetRatio < 0 ? 'Góc trái — nghiêng vào màn' : 'Góc phải — nghiêng vào màn';
  } else if (depthRatio < 0.25) {
    vantageLabel = 'Hàng gần — góc nhìn rộng';
  } else if (depthRatio > 0.75) {
    vantageLabel = 'Hàng xa — bao quát toàn rạp';
  }

  return { scale, skewY, translateX, vantageLabel };
}

export function resolveSafePaymentPath(paymentUrl, bookingCode) {
  if (paymentUrl && typeof paymentUrl === 'string' && URL.canParse(paymentUrl)) {
    const parsed = new URL(paymentUrl);
    const paymentId = parsed.searchParams.get('paymentId');
    if (
      ['http:', 'https:'].includes(parsed.protocol) &&
      !parsed.username &&
      !parsed.password &&
      parsed.pathname === '/payment/mock' &&
      parsed.searchParams.getAll('paymentId').length === 1 &&
      isValidUuid(paymentId) &&
      parsed.origin === window.location.origin
    ) {
      return `/payment/mock?paymentId=${encodeURIComponent(paymentId)}`;
    }
  }
  return `/payment/result?bookingCode=${encodeURIComponent(bookingCode)}`;
}

export function getBookingErrorMessage(error) {
  switch (error?.code) {
    case 'GUEST_SESSION_REQUIRED':
      return 'Phiên đặt ghế khách đã hết hạn hoặc không hợp lệ. Vui lòng tải lại sơ đồ ghế để bắt đầu lại.';
    case 'SEAT_CONFLICT':
      return 'Ghế bạn chọn vừa có người giữ hoặc đặt. Sơ đồ đã được cập nhật, vui lòng chọn lại.';
    case 'HOLD_EXPIRED':
      return 'Thời gian giữ ghế đã hết. Vui lòng chọn lại ghế để tiếp tục đặt vé.';
    case 'HOLD_ALREADY_CONVERTED':
      return 'Lượt giữ ghế này đã được chuyển thành đơn đặt vé.';
    case 'PRICE_CHANGED':
      return 'Giá vé hoặc combo vừa thay đổi trên máy chủ. Vui lòng kiểm tra lại tổng tiền trước khi thanh toán.';
    case 'IDEMPOTENCY_CONFLICT':
      return 'Thông tin yêu cầu không khớp với lần gửi trước. Hệ thống đã tạo mã gửi mới, vui lòng thử lại.';
    case 'SHOWTIME_NOT_ON_SALE':
    case 'SHOWTIME_NOT_SELLABLE':
      return 'Suất chiếu hiện không còn mở bán vé.';
    case 'SHOWTIME_NOT_FOUND':
      return 'Không tìm thấy suất chiếu hoặc suất chiếu chưa mở bán.';
    case 'INVALID_COUPLE_GROUP':
      return 'Ghế đôi phải được chọn đủ cả cặp.';
    case 'GUEST_HOLD_LIMIT_REACHED':
      return 'Bạn đang giữ quá nhiều lượt ghế cùng lúc từ địa chỉ mạng này. Vui lòng hoàn tất hoặc hủy lượt giữ cũ.';
    case 'PRICING_UNAVAILABLE':
      return 'Tạm thời chưa thể lấy giá vé. Vui lòng thử lại sau ít phút.';
    case 'PAYMENT_UNAVAILABLE':
    case 'PAYMENT_INITIATION_UNAVAILABLE':
      return 'Cổng thanh toán đang tạm gián đoạn. Bạn có thể bấm thử lại mà không bị tạo đơn trùng.';
    default:
      if (error?.status === 404) return 'Không tìm thấy dữ liệu đặt vé yêu cầu.';
      if (error?.status === 429)
        return 'Bạn thao tác quá nhanh. Vui lòng chờ một chút rồi thử lại.';
      if (error?.status === 503) {
        return 'Dịch vụ tạm thời chưa sẵn sàng. Bạn có thể bấm thử lại an toàn.';
      }
      return error?.message || 'Đã có lỗi xảy ra. Vui lòng thử lại.';
  }
}
