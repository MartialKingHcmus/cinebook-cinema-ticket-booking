/**
 * Zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, EC Level M, Versions 1–10)
 * plus an orthogonal/aligned ImageData decoder fallback for environments lacking BarcodeDetector.
 *
 * Supports UTF-8 payloads up to 213 bytes — covering all Cinebook `CBK.<token>` ticket QR values.
 */

// ISO/IEC 18004 Table 9 — EC Level M for Versions 1..10
const VERSION_SPECS = Object.freeze([
  null,
  {
    version: 1,
    totalCodewords: 26,
    dataCodewords: 16,
    ecPerBlock: 10,
    g1Blocks: 1,
    g1Data: 16,
    g2Blocks: 0,
    g2Data: 0,
    align: [],
  },
  {
    version: 2,
    totalCodewords: 44,
    dataCodewords: 28,
    ecPerBlock: 16,
    g1Blocks: 1,
    g1Data: 28,
    g2Blocks: 0,
    g2Data: 0,
    align: [6, 18],
  },
  {
    version: 3,
    totalCodewords: 70,
    dataCodewords: 44,
    ecPerBlock: 26,
    g1Blocks: 1,
    g1Data: 44,
    g2Blocks: 0,
    g2Data: 0,
    align: [6, 22],
  },
  {
    version: 4,
    totalCodewords: 100,
    dataCodewords: 64,
    ecPerBlock: 18,
    g1Blocks: 2,
    g1Data: 32,
    g2Blocks: 0,
    g2Data: 0,
    align: [6, 26],
  },
  {
    version: 5,
    totalCodewords: 134,
    dataCodewords: 86,
    ecPerBlock: 24,
    g1Blocks: 2,
    g1Data: 43,
    g2Blocks: 0,
    g2Data: 0,
    align: [6, 30],
  },
  {
    version: 6,
    totalCodewords: 172,
    dataCodewords: 108,
    ecPerBlock: 16,
    g1Blocks: 4,
    g1Data: 27,
    g2Blocks: 0,
    g2Data: 0,
    align: [6, 34],
  },
  {
    version: 7,
    totalCodewords: 196,
    dataCodewords: 124,
    ecPerBlock: 18,
    g1Blocks: 4,
    g1Data: 31,
    g2Blocks: 0,
    g2Data: 0,
    align: [6, 22, 38],
  },
  {
    version: 8,
    totalCodewords: 242,
    dataCodewords: 154,
    ecPerBlock: 22,
    g1Blocks: 2,
    g1Data: 38,
    g2Blocks: 2,
    g2Data: 39,
    align: [6, 24, 42],
  },
  {
    version: 9,
    totalCodewords: 292,
    dataCodewords: 182,
    ecPerBlock: 22,
    g1Blocks: 3,
    g1Data: 36,
    g2Blocks: 2,
    g2Data: 37,
    align: [6, 26, 46],
  },
  {
    version: 10,
    totalCodewords: 346,
    dataCodewords: 216,
    ecPerBlock: 26,
    g1Blocks: 4,
    g1Data: 43,
    g2Blocks: 1,
    g2Data: 44,
    align: [6, 28, 50],
  },
]);

// GF(256) lookup tables with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildGeneratorPoly(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function computeReedSolomonEc(dataBytes, ecLength) {
  const gen = buildGeneratorPoly(ecLength);
  const rem = new Uint8Array(dataBytes.length + ecLength);
  rem.set(dataBytes, 0);
  for (let i = 0; i < dataBytes.length; i += 1) {
    const factor = rem[i];
    if (factor === 0) continue;
    for (let j = 1; j < gen.length; j += 1) {
      rem[i + j] ^= gfMul(gen[j], factor);
    }
  }
  return rem.slice(dataBytes.length);
}

function pickVersionSpec(byteLength) {
  for (let v = 1; v < VERSION_SPECS.length; v += 1) {
    const spec = VERSION_SPECS[v];
    const countBits = v <= 9 ? 8 : 16;
    const totalBitsAvailable = spec.dataCodewords * 8;
    const requiredBits = 4 + countBits + byteLength * 8;
    if (requiredBits <= totalBitsAvailable) {
      return spec;
    }
  }
  throw new RangeError(
    `QR payload too long (${byteLength} bytes). Maximum supported length is 213 bytes.`,
  );
}

