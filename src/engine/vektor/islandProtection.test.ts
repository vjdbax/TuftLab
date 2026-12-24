/**
 * TASK 013 (D-2): сужение защиты мелких островков от растворения.
 *
 * Фикстуры §5 задания: буквы 4–10 px, эмблема ~6 px, зрачок 2×3 px,
 * веснушки 2–4 px (рабочего растра → 4–8 px prep при ss=2), шумовой крап
 * 1–3 px на заливке, вытянутая антиалиасинговая кайма, контрастный
 * компактный островок, контрастный шумовой компонент.
 *
 * Метки — prep-растр (как в пайплайне: dissolve работает с prep-ярлыками).
 */
import { describe, expect, it } from 'vitest';
import {
  dissolveSmallLabelComponents,
  collectProtectedIslandPoints,
  PROTECTED_ISLAND_MIN_PIXELS,
  ISLAND_CONTRAST_DELTA_E,
  type SmallIslandGuard,
} from './trace';
import type { RgbColor } from './quantize';

const WHITE: RgbColor = { r: 255, g: 255, b: 255 };
const DARK: RgbColor = { r: 16, g: 16, b: 16 };
const NAVY: RgbColor = { r: 11, g: 30, b: 91 };
/** Точная середина отрезка WHITE↔NAVY — типичная AA-смесь. */
const BLEND_WN: RgbColor = { r: 133, g: 142, b: 173 };
const SKIN: RgbColor = { r: 244, g: 191, b: 161 };
const FRECKLE: RgbColor = { r: 150, g: 84, b: 48 };
const BROWN: RgbColor = { r: 139, g: 90, b: 43 };
const RED: RgbColor = { r: 220, g: 40, b: 40 };
const BLUE: RgbColor = { r: 40, g: 80, b: 200 };
const SUBTLE: RgbColor = { r: 235, g: 235, b: 235 };

/** Порог растворения по умолчанию (detailThreshold 12, ss=2 → 48 prep px). */
const MIN_PIXELS = 48;

function makeLabels(width: number, height: number, fill = 0): Int16Array {
  return new Int16Array(width * height).fill(fill);
}

function setRect(
  labels: Int16Array,
  width: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  label: number
): void {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) labels[y * width + x] = label;
  }
}

function setMaskRect(
  mask: Uint8Array,
  width: number,
  x0: number,
  y0: number,
  w: number,
  h: number
): void {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) mask[y * width + x] = 1;
  }
}

function makeGuard(palette: RgbColor[], mask: Uint8Array | null = null): SmallIslandGuard {
  return { palette, highDetailMask: mask };
}

function countLabel(labels: Int16Array, label: number): number {
  let n = 0;
  for (let i = 0; i < labels.length; i++) if (labels[i] === label) n++;
  return n;
}

