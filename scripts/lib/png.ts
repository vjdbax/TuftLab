/**
 * Минимальный PNG-кодек для benchmark-раннера (TASK 008).
 *
 * Только чистый Node (node:zlib) — без новых зависимостей и без нативной
 * компиляции. Поддержка:
 *  - decode: 8 бит/канал, non-interlaced, цветовые типы 0 (gray),
 *    2 (RGB), 3 (палитра + PLTE/tRNS), 4 (gray+alpha), 6 (RGBA);
 *    фильтры 0–4 (None/Sub/Up/Average/Paeth).
 *  - encode: RGBA → PNG (color type 6, фильтр None на каждую строку).
 *
 * Ограничение: 16-битные, interlaced (Adam7) и сжатые не-PNG (JPEG)
 * не поддерживаются — задокументировано в docs/vectorization-diagnostics.md.
 */
import { deflateSync, inflateSync } from 'node:zlib';

export interface DecodedPng {
  width: number;
  height: number;
  /** RGBA, длина = width * height * 4. */
  data: Uint8ClampedArray;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/* ------------------------------------------------------------------ */
/*  CRC32 (таблица, совместима с zlib.crc32)                            */
/* ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/* ------------------------------------------------------------------ */
/*  Вспомогательные                                                    */
/* ------------------------------------------------------------------ */

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function writeU32(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Число каналов цветового типа PNG. */
function channelsFor(colorType: number): number {
  switch (colorType) {
    case 0:
      return 1; // gray
    case 2:
      return 3; // rgb
    case 3:
      return 1; // palette index
    case 4:
      return 2; // gray + alpha
    case 6:
      return 4; // rgba
    default:
      throw new Error(`png: unsupported color type ${colorType}`);
  }
}

/* ------------------------------------------------------------------ */
/*  Decode                                                             */
/* ------------------------------------------------------------------ */

export function decodePng(bytes: Uint8Array): DecodedPng {
  if (bytes.length < 8) throw new Error('png: too short');
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) throw new Error('png: bad signature');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let paletteAlpha: Uint8Array | null = null;
  let grayTrns: number[] | null = null;
  let rgbTrns: number[] | null = null;
  const idatParts: Uint8Array[] = [];

  while (offset + 8 <= bytes.length) {
    const length = readU32(bytes, offset);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) throw new Error(`png: truncated chunk ${type}`);
    const data = bytes.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      width = readU32(data, 0);
      height = readU32(data, 4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
      if (data[10] !== 0 || data[11] !== 0) throw new Error('png: bad compression/filter method');
    } else if (type === 'PLTE') {
      palette = data.slice();
    } else if (type === 'tRNS') {
      if (colorType === 3) {
        paletteAlpha = data.slice();
      } else if (colorType === 0) {
        grayTrns = [data[1], data[0]]; // значение gray (16 бит BE, low byte)
      } else if (colorType === 2) {
        rgbTrns = [data[1], data[0], data[3], data[2]];
      }
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4; // данные + CRC
  }

  if (width <= 0 || height <= 0) throw new Error('png: missing IHDR');
  if (bitDepth !== 8) throw new Error(`png: unsupported bit depth ${bitDepth} (only 8)`);
  if (interlace !== 0) throw new Error('png: interlaced PNG is not supported');
  if (idatParts.length === 0) throw new Error('png: missing IDAT');

  let idatLength = 0;
  for (const part of idatParts) idatLength += part.length;
  const idat = new Uint8Array(idatLength);
  let idatOffset = 0;
  for (const part of idatParts) {
    idat.set(part, idatOffset);
    idatOffset += part.length;
  }

  const inflated = new Uint8Array(inflateSync(idat));
  const channels = channelsFor(colorType);
  const bpp = channels; // bitDepth = 8 → байт на канал
  const stride = width * channels;
  const expected = (stride + 1) * height;
  if (inflated.length < expected) {
    throw new Error(`png: inflated data too short (${inflated.length} < ${expected})`);
  }

  // Распаковка фильтров (recon).
  const recon = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const raw = inflated[src + x];
      const left = x >= bpp ? recon[dst + x - bpp] : 0;
      const up = y > 0 ? recon[dst - stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? recon[dst - stride + x - bpp] : 0;
      let value: number;
      switch (filter) {
        case 0:
          value = raw;
          break;
        case 1:
          value = raw + left;
          break;
        case 2:
          value = raw + up;
          break;
        case 3:
          value = raw + Math.floor((left + up) / 2);
          break;
        case 4:
          value = raw + paeth(left, up, upLeft);
          break;
        default:
          throw new Error(`png: unknown filter ${filter}`);
      }
      recon[dst + x] = value & 0xff;
    }
  }