function pushBits(target, value, bitCount) {
  for (let i = bitCount - 1; i >= 0; i -= 1) {
    target.push((value >>> i) & 1);
  }
}

function buildDataCodewords(bytes, spec) {
  const bits = [];
  const countBits = spec.version <= 9 ? 8 : 16;
  // Byte mode indicator: 0100
  pushBits(bits, 0b0100, 4);
  pushBits(bits, bytes.length, countBits);
  for (const byte of bytes) {
    pushBits(bits, byte, 8);
  }

  const maxBits = spec.dataCodewords * 8;
  const terminator = Math.min(4, maxBits - bits.length);
  pushBits(bits, 0, terminator);

  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) {
      val = (val << 1) | bits[i + b];
    }
    codewords.push(val);
  }

  let padToggle = 0;
  while (codewords.length < spec.dataCodewords) {
    codewords.push(padToggle === 0 ? 0xec : 0x11);
    padToggle ^= 1;
  }

  return Uint8Array.from(codewords);
}

function interleaveBlocks(dataCodewords, spec) {
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (let i = 0; i < spec.g1Blocks; i += 1) {
    const slice = dataCodewords.slice(offset, offset + spec.g1Data);
    offset += spec.g1Data;
    dataBlocks.push(slice);
    ecBlocks.push(computeReedSolomonEc(slice, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.g2Blocks; i += 1) {
    const slice = dataCodewords.slice(offset, offset + spec.g2Data);
    offset += spec.g2Data;
    dataBlocks.push(slice);
    ecBlocks.push(computeReedSolomonEc(slice, spec.ecPerBlock));
  }

  const result = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) result.push(block[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const block of ecBlocks) {
      result.push(block[i]);
    }
  }
  return Uint8Array.from(result);
}

function createMatrix(size, fill = null) {
  return Array.from({ length: size }, () => Array(size).fill(fill));
}

function placeFinderPattern(modules, isFunction, top, left) {
  const size = modules.length;
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const r = top + dr;
      const c = left + dc;
      if (r < 0 || c < 0 || r >= size || c >= size) continue;
      let dark = false;
      if (dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6) {
        dark =
          dr === 0 ||
          dr === 6 ||
          dc === 0 ||
          dc === 6 ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
      }
      modules[r][c] = dark;
      isFunction[r][c] = true;
    }
  }
}

function placeAlignmentPattern(modules, isFunction, centerR, centerC) {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      modules[centerR + dr][centerC + dc] = dist !== 1;
      isFunction[centerR + dr][centerC + dc] = true;
    }
  }
}

function getAlignmentCenters(version) {
  const coords = VERSION_SPECS[version].align;
  if (coords.length === 0) return [];
  const last = coords[coords.length - 1];
  const centers = [];
  for (const r of coords) {
    for (const c of coords) {
      if ((r === 6 && c === 6) || (r === 6 && c === last) || (r === last && c === 6)) {
        continue;
      }
      centers.push([r, c]);
    }
  }
  return centers;
}

