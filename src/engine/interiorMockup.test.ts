/**
 * Юнит-тесты для src/engine/interiorMockup.ts
 * Запуск: npm run test
 */
import { describe, it, expect } from 'vitest';
import {
  computeHomography,
  invertMatrix3x3,
  applyMatrix3x3,
  renderRugInRoom,
  homographyToMatrix3d,
  computeRugMatrix3d,
  applyPileTexture,
} from './interiorMockup';
import type { Matrix3x3, Point2D } from './interiorMockup';

/* ------------------------------------------------------------------ */
/*  computeHomography                                                 */
/* ------------------------------------------------------------------ */

describe('computeHomography', () => {
  it('тождественное преобразование: те же точки -> матрица единичная', () => {
    const pts: Point2D[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    const H = computeHomography(pts, pts);

    // Проверяем, что единичная матрица отображает каждую точку в себя.
    for (const p of pts) {
      const mapped = applyMatrix3x3(H, p.x, p.y);
      expect(mapped.x).toBeCloseTo(p.x, 1);
      expect(mapped.y).toBeCloseTo(p.y, 1);
    }
  });

  it('перспективное преобразование: квадрат в трапецию', () => {
    const src: Point2D[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    const dst: Point2D[] = [
      { x: 20, y: 30 },
      { x: 120, y: 25 },
      { x: 110, y: 130 },
      { x: 10, y: 120 },
    ];
    const H = computeHomography(src, dst);

    // Каждая исходная точка должна отображаться в соответствующую целевую.
    for (let i = 0; i < 4; i++) {
      const mapped = applyMatrix3x3(H, src[i].x, src[i].y);
      expect(mapped.x).toBeCloseTo(dst[i].x, 1);
      expect(mapped.y).toBeCloseTo(dst[i].y, 1);
    }
  });

  it('выбрасывает ошибку при коллинеарных точках', () => {
    const collinear: Point2D[] = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
      { x: 30, y: 0 },
    ];
    const dst: Point2D[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    expect(() => computeHomography(collinear, dst)).toThrow();
  });

  it('выбрасывает ошибку при менее чем 4 точках', () => {
    expect(() =>
      computeHomography(
        [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }],
        [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }],
      ),
    ).toThrow();
  });
});

/* ------------------------------------------------------------------ */
/*  invertMatrix3x3                                                   */
/* ------------------------------------------------------------------ */

describe('invertMatrix3x3', () => {
  it('обратная к единичной матрице — единичная матрица', () => {
    const identity: Matrix3x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const inv = invertMatrix3x3(identity);
    expect(inv).toEqual(identity);
  });

  it('обратная матрица при умножении на прямую даёт единицу', () => {
    const m: Matrix3x3 = [2, 0, 10, 0, 3, 20, 0, 0, 1];
    const inv = invertMatrix3x3(m);

    // m * inv должна быть единичной.
    const product: Matrix3x3 = [
      m[0] * inv[0] + m[1] * inv[3] + m[2] * inv[6],
      m[0] * inv[1] + m[1] * inv[4] + m[2] * inv[7],
      m[0] * inv[2] + m[1] * inv[5] + m[2] * inv[8],
      m[3] * inv[0] + m[4] * inv[3] + m[5] * inv[6],
      m[3] * inv[1] + m[4] * inv[4] + m[5] * inv[7],
      m[3] * inv[2] + m[4] * inv[5] + m[5] * inv[8],
      m[6] * inv[0] + m[7] * inv[3] + m[8] * inv[6],
      m[6] * inv[1] + m[7] * inv[4] + m[8] * inv[7],
      m[6] * inv[2] + m[7] * inv[5] + m[8] * inv[8],
    ];
    expect(product[0]).toBeCloseTo(1, 5);
    expect(product[4]).toBeCloseTo(1, 5);
    expect(product[8]).toBeCloseTo(1, 5);
    // Недиагональные элементы ≈ 0.
    expect(product[1]).toBeCloseTo(0, 5);
    expect(product[2]).toBeCloseTo(0, 5);
  });

  it('выбрасывает ошибку на вырожденной матрице', () => {
    const singular: Matrix3x3 = [1, 2, 3, 2, 4, 6, 3, 6, 9]; // строки пропорциональны
    expect(() => invertMatrix3x3(singular)).toThrow();
  });
});