  // Конвертация в RGBA.
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const src = i * channels;
    const dst = i * 4;
    switch (colorType) {
      case 0: {
        const g = recon[src];
        const isTrns = grayTrns !== null && g === grayTrns[0];
        rgba[dst] = g;
        rgba[dst + 1] = g;
        rgba[dst + 2] = g;
        rgba[dst + 3] = isTrns ? 0 : 255;
        break;
      }
      case 2: {
        const r = recon[src];
        const g = recon[src + 1];
        const b = recon[src + 2];
        const isTrns =
          rgbTrns !== null && r === rgbTrns[0] && g === rgbTrns[1] && b === rgbTrns[2];
        rgba[dst] = r;
        rgba[dst + 1] = g;
        rgba[dst + 2] = b;
        rgba[dst + 3] = isTrns ? 0 : 255;
        break;
      }
      case 3: {
        const idx = recon[src];
        if (!palette) throw new Error('png: indexed image without PLTE');
        const base = idx * 3;
        rgba[dst] = palette[base] ?? 0;
        rgba[dst + 1] = palette[base + 1] ?? 0;
        rgba[dst + 2] = palette[base + 2] ?? 0;
        rgba[dst + 3] = paletteAlpha && idx < paletteAlpha.length ? paletteAlpha[idx] : 255;
        break;
      }
      case 4: {
        rgba[dst] = recon[src];
        rgba[dst + 1] = recon[src];
        rgba[dst + 2] = recon[src];
        rgba[dst + 3] = recon[src + 1];
        break;
      }
      case 6: {
        rgba[dst] = recon[src];
        rgba[dst + 1] = recon[src + 1];
        rgba[dst + 2] = recon[src + 2];
        rgba[dst + 3] = recon[src + 3];
        break;
      }
      default:
        throw new Error(`png: unsupported color type ${colorType}`);
    }
  }

  return { width, height, data: rgba };
}

/* ------------------------------------------------------------------ */
/*  Encode                                                             */
/* ------------------------------------------------------------------ */

function buildChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeU32(chunk, 0, data.length);
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  const crcInput = chunk.subarray(4, 8 + data.length);
  writeU32(chunk, 8 + data.length, crc32(crcInput));
  return chunk;
}

/** Кодирует RGBA-растр в PNG (color type 6, фильтр None). */
export function encodePng(width: number, height: number, rgba: Uint8ClampedArray): Uint8Array {
  if (width <= 0 || height <= 0) throw new Error('png: empty image');
  if (rgba.length !== width * height * 4) {
    throw new Error(`png: expected RGBA length ${width * height * 4}, got ${rgba.length}`);
  }

  const ihdr = new Uint8Array(13);
  writeU32(ihdr, 0, width);
  writeU32(ihdr, 4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0; // no interlace

  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = new Uint8Array(deflateSync(raw));

  const signature = new Uint8Array(PNG_SIGNATURE);
  const ihdrChunk = buildChunk('IHDR', ihdr);
  const idatChunk = buildChunk('IDAT', idat);
  const iendChunk = buildChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(
    signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  );
  let pos = 0;
  for (const part of [signature, ihdrChunk, idatChunk, iendChunk]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}