describe('TASK 013: защита мелких островков — критерии и фикстуры', () => {
  it('константы: минимум 6 px (диапазон 6–8), контраст ΔE 24', () => {
    expect(PROTECTED_ISLAND_MIN_PIXELS).toBe(6);
    expect(ISLAND_CONTRAST_DELTA_E).toBe(24);
  });

  it('буквы 4–10 px (4×6, 5×7, 6×6, 4×10) сохраняются при preserveSmallDetails=true и растворяются при false', () => {
    const w = 120;
    const h = 40;
    const labels = makeLabels(w, h, 0);
    const letters: [number, number, number, number][] = [
      [10, 10, 4, 6],
      [25, 10, 5, 7],
      [40, 10, 6, 6],
      [60, 10, 4, 10],
    ];
    for (const [x, y, lw, lh] of letters) setRect(labels, w, x, y, lw, lh, 1);

    const guarded = dissolveSmallLabelComponents(
      labels,
      w,
      h,
      MIN_PIXELS,
      makeGuard([WHITE, DARK])
    );
    for (const [x, y, lw, lh] of letters) {
      expect(guarded[y * w + x]).toBe(1);
      expect(guarded[(y + lh - 1) * w + x + lw - 1]).toBe(1);
    }

    const unguarded = dissolveSmallLabelComponents(labels, w, h, MIN_PIXELS, null);
    expect(countLabel(unguarded, 1)).toBe(0);
  });

  it('эмблема ~6 px (6×6) сохраняется при true и растворяется при false', () => {
    const w = 80;
    const h = 60;
    const labels = makeLabels(w, h, 0);
    setRect(labels, w, 30, 20, 6, 6, 1);

    const guarded = dissolveSmallLabelComponents(
      labels,
      w,
      h,
      MIN_PIXELS,
      makeGuard([WHITE, BLUE])
    );
    expect(countLabel(guarded, 1)).toBe(36);

    const unguarded = dissolveSmallLabelComponents(labels, w, h, MIN_PIXELS, null);
    expect(countLabel(unguarded, 1)).toBe(0);
  });

  it('зрачок 2×3 px внутри радужки не теряется при включённой защите', () => {
    const w = 80;
    const h = 80;
    const labels = makeLabels(w, h, 0); // белок/фон
    setRect(labels, w, 20, 20, 20, 20, 1); // радужка (коричневая)
    setRect(labels, w, 28, 28, 2, 3, 2); // зрачок 2×3 = 6 px (ровно минимум)

    const guarded = dissolveSmallLabelComponents(
      labels,
      w,
      h,
      MIN_PIXELS,
      makeGuard([WHITE, BROWN, DARK])
    );
    // Все 6 пикселей зрачка (x=28..29, y=28..30) сохранили метку 2.
    for (let y = 28; y <= 30; y++) {
      for (let x = 28; x <= 29; x++) expect(guarded[y * w + x]).toBe(2);
    }

    // Без защиты (preserveSmallDetails=false) зрачок растворяется в радужку.
    const unguarded = dissolveSmallLabelComponents(labels, w, h, MIN_PIXELS, null);
    expect(countLabel(unguarded, 2)).toBe(0);
    expect(unguarded[28 * w + 28]).toBe(1);
  });

  it('веснушки 2–4 px рабочего растра (4×4..8×8 prep) сохраняются при true и растворяются при false', () => {
    const w = 120;
    const h = 80;
    const labels = makeLabels(w, h, 0); // кожа
    const freckles: [number, number, number, number][] = [
      [10, 10, 4, 4], // 2×2 рабочего
      [25, 10, 4, 6], // 2×3
      [40, 10, 5, 6],
      [55, 10, 6, 6], // 3×3
      [75, 10, 4, 8], // 2×4
    ];
    for (const [x, y, lw, lh] of freckles) setRect(labels, w, x, y, lw, lh, 1);

    const guarded = dissolveSmallLabelComponents(
      labels,
      w,
      h,
      MIN_PIXELS,
      makeGuard([SKIN, FRECKLE])
    );
    for (const [x, y, lw, lh] of freckles) {
      expect(guarded[y * w + x]).toBe(1);
      expect(guarded[(y + lh - 1) * w + x + lw - 1]).toBe(1);
    }

    const unguarded = dissolveSmallLabelComponents(labels, w, h, MIN_PIXELS, null);
    expect(countLabel(unguarded, 1)).toBe(0);
  });

  it('шумовой крап 1–3 px на заливке (включая маску) растворяется', () => {
    const w = 120;
    const h = 60;
    const labels = makeLabels(w, h, 0);
    // Крап площадью < 6 px (1×1, 2×1, 2×2, 3×1, 1×2, 1×3, 3×1).
    const specks: [number, number, number, number][] = [
      [10, 10, 1, 1],
      [20, 10, 2, 1],
      [30, 10, 2, 2],
      [40, 10, 3, 1],
      [50, 10, 1, 2],
      [60, 10, 2, 2],
      [70, 10, 3, 1],
      [80, 10, 1, 3],
    ];
    const mask = new Uint8Array(w * h);
    for (const [x, y, sw, sh] of specks) {
      setRect(labels, w, x, y, sw, sh, 1);
      setMaskRect(mask, w, x, y, sw, sh);
    }
    // Граница минимума: 3×2 = 6 px — компактный контрастный островок, защищён.
    setRect(labels, w, 90, 10, 3, 2, 1);
    setMaskRect(mask, w, 90, 10, 3, 2);

    const guarded = dissolveSmallLabelComponents(
      labels,
      w,
      h,
      MIN_PIXELS,
      makeGuard([WHITE, DARK], mask)
    );
    for (const [x, y] of specks) {
      expect(guarded[y * w + x]).toBe(0);
    }
    expect(guarded[10 * w + 90]).toBe(1);
    expect(countLabel(guarded, 1)).toBe(6);
  });

  it('вытянутая антиалиасинговая кайма не защищается только из-за highDetailMask', () => {
    const w = 60;
    const h = 40;
    const labels = makeLabels(w, h, 0);
    // Область A (0) слева от x=20, область B (1) справа от x=22.
    for (let y = 0; y < h; y++) {
      for (let x = 22; x < w; x++) labels[y * w + x] = 1;
    }
    // Короткая AA-кайма 2×20 = 40 px (< 48 — попадает в dissolve) на границе A|B.
    for (let y = 0; y < 20; y++) {
      labels[y * w + 20] = 2;
      labels[y * w + 21] = 2;
    }
    const mask = new Uint8Array(w * h);
    for (let y = 0; y < 20; y++) {
      mask[y * w + 20] = 1;
      mask[y * w + 21] = 1;
    }

    // Даже при маске, контрасте к соседям и площади 40 px: aspect = 10 > 4 → не защищается.
    const out = dissolveSmallLabelComponents(
      labels,
      w,
      h,
      MIN_PIXELS,
      makeGuard([WHITE, NAVY, BLEND_WN], mask)
    );
    expect(countLabel(out, 2)).toBe(0);
  });

  it('компактная blend-прослойка между двумя крупными областями не защищается, а реальный цветной элемент — защищается', () => {
    const w = 60;
    const h = 40;
    const labels = makeLabels(w, h, 0);
    for (let y = 0; y < h; y++) {
      for (let x = 30; x < w; x++) labels[y * w + x] = 1;
    }
    // 3×3 blend-блок (середина отрезка WHITE↔NAVY) на границе A|B.
    setRect(labels, w, 29, 19, 3, 3, 2);
    const mask = new Uint8Array(w * h);
    setMaskRect(mask, w, 29, 19, 3, 3);

    const out = dissolveSmallLabelComponents(
      labels,
      w,
      h,
      MIN_PIXELS,
      makeGuard([WHITE, NAVY, BLEND_WN], mask)
    );
    expect(countLabel(out, 2)).toBe(0);

    // Контроль: компактный 3×3 элемент настоящего цвета (не смесь) на границе
    // A|B в маске — защищается (не удаляется из-за того, что касается двух цветов).
    const labels2 = makeLabels(w, h, 0);
    for (let y = 0; y < h; y++) {
      for (let x = 30; x < w; x++) labels2[y * w + x] = 1;
    }
    setRect(labels2, w, 29, 19, 3, 3, 3);
    const mask2 = new Uint8Array(w * h);
    setMaskRect(mask2, w, 29, 19, 3, 3);
    const out2 = dissolveSmallLabelComponents(
      labels2,
      w,
      h,
      MIN_PIXELS,
      makeGuard([WHITE, NAVY, BLEND_WN, RED], mask2)
    );
    expect(countLabel(out2, 3)).toBe(9);
  });

  it('контрастный компактный островок 4×4 сохраняется по ΔE, а контрастный шум — нет', () => {
    const w = 100;
    const h = 60;
    // 4×4 контрастный островок (mask=null — только ΔE-путь).
    const labels = makeLabels(w, h, 0);
    setRect(labels, w, 10, 10, 4, 4, 1);
    const ok = dissolveSmallLabelComponents(
      labels,
      w,
      h,
      MIN_PIXELS,
      makeGuard([WHITE, DARK])
    );
    expect(countLabel(ok, 1)).toBe(16);

    // Контрастный шум: размер < 6, вытянутость > 4, низкий fill — всё растворяется
    // даже при маске и высоком ΔE.
    const noisy = makeLabels(w, h, 0);
    setRect(noisy, w, 10, 10, 2, 2, 1); // 4 px < 6
    setRect(noisy, w, 20, 10, 2, 10, 1); // aspect 5 > 4
    for (let i = 0; i < 8; i++) noisy[(30 + i) * w + 10 + i] = 1; // диагональ: fill 8/64 < 0.25
    const mask = new Uint8Array(w * h);
    setMaskRect(mask, w, 10, 10, 2, 2);
    setMaskRect(mask, w, 20, 10, 2, 10);
    for (let i = 0; i < 8; i++) mask[(30 + i) * w + 10 + i] = 1;

    const dissolved = dissolveSmallLabelComponents(
      noisy,
      w,
      h,
      MIN_PIXELS,
      makeGuard([WHITE, DARK], mask)
    );
    expect(countLabel(dissolved, 1)).toBe(0);
  });

  it('маска по-прежнему защищает компактные малоконтрастные детали (ΔE ≤ 24)', () => {
    const w = 60;
    const h = 60;
    const labels = makeLabels(w, h, 0);
    setRect(labels, w, 20, 20, 5, 5, 1); // 25 px, слабый контраст
    const mask = new Uint8Array(w * h);
    setMaskRect(mask, w, 20, 20, 5, 5);

    const guarded = dissolveSmallLabelComponents(
      labels,
      w,
      h,
      MIN_PIXELS,
      makeGuard([WHITE, SUBTLE], mask)
    );
    expect(countLabel(guarded, 1)).toBe(25);

    // Без маски тот же слабоконтрастный островок растворяется (ΔE ≤ 24).
    const noMask = dissolveSmallLabelComponents(
      labels,
      w,
      h,
      MIN_PIXELS,
      makeGuard([WHITE, SUBTLE], null)
    );
    expect(countLabel(noMask, 1)).toBe(0);
  });

  it('collectProtectedIslandPoints использует те же правила: защищённые островки есть, кайма и крап — нет', () => {
    const w = 60;
    const h = 60;
    const labels = makeLabels(w, h, 0);
    setRect(labels, w, 10, 10, 4, 4, 1); // контрастный островок 16 px
    setRect(labels, w, 30, 10, 2, 10, 1); // вытянутый 2×10 (aspect 5) — не защищён
    const guard = makeGuard([WHITE, DARK]);
    const points = collectProtectedIslandPoints(labels, w, h, MIN_PIXELS, guard);
    // Точки-представители есть только у компактного островка (несколько
    // точек на островок — на случай скругления упрощённого контура).
    expect(points.length).toBeGreaterThanOrEqual(1);
    for (const p of points) {
      expect(p.x).toBeGreaterThanOrEqual(10);
      expect(p.x).toBeLessThan(14);
      expect(p.y).toBeGreaterThanOrEqual(10);
      expect(p.y).toBeLessThan(14);
    }
  });
});