/* ------------------------------------------------------------------ */
/*  renderRugInRoom — учёт маски                                      */
/* ------------------------------------------------------------------ */

if (typeof globalThis.ImageData === 'undefined') {
  (globalThis as unknown as Record<string, unknown>).ImageData = class {
    data: Uint8ClampedArray; width: number; height: number;
    constructor(d: Uint8ClampedArray | number, w: number, h?: number) {
      if (typeof d === 'number') { this.width = d; this.height = w; this.data = new Uint8ClampedArray(d * w * 4); }
      else { this.data = d; this.width = w; this.height = h ?? d.length / (4 * w); }
    }
  };
}

describe('renderRugInRoom', () => {
  const W = 200;
  const H = 200;

  function makeSolidRugImageData(color: [number, number, number]): ImageData {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      const idx = i * 4;
      data[idx] = color[0];
      data[idx + 1] = color[1];
      data[idx + 2] = color[2];
      data[idx + 3] = 255;
    }
    return new ImageData(data, W, H);
  }

  function makeOffscreenCanvas(w: number, h: number): OffscreenCanvas {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const buf = new Uint8ClampedArray(w * h * 4);
    const ctx = {
      fillStyle: '#000000',
      fillRect(rx: number, ry: number, rw: number, rh: number) {
        const hex = String(this.fillStyle).replace('#', '');
        const r = parseInt(hex.slice(0, 2) || '00', 16);
        const g = parseInt(hex.slice(2, 4) || '00', 16);
        const b = parseInt(hex.slice(4, 6) || '00', 16);
        for (let y = Math.max(0, ry); y < Math.min(h, ry + rh); y++)
          for (let x = Math.max(0, rx); x < Math.min(w, rx + rw); x++) {
            const i = (y * w + x) * 4; buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = 255;
          }
      },
      getImageData(sx: number, sy: number, sw: number, sh: number) {
        const out = new Uint8ClampedArray(sw * sh * 4);
        for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
          const si = ((sy + y) * w + (sx + x)) * 4; const di = (y * sw + x) * 4;
          out[di] = buf[si]; out[di + 1] = buf[si + 1]; out[di + 2] = buf[si + 2]; out[di + 3] = buf[si + 3];
        }
        return new ImageData(out, sw, sh);
      },
      putImageData(img: ImageData, dx: number, dy: number) {
        for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
          const tx = dx + x; const ty = dy + y; if (tx < 0 || ty < 0 || tx >= w || ty >= h) continue;
          const si = (y * img.width + x) * 4; const di = (ty * w + tx) * 4;
          buf[di] = img.data[si]; buf[di + 1] = img.data[si + 1]; buf[di + 2] = img.data[si + 2]; buf[di + 3] = img.data[si + 3];
        }
      },
    };
    return { width: w, height: h, getContext: () => ctx } as unknown as OffscreenCanvas;
  }

  const corners: Point2D[] = [
    { x: 0.2, y: 0.2 },
    { x: 0.8, y: 0.2 },
    { x: 0.8, y: 0.8 },
    { x: 0.2, y: 0.8 },
  ];

  it('пиксели где rugMask === 0 не рисуются (остаётся фон комнаты)', () => {
    const canvas = makeOffscreenCanvas(W, H);
    const ctx = canvas.getContext('2d')!;
    // Заливаем фон комнаты красным.
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, W, H);

    const rug = makeSolidRugImageData([0, 255, 0]); // зелёный ковёр
    // Маска: только левая половина ковра.
    const mask = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        mask[y * W + x] = x < W / 2 ? 1 : 0;
      }
    }

    renderRugInRoom(canvas, {
      width: W,
      height: H,
      rugImageData: rug,
      rugMask: mask,
      corners: corners.map((c) => ({ x: c.x * W, y: c.y * H })),
      scale: 1,
      rotationDeg: 0,
      pileTexture: 0,
      shadowIntensity: 0,
      brightness: 100,
      mode: 'floor',
    });

    const imgData = ctx.getImageData(0, 0, W, H);
    const data = imgData.data;

    // Пиксель внутри ковра и маски (левая половина quad) — должен быть зелёным.
    const midX = Math.floor(W * 0.3);
    const midY = Math.floor(H * 0.5);
    const insideIdx = (midY * W + midX) * 4;
    expect(data[insideIdx + 1]).toBeGreaterThan(100); // зелёный канал преобладает
    expect(data[insideIdx + 1]).toBeGreaterThan(data[insideIdx]); // G > R

    // Пиксель где маска === 0 (правая половина quad) — должен остаться красным фоном.
    const outsideX = Math.floor(W * 0.7);
    const outsideIdx = (midY * W + outsideX) * 4;
    expect(data[outsideIdx]).toBeGreaterThan(100); // красный канал преобладает (фон)
    expect(data[outsideIdx + 1]).toBeLessThan(50); // почти нет зелёного
  });

  it('без маски весь ковер рисуется', () => {
    const canvas = makeOffscreenCanvas(W, H);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, W, H);

    const rug = makeSolidRugImageData([0, 0, 255]); // синий ковёр

    renderRugInRoom(canvas, {
      width: W,
      height: H,
      rugImageData: rug,
      rugMask: null,
      corners: corners.map((c) => ({ x: c.x * W, y: c.y * H })),
      scale: 1,
      rotationDeg: 0,
      pileTexture: 0,
      shadowIntensity: 0,
      brightness: 100,
      mode: 'floor',
    });

    const imgData = ctx.getImageData(0, 0, W, H);
    const data = imgData.data;

    // Пиксель внутри quad должен быть синим.
    const midX = Math.floor(W * 0.5);
    const midY = Math.floor(H * 0.5);
    const idx = (midY * W + midX) * 4;
    expect(data[idx + 2]).toBeGreaterThan(100); // синий канал
  });

  it('яркость изменяет цвета ковра', () => {
    const canvas = makeOffscreenCanvas(W, H);
    const ctx = canvas.getContext('2d')!;
    const rug = makeSolidRugImageData([100, 100, 100]); // серый ковёр

    const cornersBright: Point2D[] = [
      { x: 0.2 * W, y: 0.2 * H },
      { x: 0.8 * W, y: 0.2 * H },
      { x: 0.8 * W, y: 0.8 * H },
      { x: 0.2 * W, y: 0.8 * H },
    ];

    renderRugInRoom(canvas, {
      width: W,
      height: H,
      rugImageData: rug,
      rugMask: null,
      corners: cornersBright,
      scale: 1,
      rotationDeg: 0,
      pileTexture: 0,
      shadowIntensity: 0,
      brightness: 200, // 2x яркость (clamped to 140 actually)
      mode: 'floor',
    });

    // brightness clamped to 140% = 1.4, so 100 * 1.4 = 140.
    const imgData = ctx.getImageData(0, 0, W, H);
    const data = imgData.data;
    const midIdx = (Math.floor(H * 0.5) * W + Math.floor(W * 0.5)) * 4;
    expect(data[midIdx]).toBeCloseTo(140, 0);
  });

  it('текстура ворса вносит небольшие вариации', () => {
    const canvas = makeOffscreenCanvas(W, H);
    const ctx = canvas.getContext('2d')!;
    const rug = makeSolidRugImageData([128, 128, 128]);

    const cornersTex: Point2D[] = [
      { x: 0.2 * W, y: 0.2 * H },
      { x: 0.8 * W, y: 0.2 * H },
      { x: 0.8 * W, y: 0.8 * H },
      { x: 0.2 * W, y: 0.8 * H },
    ];

    renderRugInRoom(canvas, {
      width: W,
      height: H,
      rugImageData: rug,
      rugMask: null,
      corners: cornersTex,
      scale: 1,
      rotationDeg: 0,
      pileTexture: 100, // максимальная текстура
      shadowIntensity: 0,
      brightness: 100,
      mode: 'floor',
    });

    const imgData = ctx.getImageData(0, 0, W, H);
    const data = imgData.data;

    // С текстурой соседние пиксели должны немного отличаться.
    let varied = false;
    for (let y = Math.floor(H * 0.3); y < Math.floor(H * 0.7) && !varied; y++) {
      for (let x = Math.floor(W * 0.3); x < Math.floor(W * 0.7) && !varied; x++) {
        const i1 = (y * W + x) * 4;
        const i2 = ((y + 1) * W + (x + 1)) * 4;
        if (data[i1] !== data[i2] || data[i1 + 1] !== data[i2 + 1]) {
          varied = true;
        }
      }
    }
    expect(varied).toBe(true);
  });

  it('поворот ковра не ломает рендер', () => {
    const canvas = makeOffscreenCanvas(W, H);
    const rug = makeSolidRugImageData([255, 255, 0]); // жёлтый

    const cornersRot: Point2D[] = [
      { x: 0.2 * W, y: 0.2 * H },
      { x: 0.8 * W, y: 0.2 * H },
      { x: 0.8 * W, y: 0.8 * H },
      { x: 0.2 * W, y: 0.8 * H },
    ];

    expect(() =>
      renderRugInRoom(canvas, {
        width: W,
        height: H,
        rugImageData: rug,
        rugMask: null,
        corners: cornersRot,
        scale: 1,
        rotationDeg: 15,
        pileTexture: 0,
        shadowIntensity: 0,
        brightness: 100,
        mode: 'floor',
      }),
    ).not.toThrow();
  });

  it('режим wall не ломает рендер', () => {
    const canvas = makeOffscreenCanvas(W, H);
    const rug = makeSolidRugImageData([255, 0, 255]);

    const cornersWall: Point2D[] = [
      { x: 0.2 * W, y: 0.2 * H },
      { x: 0.8 * W, y: 0.2 * H },
      { x: 0.8 * W, y: 0.8 * H },
      { x: 0.2 * W, y: 0.8 * H },
    ];

    expect(() =>
      renderRugInRoom(canvas, {
        width: W,
        height: H,
        rugImageData: rug,
        rugMask: null,
        corners: cornersWall,
        scale: 1,
        rotationDeg: 0,
        pileTexture: 0,
        shadowIntensity: 50,
        brightness: 100,
        mode: 'wall',
      }),
    ).not.toThrow();
  });
});