function computeFormatBits(ecLevelBits, maskId) {
  const data = (ecLevelBits << 3) | maskId;
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x1f25 << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function writeFormatBits(modules, isFunction, ecLevelBits, maskId) {
  const size = modules.length;
  const format = computeFormatBits(ecLevelBits, maskId);
  const bitAt = (idx) => Boolean((format >>> idx) & 1);

  // Copy 1 (top-left) — ISO/IEC 18004 Figure 25
  for (let i = 0; i <= 5; i += 1) {
    modules[8][i] = bitAt(14 - i);
    isFunction[8][i] = true;
  }
  modules[8][7] = bitAt(8);
  isFunction[8][7] = true;
  modules[8][8] = bitAt(7);
  isFunction[8][8] = true;
  modules[7][8] = bitAt(6);
  isFunction[7][8] = true;
  for (let i = 0; i <= 5; i += 1) {
    modules[5 - i][8] = bitAt(5 - i);
    isFunction[5 - i][8] = true;
  }

  // Copy 2 (bottom-left vertical + top-right horizontal)
  for (let i = 0; i <= 6; i += 1) {
    modules[size - 1 - i][8] = bitAt(14 - i);
    isFunction[size - 1 - i][8] = true;
  }
  for (let i = 0; i <= 7; i += 1) {
    modules[8][size - 8 + i] = bitAt(7 - i);
    isFunction[8][size - 8 + i] = true;
  }
}

function writeVersionBits(modules, isFunction, version) {
  if (version < 7) return;
  const size = modules.length;
  const bits = computeVersionBits(version);
  for (let i = 0; i < 18; i += 1) {
    const dark = Boolean((bits >>> i) & 1);
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    modules[b][a] = dark;
    isFunction[b][a] = true;
    modules[a][b] = dark;
    isFunction[a][b] = true;
  }
}

function buildFunctionTemplate(version) {
  const size = version * 4 + 17;
  const modules = createMatrix(size, false);
  const isFunction = createMatrix(size, false);

  placeFinderPattern(modules, isFunction, 0, 0);
  placeFinderPattern(modules, isFunction, 0, size - 7);
  placeFinderPattern(modules, isFunction, size - 7, 0);

  for (const [r, c] of getAlignmentCenters(version)) {
    placeAlignmentPattern(modules, isFunction, r, c);
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    modules[6][i] = dark;
    isFunction[6][i] = true;
    modules[i][6] = dark;
    isFunction[i][6] = true;
  }

  // Dark module
  modules[4 * version + 9][8] = true;
  isFunction[4 * version + 9][8] = true;

  // Reserve format & version areas before placing data bits
  writeFormatBits(modules, isFunction, 0b00, 0);
  writeVersionBits(modules, isFunction, version);

  return { size, modules, isFunction };
}

function placeDataBits(modules, isFunction, codewords) {
  const size = modules.length;
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = right - dc;
        if (isFunction[r][c]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          const byte = codewords[bitIndex >>> 3];
          dark = Boolean((byte >>> (7 - (bitIndex & 7))) & 1);
          bitIndex += 1;
        }
        modules[r][c] = dark;
      }
    }
    upward = !upward;
  }
}

function maskBit(maskId, r, c) {
  switch (maskId) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function applyMask(baseModules, isFunction, maskId) {
  const size = baseModules.length;
  const out = createMatrix(size, false);
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      out[r][c] = isFunction[r][c]
        ? baseModules[r][c]
        : maskBit(maskId, r, c)
          ? !baseModules[r][c]
          : baseModules[r][c];
    }
  }
  return out;
}

function computePenalty(modules) {
  const size = modules.length;
  let penalty = 0;

  // N1: runs of 5+ same-color modules in rows and columns
  const scoreLineRuns = (getCell) => {
    for (let i = 0; i < size; i += 1) {
      let runColor = getCell(i, 0);
      let runLen = 1;
      for (let j = 1; j < size; j += 1) {
        const val = getCell(i, j);
        if (val === runColor) {
          runLen += 1;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = val;
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }
  };
  scoreLineRuns((r, c) => modules[r][c]);
  scoreLineRuns((c, r) => modules[r][c]);

  // N2: 2x2 blocks of identical color
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // N3: finder-like 1:1:3:1:1 patterns bordered by 4 light modules
  const isPatternA = (line, idx) =>
    line[idx] &&
    !line[idx + 1] &&
    line[idx + 2] &&
    line[idx + 3] &&
    line[idx + 4] &&
    !line[idx + 5] &&
    line[idx + 6] &&
    !line[idx + 7] &&
    !line[idx + 8] &&
    !line[idx + 9] &&
    !line[idx + 10];
  const isPatternB = (line, idx) =>
    !line[idx] &&
    !line[idx + 1] &&
    !line[idx + 2] &&
    !line[idx + 3] &&
    line[idx + 4] &&
    !line[idx + 5] &&
    line[idx + 6] &&
    line[idx + 7] &&
    line[idx + 8] &&
    !line[idx + 9] &&
    line[idx + 10];

  for (let i = 0; i < size; i += 1) {
    const row = modules[i];
    for (let c = 0; c <= size - 11; c += 1) {
      if (isPatternA(row, c) || isPatternB(row, c)) penalty += 40;
    }
    const col = modules.map((r) => r[i]);
    for (let r = 0; r <= size - 11; r += 1) {
      if (isPatternA(col, r) || isPatternB(col, r)) penalty += 40;
    }
  }

  // N4: dark module ratio deviation from 50%
  let darkCount = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) darkCount += 1;
    }
  }
  const percent = (darkCount * 100) / (size * size);
  const k = Math.floor(Math.abs(percent - 50) / 5);
  penalty += k * 10;

  return penalty;
}

