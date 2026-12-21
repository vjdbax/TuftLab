/**
 * Тесты PNG-кодека benchmark-раннера (TASK 008).
 *
 * Проверяются: round-trip encode→decode (RGBA), декодирование PNG всех
 * поддерживаемых цветовых типов (0/2/3/4/6) и фильтров 0–4, фиксированный
 * CRC32, защита от битого входа. «Эталонный» CRC берётся из node:zlib,
 * чтобы не полагаться на собственную реализацию.
 */
import { describe, expect, it } from 'vitest';
import { deflateSync, crc32 as zlibCrc32 } from 'node:zlib';
import { crc32, decodePng, encodePng } from './png';

function u32(value: number): Uint8Array {
  return new Uint8Array([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const p of parts) length += p.length;
  const out = new Uint8Array(length);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

/** Собирает PNG из готовых отфильтрованных строк (для decode-тестов). */
function buildPngManual(options: {
  width: number;
  height: number;
  colorType: number;
  filteredLines: Uint8Array[]; // каждая строка уже включает байт фильтра
  palette?: Uint8Array;
  trns?: Uint8Array;
}): Uint8Array {
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const body = concat([
      new Uint8Array([type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3)]),
      data,
    ]);
    return concat([u32(data.length), body, u32(zlibCrc32(body))]);
  };

  const ihdr = new Uint8Array(13);
  ihdr.set(u32(options.width), 0);
  ihdr.set(u32(options.height), 4);
  ihdr[8] = 8;
  ihdr[9] = options.colorType;
  ihdr[12] = 0;

  const raw = concat(options.filteredLines);
  const parts: Uint8Array[] = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
  ];
  if (options.palette) parts.push(chunk('PLTE', options.palette));
  if (options.trns) parts.push(chunk('tRNS', options.trns));
  parts.push(chunk('IDAT', new Uint8Array(deflateSync(raw))));
  parts.push(chunk('IEND', new Uint8Array(0)));
  return concat(parts);
}