/* ------------------------------------------------------------------ */
/*  homographyToMatrix3d / computeRugMatrix3d — CSS GPU-предпросмотр   */
/* ------------------------------------------------------------------ */

/** Разбирает строку CSS matrix3d(...) обратно в матрицу 3×3 гомографии. */
function parseMatrix3d(css: string): Matrix3x3 {
  const match = css.match(/^matrix3d\((.+)\)$/);
  if (!match) throw new Error(`Не matrix3d: ${css}`);
  const v = match[1].split(',').map((s) => Number(s.trim()));
  if (v.length !== 16) throw new Error(`Ожидалось 16 чисел, получено ${v.length}`);
  // Порядок колонками: [h0,h3,0,h6, h1,h4,0,h7, 0,0,1,0, h2,h5,0,h8].
  return [v[0], v[4], v[12], v[1], v[5], v[13], v[3], v[7], v[15]];
}

describe('homographyToMatrix3d', () => {
  it('единичная гомография → валидный matrix3d с единичными углами', () => {
    const css = homographyToMatrix3d([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const h = parseMatrix3d(css);
    expect(h).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  });

  it('round-trip: точки, отображённые через разобранные коэффициенты, совпадают', () => {
    const src: Point2D[] = [
      { x: 0, y: 0 },
      { x: 400, y: 0 },
      { x: 400, y: 300 },
      { x: 0, y: 300 },
    ];
    const dst: Point2D[] = [
      { x: 40, y: 60 },
      { x: 360, y: 45 },
      { x: 380, y: 280 },
      { x: 25, y: 295 },
    ];
    const h = parseMatrix3d(homographyToMatrix3d(computeHomography(src, dst)));
    for (let i = 0; i < 4; i++) {
      const mapped = applyMatrix3x3(h, src[i].x, src[i].y);
      expect(mapped.x).toBeCloseTo(dst[i].x, 1);
      expect(mapped.y).toBeCloseTo(dst[i].y, 1);
    }
  });

  it('строка содержит ровно 16 чисел и скобки', () => {
    const css = homographyToMatrix3d([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(css.startsWith('matrix3d(')).toBe(true);
    expect(css.endsWith(')')).toBe(true);
    const nums = css.slice('matrix3d('.length, -1).split(',').map(Number);
    expect(nums).toHaveLength(16);
    expect(nums.every((n) => Number.isFinite(n))).toBe(true);
  });
});

describe('computeRugMatrix3d', () => {
  const rugW = 200;
  const rugH = 100;

  it('без поворота и масштаба углы ковра ложатся точно на целевые точки', () => {
    const corners: Point2D[] = [
      { x: 50, y: 40 },
      { x: 350, y: 30 },
      { x: 370, y: 260 },
      { x: 30, y: 270 },
    ];
    const h = parseMatrix3d(
      computeRugMatrix3d({ rugWidth: rugW, rugHeight: rugH, corners, scale: 1, rotationDeg: 0 }),
    );
    const src: Point2D[] = [
      { x: 0, y: 0 },
      { x: rugW, y: 0 },
      { x: rugW, y: rugH },
      { x: 0, y: rugH },
    ];
    for (let i = 0; i < 4; i++) {
      const mapped = applyMatrix3x3(h, src[i].x, src[i].y);
      expect(mapped.x).toBeCloseTo(corners[i].x, 1);
      expect(mapped.y).toBeCloseTo(corners[i].y, 1);
    }
  });

  it('геометрия совпадает с renderRugInRoom при повороте и масштабе', () => {
    const corners: Point2D[] = [
      { x: 10, y: 20 },
      { x: 300, y: 15 },
      { x: 310, y: 220 },
      { x: 5, y: 230 },
    ];
    const scale = 1.4;
    const rotationDeg = 25;
    const h = parseMatrix3d(
      computeRugMatrix3d({ rugWidth: rugW, rugHeight: rugH, corners, scale, rotationDeg }),
    );

    // Ожидаемая геометрия — та же цепочка rotate → scale → homography.
    const center = { x: rugW / 2, y: rugH / 2 };
    const src: Point2D[] = [
      { x: 0, y: 0 },
      { x: rugW, y: 0 },
      { x: rugW, y: rugH },
      { x: 0, y: rugH },
    ];
    const rad = (rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const expected = src.map((p) => {
      const rx = center.x + (p.x - center.x) * cos - (p.y - center.y) * sin;
      const ry = center.y + (p.x - center.x) * sin + (p.y - center.y) * cos;
      return {
        x: center.x + (rx - center.x) * scale,
        y: center.y + (ry - center.y) * scale,
      };
    });
    const H = computeHomography(expected, corners);
    for (let i = 0; i < 4; i++) {
      const viaCss = applyMatrix3x3(h, src[i].x, src[i].y);
      const viaEngine = applyMatrix3x3(H, src[i].x, src[i].y);
      expect(viaCss.x).toBeCloseTo(viaEngine.x, 1);
      expect(viaCss.y).toBeCloseTo(viaEngine.y, 1);
    }
  });
});

/* ------------------------------------------------------------------ */
/*  applyPileTexture — текстура ворса для CSS-предпросмотра            */
/* ------------------------------------------------------------------ */

describe('applyPileTexture', () => {
  it('полностью прозрачные пиксели не изменяются', () => {
    const w = 4;
    const h = 4;
    const pixels = new Uint8ClampedArray(w * h * 4); // все alpha = 0
    applyPileTexture(pixels, w, h, 100);
    expect(Array.from(pixels).every((v) => v === 0)).toBe(true);
  });

  it('непрозрачные пиксели получают текстурный шум', () => {
    const w = 16;
    const h = 16;
    const pixels = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      pixels[i * 4] = 120;
      pixels[i * 4 + 1] = 130;
      pixels[i * 4 + 2] = 140;
      pixels[i * 4 + 3] = 255;
    }
    applyPileTexture(pixels, w, h, 100);
    let changed = 0;
    for (let i = 0; i < w * h; i++) {
      if (pixels[i * 4] !== 120 || pixels[i * 4 + 1] !== 130 || pixels[i * 4 + 2] !== 140) {
        changed++;
      }
    }
    expect(changed).toBeGreaterThan(0);
    // Альфа не затрагивается.
    for (let i = 0; i < w * h; i++) {
      expect(pixels[i * 4 + 3]).toBe(255);
    }
  });

  it('при 0 % текстура не меняет пиксели', () => {
    const w = 8;
    const h = 8;
    const pixels = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      pixels[i * 4] = 90;
      pixels[i * 4 + 3] = 255;
    }
    const before = Array.from(pixels);
    applyPileTexture(pixels, w, h, 0);
    expect(Array.from(pixels)).toEqual(before);
  });
});
