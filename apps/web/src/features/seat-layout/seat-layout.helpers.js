export function rowIndexToLabel(rowIndex) {
  let n = rowIndex;
  let label = '';
  do {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return label;
}

export function buildDefaultSeatGrid(totalRows, totalCols) {
  const seats = [];
  let displayOrder = 1;
  for (let y = 0; y < totalRows; y += 1) {
    const rowLabel = rowIndexToLabel(y);
    for (let x = 0; x < totalCols; x += 1) {
      const seatNumber = x + 1;
      const seatCode = `${rowLabel}${String(seatNumber).padStart(2, '0')}`;
      seats.push({
        seatCode,
        rowLabel,
        seatNumber,
        displayOrder,
        positionX: x,
        positionY: y,
        seatTypeCode: 'NORMAL',
        seatGroupId: null,
        status: 'ACTIVE',
      });
      displayOrder += 1;
    }
  }
  return seats;
}

export function resizeSeatGrid(seats, totalRows, totalCols) {
  if (!Number.isInteger(totalRows) || totalRows < 0 || totalRows > 50) {
    throw new Error('Số hàng phải nằm trong khoảng 0–50.');
  }
  if (!Number.isInteger(totalCols) || totalCols < 0 || totalCols > 50) {
    throw new Error('Số cột phải nằm trong khoảng 0–50.');
  }
  if (seats.some((seat) => seat.positionY >= totalRows || seat.positionX >= totalCols)) {
    throw new Error('Hãy xóa các ghế nằm ngoài kích thước mới trước khi thu nhỏ lưới.');
  }
  return { totalRows, totalCols, seats: [...seats] };
}

export function addSeatAt(seats, positionX, positionY) {
  if (
    !Number.isInteger(positionX) ||
    positionX < 0 ||
    !Number.isInteger(positionY) ||
    positionY < 0
  ) {
    throw new Error('Vị trí ghế không hợp lệ.');
  }
  if (seats.some((seat) => seat.positionX === positionX && seat.positionY === positionY)) {
    throw new Error('Vị trí này đã có ghế.');
  }

  const rowLabel =
    seats.find((seat) => seat.positionY === positionY)?.rowLabel ?? rowIndexToLabel(positionY);
  const usedNumbers = new Set(
    seats.filter((seat) => seat.rowLabel === rowLabel).map((seat) => seat.seatNumber),
  );
  let seatNumber = 1;
  while (usedNumbers.has(seatNumber)) seatNumber += 1;

  const displayOrder = Math.max(0, ...seats.map((seat) => seat.displayOrder ?? 0)) + 1;
  return [
    ...seats,
    {
      seatCode: `${rowLabel}${String(seatNumber).padStart(2, '0')}`,
      rowLabel,
      seatNumber,
      displayOrder,
      positionX,
      positionY,
      seatTypeCode: 'NORMAL',
      seatGroupId: null,
      status: 'ACTIVE',
    },
  ];
}

export function removeSeatAt(seats, targetSeat) {
  if (targetSeat.seatTypeCode === 'COUPLE' && targetSeat.seatGroupId) {
    return seats.filter((seat) => seat.seatGroupId !== targetSeat.seatGroupId);
  }
  return seats.filter(
    (seat) => seat.positionX !== targetSeat.positionX || seat.positionY !== targetSeat.positionY,
  );
}

export function toggleSeatStatusAtomic(seats, targetSeat) {
  const nextStatus = targetSeat.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
  if (targetSeat.seatTypeCode === 'COUPLE' && targetSeat.seatGroupId) {
    return seats.map((s) =>
      s.seatGroupId === targetSeat.seatGroupId ? { ...s, status: nextStatus } : s,
    );
  }
  return seats.map((s) =>
    s.positionX === targetSeat.positionX && s.positionY === targetSeat.positionY
      ? { ...s, status: nextStatus }
      : s,
  );
}

export function setSingleSeatType(seats, targetSeat, nextType) {
  const groupToDissolve = targetSeat.seatGroupId;
  return seats.map((s) => {
    if (s.positionX === targetSeat.positionX && s.positionY === targetSeat.positionY) {
      return { ...s, seatTypeCode: nextType, seatGroupId: null };
    }
    if (groupToDissolve && s.seatGroupId === groupToDissolve) {
      return { ...s, seatTypeCode: 'NORMAL', seatGroupId: null };
    }
    return s;
  });
}

export function pairCoupleSeats(seats, firstSeat, secondSeat, groupId) {
  if (
    firstSeat.rowLabel !== secondSeat.rowLabel ||
    firstSeat.positionY !== secondSeat.positionY ||
    Math.abs(firstSeat.positionX - secondSeat.positionX) !== 1
  ) {
    throw new Error('Ghế đôi phải nằm cùng hàng và liền kề nhau.');
  }

  const dissolvedGroups = new Set([firstSeat.seatGroupId, secondSeat.seatGroupId].filter(Boolean));
  const sharedStatus =
    firstSeat.status === 'ACTIVE' && secondSeat.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE';

  return seats.map((s) => {
    const isTarget =
      (s.positionX === firstSeat.positionX && s.positionY === firstSeat.positionY) ||
      (s.positionX === secondSeat.positionX && s.positionY === secondSeat.positionY);
    if (isTarget) {
      return { ...s, seatTypeCode: 'COUPLE', seatGroupId: groupId, status: sharedStatus };
    }
    if (s.seatGroupId && dissolvedGroups.has(s.seatGroupId)) {
      return { ...s, seatTypeCode: 'NORMAL', seatGroupId: null };
    }
    return s;
  });
}