/**
 * Encodes a UTF-8 string into an ISO/IEC 18004 QR Code matrix (Byte mode, EC Level M, Versions 1–10).
 * @param {string} text
 * @returns {{ version: number, size: number, maskId: number, modules: boolean[][] }}
 */
export function encodeQrMatrix(text) {
  const input = String(text ?? '');
  if (input.length === 0) {
    throw new RangeError('QR payload must not be empty.');
  }
  const bytes = new TextEncoder().encode(input);
  const spec = pickVersionSpec(bytes.length);
  const dataCodewords = buildDataCodewords(bytes, spec);
  const interleaved = interleaveBlocks(dataCodewords, spec);

  const { size, modules, isFunction } = buildFunctionTemplate(spec.version);
  placeDataBits(modules, isFunction, interleaved);

  let bestMaskId = 0;
  let bestModules = null;
  let bestPenalty = Infinity;

  for (let maskId = 0; maskId < 8; maskId += 1) {
    const candidate = applyMask(modules, isFunction, maskId);
    const fnMaskCopy = createMatrix(size, false);
    writeFormatBits(candidate, fnMaskCopy, 0b00, maskId);
    const penalty = computePenalty(candidate);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMaskId = maskId;
      bestModules = candidate;
    }
  }

  return {
    version: spec.version,
    size,
    maskId: bestMaskId,
    modules: bestModules,
  };
}

/**
 * Builds a compact SVG `<path d="...">` string drawing every dark module with horizontal run merging.
 * @param {boolean[][]} modules
 * @param {number} [quietZone=4]
 * @returns {string}
 */
export function buildQrSvgPath(modules, quietZone = 4) {
  const size = modules.length;
  const parts = [];
  for (let r = 0; r < size; r += 1) {
    let c = 0;
    while (c < size) {
      if (!modules[r][c]) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < size && modules[r][c]) c += 1;
      parts.push(`M${start + quietZone} ${r + quietZone}h${c - start}v1h-${c - start}z`);
    }
  }
  return parts.join('');
}

// ---------------------------------------------------------------------------
// Orthogonal / aligned QR ImageData decoder fallback (no external deps)
// Used by QrCameraScanner when native BarcodeDetector is unavailable.
// ---------------------------------------------------------------------------

function computeOtsuThreshold(gray) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i += 1) {
    hist[gray[i]] += 1;
  }
  const total = gray.length;
  let sumAll = 0;
  for (let t = 0; t < 256; t += 1) sumAll += t * hist[t];

  let sumBg = 0;
  let weightBg = 0;
  let maxVar = -1;
  let bestStart = 128;
  let bestEnd = 128;

  for (let t = 0; t < 256; t += 1) {
    weightBg += hist[t];
    if (weightBg === 0) continue;
    const weightFg = total - weightBg;
    if (weightFg === 0) break;
    sumBg += t * hist[t];
    const meanBg = sumBg / weightBg;
    const meanFg = (sumAll - sumBg) / weightFg;
    const diff = meanBg - meanFg;
    const betweenVar = weightBg * weightFg * diff * diff;
    if (betweenVar > maxVar) {
      maxVar = betweenVar;
      bestStart = t;
      bestEnd = t;
    } else if (betweenVar === maxVar) {
      bestEnd = t;
    }
  }
  return Math.round((bestStart + bestEnd) / 2);
}

function isFinderRatio(counts) {
  const total = counts[0] + counts[1] + counts[2] + counts[3] + counts[4];
  if (total < 7) return false;
  const moduleSize = total / 7;
  const maxVar = moduleSize * 0.55;
  return (
    Math.abs(moduleSize - counts[0]) < maxVar &&
    Math.abs(moduleSize - counts[1]) < maxVar &&
    Math.abs(3 * moduleSize - counts[2]) < 3 * maxVar &&
    Math.abs(moduleSize - counts[3]) < maxVar &&
    Math.abs(moduleSize - counts[4]) < maxVar
  );
}