/** Применяет фильтр PNG к строке (forward-encoding). */
function applyFilter(
  filter: number,
  line: Uint8Array,
  previous: Uint8Array | null,
  bpp: number
): Uint8Array {
  const out = new Uint8Array(line.length + 1);
  out[0] = filter;
  for (let x = 0; x < line.length; x++) {
    const raw = line[x];
    const left = x >= bpp ? line[x - bpp] : 0;
    const up = previous ? previous[x] : 0;
    const upLeft = previous && x >= bpp ? previous[x - bpp] : 0;
    let value: number;
    switch (filter) {
      case 0:
        value = raw;
        break;
      case 1:
        value = (raw - left) & 0xff;
        break;
      case 2:
        value = (raw - up) & 0xff;
        break;
      case 3:
        value = (raw - Math.floor((left + up) / 2)) & 0xff;
        break;
      case 4:
        value = (raw - paeth(left, up, upLeft)) & 0xff;
        break;
      default:
        throw new Error(`bad filter ${filter}`);
    }
    out[x + 1] = value;
  }
  return out;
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

describe('scripts/lib/png', () => {
  it('crc32 совпадает с node:zlib', () => {
    const sample = new TextEncoder().encode('TuftLab PNG diagnostics 12345');
    expect(crc32(sample)).toBe(zlibCrc32(sample));
    expect(crc32(new Uint8Array(0))).toBe(zlibCrc32(new Uint8Array(0)));
  });

  it('round-trip: encode → decode RGBA', () => {
    const width = 13;
    const height = 7;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 37 + (i % 11)) & 0xff;
    const encoded = encodePng(width, height, rgba);
    const decoded = decodePng(encoded);
    expect(decoded.width).toBe(width);
    expect(decoded.height).toBe(height);
    expect(Array.from(decoded.data)).toEqual(Array.from(rgba));
  });

  it('decode: color type 0 (grayscale)', () => {
    const png = buildPngManual({
      width: 2,
      height: 2,
      colorType: 0,
      filteredLines: [
        new Uint8Array([0, 10, 20]),
        new Uint8Array([0, 30, 40]),
      ],
    });
    const { data } = decodePng(png);
    expect(Array.from(data)).toEqual([10, 10, 10, 255, 20, 20, 20, 255, 30, 30, 30, 255, 40, 40, 40, 255]);
  });

  it('decode: color type 2 (RGB)', () => {
    const png = buildPngManual({
      width: 2,
      height: 1,
      colorType: 2,
      filteredLines: [new Uint8Array([0, 255, 0, 0, 0, 255, 0])],
    });
    const { data } = decodePng(png);
    expect(Array.from(data)).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
  });

  it('decode: color type 3 (palette + tRNS)', () => {
    const png = buildPngManual({
      width: 3,
      height: 1,
      colorType: 3,
      palette: new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255]),
      trns: new Uint8Array([128]),
      filteredLines: [new Uint8Array([0, 0, 1, 2])],
    });
    const { data } = decodePng(png);
    expect(Array.from(data)).toEqual([
      255, 0, 0, 128, // индекс 0 → альфа из tRNS
      0, 255, 0, 255, // индекс 1 → без tRNS → 255
      0, 0, 255, 255,
    ]);
  });

  it('decode: color type 4 (gray + alpha)', () => {
    const png = buildPngManual({
      width: 2,
      height: 1,
      colorType: 4,
      filteredLines: [new Uint8Array([0, 100, 55, 200, 128])],
    });
    const { data } = decodePng(png);
    expect(Array.from(data)).toEqual([100, 100, 100, 55, 200, 200, 200, 128]);
  });

  it('decode: все фильтры 0–4 (RGBA, 4×3)', () => {
    const width = 4;
    const height = 3;
    const bpp = 4;
    const lines: Uint8Array[] = [];
    const original: Uint8ClampedArray = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      const line = new Uint8Array(width * bpp);
      for (let x = 0; x < line.length; x++) {
        const value = (x * 31 + y * 17 + (x * y) % 13) & 0xff;
        line[x] = value;
        original[y * width * bpp + x] = value;
      }
      lines.push(line);
    }
    // Фильтры: 0,1,2,3,4 (последняя строка — 4, всего 3 строки: 0,1,2; добавим 4 через 5 строк нет — используем 3 строки и прогоним фильтр 4 отдельно ниже).
    const filtered = [0, 1, 2].map((f, y) => applyFilter(f, lines[y], y > 0 ? lines[y - 1] : null, bpp));
    const png = buildPngManual({ width, height, colorType: 6, filteredLines: filtered });
    expect(Array.from(decodePng(png).data)).toEqual(Array.from(original));

    // Отдельно: фильтры 3 (Average) и 4 (Paeth) на 5 строках.
    const h2 = 5;
    const lines2: Uint8Array[] = [];
    const original2 = new Uint8ClampedArray(width * h2 * 4);
    for (let y = 0; y < h2; y++) {
      const line = new Uint8Array(width * bpp);
      for (let x = 0; x < line.length; x++) {
        const value = (y * 40 + x * 7 + 3) & 0xff;
        line[x] = value;
        original2[y * width * bpp + x] = value;
      }
      lines2.push(line);
    }
    const filters2 = [3, 4, 3, 4, 0];
    const filtered2 = filters2.map((f, y) =>
      applyFilter(f, lines2[y], y > 0 ? lines2[y - 1] : null, bpp)
    );
    const png2 = buildPngManual({ width, height: h2, colorType: 6, filteredLines: filtered2 });
    expect(Array.from(decodePng(png2).data)).toEqual(Array.from(original2));
  });

  it('encode: защита от некорректного входа', () => {
    expect(() => encodePng(0, 1, new Uint8ClampedArray(0))).toThrow();
    expect(() => encodePng(2, 2, new Uint8ClampedArray(10))).toThrow();
  });

  it('decode: защита от битого входа', () => {
    expect(() => decodePng(new Uint8Array([1, 2, 3]))).toThrow();
    expect(() => decodePng(new Uint8Array(32))).toThrow();
  });
});
