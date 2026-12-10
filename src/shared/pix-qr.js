/**
 * Local Pix BR Code (EMV) payload builder and pure-JS QR Code SVG generator.
 * Zero external libraries or network calls.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

// Galois Field GF(256) lookup tables with primitive polynomial 0x11D (285)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildGeneratorPoly(ecCount) {
  let poly = [1];
  for (let i = 0; i < ecCount; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function computeRsEcc(dataBytes, ecCount) {
  const gen = buildGeneratorPoly(ecCount);
  const res = new Uint8Array(dataBytes.length + ecCount);
  res.set(dataBytes, 0);
  for (let i = 0; i < dataBytes.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(dataBytes.length);
}

// ISO/IEC 18004 ECC Level L specs for Versions 1..9 (Byte mode capacity = totalData - 2)
const QR_SPECS_L = [
  null,
  { size: 21, totalData: 19, ecPerBlock: 7, blocks: [19], align: [] },
  { size: 25, totalData: 34, ecPerBlock: 10, blocks: [34], align: [6, 18] },
  { size: 29, totalData: 55, ecPerBlock: 15, blocks: [55], align: [6, 22] },
  { size: 33, totalData: 80, ecPerBlock: 20, blocks: [80], align: [6, 26] },
  { size: 37, totalData: 108, ecPerBlock: 26, blocks: [108], align: [6, 30] },
  { size: 41, totalData: 136, ecPerBlock: 18, blocks: [68, 68], align: [6, 34] },
  { size: 45, totalData: 156, ecPerBlock: 20, blocks: [78, 78], align: [6, 22, 38] },
  { size: 49, totalData: 194, ecPerBlock: 24, blocks: [97, 97], align: [6, 24, 42] },
  { size: 53, totalData: 232, ecPerBlock: 30, blocks: [116, 116], align: [6, 26, 46] }
];

const VERSION_INFO_BITS = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99
};

/**
 * Computes CRC16-CCITT (0xFFFF / poly 0x1021) for EMV QR / Pix BR Code.
 * @param {string} payload
 * @returns {string} 4-char uppercase hex
 */
export function computeCrc16Ccitt(payload) {
  let crc = 0xffff;
  const bytes = new TextEncoder().encode(payload);
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      if (crc & 0x8000) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function tlv(id, value) {
  const len = String(value.length).padStart(2, '0');
  return `${id}${len}${value}`;
}

function cleanMerchantField(value, maxLen, fallback) {
  const ascii = String(value || fallback)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9 ]+/g, ' ')
    .trim()
    .toUpperCase()
    .slice(0, maxLen);
  return ascii || fallback;
}

/**
 * Builds a static Pix BR Code (EMV) string from a Pix key.
 * @param {{ pixKey: string, merchantName?: string, merchantCity?: string, txid?: string }} params
 * @returns {string}
 */
export function buildPixBrCode({
  pixKey,
  merchantName = 'CHRONOCHAT',
  merchantCity = 'BRASIL',
  txid = '***'
}) {
  const key = String(pixKey || '').trim();
  if (!key) return '';

  const name = cleanMerchantField(merchantName, 25, 'CHRONOCHAT');
  const city = cleanMerchantField(merchantCity, 15, 'BRASIL');
  const cleanTxid = String(txid || '***').replace(/[^a-zA-Z0-9*]/g, '').slice(0, 25) || '***';

  const merchantAccount = tlv('00', 'br.gov.bcb.pix') + tlv('01', key);
  const additionalData = tlv('05', cleanTxid);

  const withoutCrc =
    tlv('00', '01') +
    tlv('26', merchantAccount) +
    tlv('52', '0000') +
    tlv('53', '986') +
    tlv('58', 'BR') +
    tlv('59', name) +
    tlv('60', city) +
    tlv('62', additionalData) +
    '6304';

  return `${withoutCrc}${computeCrc16Ccitt(withoutCrc)}`;
}