function verifyVerticalFinder(binary, width, height, cx, cy, expectedModule) {
  const x = Math.round(cx);
  const y0 = Math.round(cy);
  if (x < 0 || x >= width || y0 < 0 || y0 >= height || !binary[y0 * width + x]) {
    return null;
  }
  const counts = [0, 0, 0, 0, 0];
  let y = y0;
  while (y >= 0 && binary[y * width + x]) {
    counts[2] += 1;
    y -= 1;
  }
  while (y >= 0 && !binary[y * width + x]) {
    counts[1] += 1;
    y -= 1;
  }
  while (y >= 0 && binary[y * width + x]) {
    counts[0] += 1;
    y -= 1;
  }
  const topY = y + 1;

  y = y0 + 1;
  while (y < height && binary[y * width + x]) {
    counts[2] += 1;
    y += 1;
  }
  while (y < height && !binary[y * width + x]) {
    counts[3] += 1;
    y += 1;
  }
  while (y < height && binary[y * width + x]) {
    counts[4] += 1;
    y += 1;
  }
  const bottomY = y;

  if (!isFinderRatio(counts)) return null;
  const total = counts[0] + counts[1] + counts[2] + counts[3] + counts[4];
  const vModule = total / 7;
  if (Math.abs(vModule - expectedModule) > expectedModule * 0.45) return null;

  return {
    cy: (topY + bottomY) / 2,
    moduleSize: (vModule + expectedModule) / 2,
  };
}

function clusterFinderCenters(binary, width, height) {
  const candidates = [];
  const rowStep = Math.max(1, Math.floor(height / 240));

  for (let y = 0; y < height; y += rowStep) {
    const counts = [0, 0, 0, 0, 0];
    let state = 0;
    const rowOff = y * width;

    for (let x = 0; x < width; x += 1) {
      const dark = binary[rowOff + x] === 1;
      if (dark) {
        if (state === 1 || state === 3) state += 1;
        counts[state] += 1;
      } else {
        if (state === 0) {
          if (counts[0] === 0) continue;
          state = 1;
          counts[1] += 1;
        } else if (state === 2) {
          state = 3;
          counts[3] += 1;
        } else if (state === 4) {
          if (isFinderRatio(counts)) {
            const total = counts[0] + counts[1] + counts[2] + counts[3] + counts[4];
            const cx = x - counts[4] - counts[3] - counts[2] / 2;
            const mod = total / 7;
            const verified = verifyVerticalFinder(binary, width, height, cx, y, mod);
            if (verified) {
              candidates.push({ x: cx, y: verified.cy, mod: verified.moduleSize });
            }
          }
          counts[0] = counts[2];
          counts[1] = counts[3];
          counts[2] = counts[4];
          counts[3] = 1;
          counts[4] = 0;
          state = 3;
        } else {
          counts[state] += 1;
        }
      }
    }
    if (state === 4 && isFinderRatio(counts)) {
      const total = counts[0] + counts[1] + counts[2] + counts[3] + counts[4];
      const cx = width - counts[4] - counts[3] - counts[2] / 2;
      const mod = total / 7;
      const verified = verifyVerticalFinder(binary, width, height, cx, y, mod);
      if (verified) {
        candidates.push({ x: cx, y: verified.cy, mod: verified.moduleSize });
      }
    }
  }

  const clusters = [];
  for (const pt of candidates) {
    let matched = false;
    for (const cl of clusters) {
      const avgMod = cl.sumMod / cl.count;
      const dist = Math.hypot(pt.x - cl.sumX / cl.count, pt.y - cl.sumY / cl.count);
      if (dist <= avgMod * 2.5) {
        cl.sumX += pt.x;
        cl.sumY += pt.y;
        cl.sumMod += pt.mod;
        cl.count += 1;
        matched = true;
        break;
      }
    }
    if (!matched) {
      clusters.push({ sumX: pt.x, sumY: pt.y, sumMod: pt.mod, count: 1 });
    }
  }

  return clusters
    .filter((cl) => cl.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6)
    .map((cl) => ({
      x: cl.sumX / cl.count,
      y: cl.sumY / cl.count,
      mod: cl.sumMod / cl.count,
      count: cl.count,
    }));
}

function orderFinderPatterns(centers) {
  if (centers.length < 3) return null;
  const [p0, p1, p2] = centers;
  const d01 = Math.hypot(p0.x - p1.x, p0.y - p1.y);
  const d12 = Math.hypot(p1.x - p2.x, p1.y - p2.y);
  const d02 = Math.hypot(p0.x - p2.x, p0.y - p2.y);

  let topLeft;
  let a;
  let b;
  if (d12 >= d01 && d12 >= d02) {
    topLeft = p0;
    a = p1;
    b = p2;
  } else if (d02 >= d01 && d02 >= d12) {
    topLeft = p1;
    a = p0;
    b = p2;
  } else {
    topLeft = p2;
    a = p0;
    b = p1;
  }

  // Cross product (a - tl) x (b - tl) determines right vs bottom in screen coords (+y down)
  const cross = (a.x - topLeft.x) * (b.y - topLeft.y) - (a.y - topLeft.y) * (b.x - topLeft.x);
  const topRight = cross > 0 ? a : b;
  const bottomLeft = cross > 0 ? b : a;

  return { topLeft, topRight, bottomLeft };
}

function decodeFormatInfo(rawBits) {
  let best = null;
  let bestDist = Infinity;
  for (let maskId = 0; maskId < 8; maskId += 1) {
    const candidate = computeFormatBits(0b00, maskId);
    let diff = candidate ^ rawBits;
    let dist = 0;
    while (diff) {
      dist += diff & 1;
      diff >>>= 1;
    }
    if (dist < bestDist) {
      bestDist = dist;
      best = { ecLevelBits: 0b00, maskId, dist };
    }
  }
  return best && best.dist <= 3 ? best : null;
}

function buildDecodedFunctionMask(version, size) {
  const isFunction = createMatrix(size, false);
  const dummy = createMatrix(size, false);
  placeFinderPattern(dummy, isFunction, 0, 0);
  placeFinderPattern(dummy, isFunction, 0, size - 7);
  placeFinderPattern(dummy, isFunction, size - 7, 0);
  for (const [r, c] of getAlignmentCenters(version)) {
    placeAlignmentPattern(dummy, isFunction, r, c);
  }
  for (let i = 8; i < size - 8; i += 1) {
    isFunction[6][i] = true;
    isFunction[i][6] = true;
  }
  isFunction[4 * version + 9][8] = true;
  writeFormatBits(dummy, isFunction, 0b00, 0);
  writeVersionBits(dummy, isFunction, version);
  return isFunction;
}

function extractCodewords(modules, version) {
  const size = modules.length;
  // Read format bits from copy 1 (top-left)
  let raw1 = 0;
  for (let i = 0; i <= 5; i += 1) raw1 = (raw1 << 1) | (modules[8][i] ? 1 : 0);
  raw1 = (raw1 << 1) | (modules[8][7] ? 1 : 0);
  raw1 = (raw1 << 1) | (modules[8][8] ? 1 : 0);
  raw1 = (raw1 << 1) | (modules[7][8] ? 1 : 0);
  for (let i = 5; i >= 0; i -= 1) raw1 = (raw1 << 1) | (modules[i][8] ? 1 : 0);

  let format = decodeFormatInfo(raw1);
  if (!format) {
    let raw2 = 0;
    for (let i = 0; i <= 6; i += 1) raw2 = (raw2 << 1) | (modules[size - 1 - i][8] ? 1 : 0);
    for (let i = 0; i <= 7; i += 1) raw2 = (raw2 << 1) | (modules[8][size - 8 + i] ? 1 : 0);
    format = decodeFormatInfo(raw2);
  }
  if (!format) return null;

  const isFunction = buildDecodedFunctionMask(version, size);
  const spec = VERSION_SPECS[version];
  const bits = [];
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = right - dc;
        if (isFunction[r][c]) continue;
        const raw = modules[r][c];
        const bit = maskBit(format.maskId, r, c) ? !raw : raw;
        bits.push(bit ? 1 : 0);
      }
    }
    upward = !upward;
  }

  const allBytes = [];
  for (let i = 0; i + 8 <= bits.length && allBytes.length < spec.totalCodewords; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) val = (val << 1) | bits[i + b];
    allBytes.push(val);
  }
  if (allBytes.length < spec.dataCodewords) return null;

  // De-interleave data codewords across blocks
  const blockCount = spec.g1Blocks + spec.g2Blocks;
  const blockLengths = [
    ...Array(spec.g1Blocks).fill(spec.g1Data),
    ...Array(spec.g2Blocks).fill(spec.g2Data),
  ];
  const blocks = blockLengths.map(() => []);
  const maxDataLen = Math.max(...blockLengths);
  let idx = 0;
  for (let i = 0; i < maxDataLen; i += 1) {
    for (let b = 0; b < blockCount; b += 1) {
      if (i < blockLengths[b]) {
        blocks[b].push(allBytes[idx]);
        idx += 1;
      }
    }
  }

  const ordered = [];
  for (const block of blocks) {
    ordered.push(...block);
  }
  return ordered;
}