function computeFormatBits(maskId) {
  // ECC Level L = 01 (binary) -> 5-bit value = (0b01 << 3) | maskId
  const data = (0b01 << 3) | maskId;
  let rem = data << 10;
  const gen = 0b10100110111;
  for (let bit = 14; bit >= 10; bit--) {
    if (rem & (1 << bit)) {
      rem ^= gen << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function evalPenalty(matrix) {
  const n = matrix.length;
  let penalty = 0;

  // Rule 1: 5+ consecutive modules in same color
  for (let r = 0; r < n; r++) {
    let runH = 1;
    let runV = 1;
    for (let c = 1; c < n; c++) {
      if (matrix[r][c] === matrix[r][c - 1]) {
        runH += 1;
        if (runH === 5) penalty += 3;
        else if (runH > 5) penalty += 1;
      } else {
        runH = 1;
      }

      if (matrix[c][r] === matrix[c - 1][r]) {
        runV += 1;
        if (runV === 5) penalty += 3;
        else if (runV > 5) penalty += 1;
      } else {
        runV = 1;
      }
    }
  }

  // Rule 2: 2x2 uniform blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = matrix[r][c];
      if (v === matrix[r][c + 1] && v === matrix[r + 1][c] && v === matrix[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  return penalty;
}

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
];

/**
 * Generates a QR Code boolean matrix (true = dark module) using ECC Level L, Byte mode.
 * @param {string} text
 * @returns {boolean[][]}
 */
export function generateQrMatrix(text) {
  const utf8 = new TextEncoder().encode(String(text || ''));
  let version = 0;
  for (let v = 1; v < QR_SPECS_L.length; v++) {
    // 4-bit mode (0100) + 8-bit count + payload + 4-bit terminator = 2 bytes overhead
    if (utf8.length + 2 <= QR_SPECS_L[v].totalData) {
      version = v;
      break;
    }
  }
  if (!version) {
    throw new Error('Payload too long for built-in QR matrix');
  }

  const spec = QR_SPECS_L[version];
  const bits = [];
  const pushBits = (val, count) => {
    for (let i = count - 1; i >= 0; i--) {
      bits.push((val >> i) & 1);
    }
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(utf8.length, 8);
  for (const byte of utf8) {
    pushBits(byte, 8);
  }

  const totalDataBits = spec.totalData * 8;
  const termLen = Math.min(4, totalDataBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b];
    dataBytes.push(byte);
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (dataBytes.length < spec.totalData) {
    dataBytes.push(padBytes[padIdx % 2]);
    padIdx += 1;
  }

  // Split blocks & interleave data + ECC codewords
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const blockLen of spec.blocks) {
    const slice = new Uint8Array(dataBytes.slice(offset, offset + blockLen));
    dataBlocks.push(slice);
    ecBlocks.push(computeRsEcc(slice, spec.ecPerBlock));
    offset += blockLen;
  }

  const finalBits = [];
  const maxDataLen = Math.max(...spec.blocks);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) {
        for (let b = 7; b >= 0; b--) finalBits.push((blk[i] >> b) & 1);
      }
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of ecBlocks) {
      for (let b = 7; b >= 0; b--) finalBits.push((blk[i] >> b) & 1);
    }
  }

  const n = spec.size;
  const isFunc = Array.from({ length: n }, () => new Uint8Array(n));
  const base = Array.from({ length: n }, () => new Uint8Array(n));

  const setFunc = (r, c, dark) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    isFunc[r][c] = 1;
    base[r][c] = dark ? 1 : 0;
  };

  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        const inBorder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inBorder &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunc(r, c, dark);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Alignment patterns
  const alignCoords = spec.align;
  for (const ar of alignCoords) {
    for (const ac of alignCoords) {
      if (isFunc[ar][ac]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setFunc(ar + dr, ac + dc, dark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    const dark = i % 2 === 0;
    if (!isFunc[6][i]) setFunc(6, i, dark);
    if (!isFunc[i][6]) setFunc(i, 6, dark);
  }

  // Dark module + reserve format info areas
  setFunc(n - 8, 8, true);
  for (let i = 0; i < 9; i++) {
    if (!isFunc[8][i]) setFunc(8, i, false);
    if (!isFunc[i][8]) setFunc(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    if (!isFunc[8][n - 1 - i]) setFunc(8, n - 1 - i, false);
    if (!isFunc[n - 1 - i][8]) setFunc(n - 1 - i, 8, false);
  }

  // Version info blocks for Version >= 7
  const vBits = VERSION_INFO_BITS[version];
  if (vBits) {
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((vBits >> i) & 1);
      const a = Math.floor(i / 3);
      const b = (i % 3) + n - 11;
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Place data bits in upward/downward zigzag columns (skipping col 6)
  let bitIdx = 0;
  let upward = true;
  for (let rightCol = n - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol -= 1;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (const dc of [0, -1]) {
        const c = rightCol + dc;
        if (!isFunc[r][c]) {
          base[r][c] = bitIdx < finalBits.length ? finalBits[bitIdx++] : 0;
        }
      }
    }
    upward = !upward;
  }

  // Try all 8 masks and keep lowest penalty score
  let bestMatrix = null;
  let bestScore = Infinity;

  for (let maskId = 0; maskId < 8; maskId++) {
    const candidate = base.map((row) => new Uint8Array(row));
    const fn = MASK_FNS[maskId];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!isFunc[r][c] && fn(r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }

    const fmt = computeFormatBits(maskId);
    for (let i = 0; i < 15; i++) {
      const bit = (fmt >> i) & 1;
      // Copy 1: top-left around finder
      if (i < 6) candidate[8][i] = bit;
      else if (i < 8) candidate[8][i + 1] = bit;
      else candidate[14 - i][8] = bit;

      // Copy 2: bottom-left & top-right
      if (i < 8) candidate[8][n - 1 - i] = bit;
      else candidate[n - 15 + i][8] = bit;
    }
    candidate[n - 8][8] = 1;

    const score = evalPenalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMatrix = candidate;
    }
  }

  return bestMatrix.map((row) => Array.from(row, (v) => v === 1));
}

/**
 * Renders a QR Code SVG element locally via createElementNS (zero innerHTML).
 * @param {string} text
 * @param {{ size?: number, fg?: string, bg?: string, quietZone?: number }} [opts]
 * @returns {SVGSVGElement | null}
 */
export function createQrSvgElement(text, { size = 128, fg = '#0d111a', bg = '#ffffff', quietZone = 2 } = {}) {
  if (!text || typeof document === 'undefined') return null;
  const matrix = generateQrMatrix(text);
  const dim = matrix.length + quietZone * 2;

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${dim} ${dim}`);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');

  const bgRect = document.createElementNS(SVG_NS, 'rect');
  bgRect.setAttribute('width', String(dim));
  bgRect.setAttribute('height', String(dim));
  bgRect.setAttribute('fill', bg);
  svg.appendChild(bgRect);

  const pathParts = [];
  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix.length; c++) {
      if (matrix[r][c]) {
        pathParts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }

  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', pathParts.join(''));
  path.setAttribute('fill', fg);
  svg.appendChild(path);
  return svg;
}