function parseByteModePayload(dataBytes, version) {
  let bitPos = 0;
  const readBits = (count) => {
    let val = 0;
    for (let i = 0; i < count; i += 1) {
      const byteIdx = bitPos >>> 3;
      if (byteIdx >= dataBytes.length) return null;
      val = (val << 1) | ((dataBytes[byteIdx] >>> (7 - (bitPos & 7))) & 1);
      bitPos += 1;
    }
    return val;
  };

  const mode = readBits(4);
  if (mode !== 0b0100) return null;
  const countBits = version <= 9 ? 8 : 16;
  const byteLen = readBits(countBits);
  if (byteLen === null || byteLen <= 0 || byteLen > 213) return null;

  const out = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i += 1) {
    const b = readBits(8);
    if (b === null) return null;
    out[i] = b;
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(out);
  } catch {
    return null;
  }
}

/**
 * Decodes an aligned/orthogonal QR code (Level M, Byte mode, Versions 1–10) from RGBA ImageData.
 * Intended as a reliable local fallback when `window.BarcodeDetector` is unavailable.
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} imageData
 * @returns {string | null}
 */
export function decodeAlignedQrImageData(imageData) {
  if (!imageData?.data || !imageData.width || !imageData.height) return null;
  const { data, width, height } = imageData;
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i += 1) {
    const o = i * 4;
    gray[i] = (data[o] * 77 + data[o + 1] * 150 + data[o + 2] * 29) >> 8;
  }
  const threshold = computeOtsuThreshold(gray);
  const binary = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i += 1) {
    binary[i] = gray[i] < threshold ? 1 : 0;
  }

  const centers = clusterFinderCenters(binary, width, height);
  const ordered = orderFinderPatterns(centers);
  if (!ordered) return null;

  const { topLeft, topRight, bottomLeft } = ordered;
  const spanX = Math.hypot(topRight.x - topLeft.x, topRight.y - topLeft.y);
  const spanY = Math.hypot(bottomLeft.x - topLeft.x, bottomLeft.y - topLeft.y);
  const avgMod = (topLeft.mod + topRight.mod + bottomLeft.mod) / 3;
  if (avgMod <= 0.5) return null;

  const rawSize = (spanX + spanY) / (2 * avgMod) + 7;
  const version = Math.round((rawSize - 17) / 4);
  if (version < 1 || version > 10) return null;
  const size = version * 4 + 17;

  // Map module grid coordinates (c, r) -> image coordinates via affine basis from 3 finder centers
  const denom = size - 7;
  const ux = (topRight.x - topLeft.x) / denom;
  const uy = (topRight.y - topLeft.y) / denom;
  const vx = (bottomLeft.x - topLeft.x) / denom;
  const vy = (bottomLeft.y - topLeft.y) / denom;
  const originX = topLeft.x - 3 * ux - 3 * vx;
  const originY = topLeft.y - 3 * uy - 3 * vy;

  const modules = createMatrix(size, false);
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      const px = Math.round(originX + c * ux + r * vx);
      const py = Math.round(originY + c * uy + r * vy);
      if (px < 0 || py < 0 || px >= width || py >= height) return null;
      modules[r][c] = binary[py * width + px] === 1;
    }
  }

  const dataBytes = extractCodewords(modules, version);
  if (!dataBytes) return null;
  return parseByteModePayload(dataBytes, version);
}
