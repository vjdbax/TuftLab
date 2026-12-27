/**
 * Тесты оптимизации polyline bridging (TASK 010).
 *
 * Помимо 10 обязательных сценариев, здесь лежит эталонная копия старого
 * greedy-алгоритма (referenceBridgeNearbyPolylines) для побайтового сравнения
 * результатов на случайных и стрессовых входах.
 */
import { describe, expect, it } from 'vitest';
import {
  bridgeNearbyPolylines,
  extractThinDetailStrokes,
  type ThinDetailDiagnostics,
} from './thinDetails';
import type { CurveFitOptions } from './geometry';
import type { Point2D } from './types';

/* ------------------------------------------------------------------ */
/*  Эталонная (старая) реализация — копия до оптимизации TASK 010       */
/* ------------------------------------------------------------------ */

function referenceBridgeNearbyPolylines(chains: Point2D[][], maxGap: number): Point2D[][] {
  if (chains.length <= 1) return chains;
  const working = chains.map((c) => [...c]);

  const endTangent = (pts: Point2D[], atEnd: boolean): Point2D => {
    const n = pts.length;
    if (n < 2) return { x: 1, y: 0 };
    const i0 = atEnd ? Math.max(0, n - 4) : 0;
    const i1 = atEnd ? n - 1 : Math.min(n - 1, 3);
    const dx = pts[i1].x - pts[i0].x;
    const dy = pts[i1].y - pts[i0].y;
    const len = Math.hypot(dx, dy) || 1;
    return atEnd ? { x: dx / len, y: dy / len } : { x: -dx / len, y: -dy / len };
  };

  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    for (let i = 0; i < working.length && !mergedAny; i++) {
      for (let j = i + 1; j < working.length && !mergedAny; j++) {
        const a = working[i];
        const b = working[j];
        const endsA = [
          { pt: a[0], atEnd: false },
          { pt: a[a.length - 1], atEnd: true },
        ];
        const endsB = [
          { pt: b[0], atEnd: false },
          { pt: b[b.length - 1], atEnd: true },
        ];

        for (const ea of endsA) {
          for (const eb of endsB) {
            const dx = eb.pt.x - ea.pt.x;
            const dy = eb.pt.y - ea.pt.y;
            const dist = Math.hypot(dx, dy);
            if (dist > maxGap || dist < 1e-4) continue;

            const dirX = dx / dist;
            const dirY = dy / dist;
            const ta = endTangent(a, ea.atEnd);
            const tb = endTangent(b, eb.atEnd);
            const alignA = ta.x * dirX + ta.y * dirY;
            const alignB = -(tb.x * dirX + tb.y * dirY);

            if (alignA >= 0.65 && alignB >= 0.65) {
              const first = ea.atEnd ? a : [...a].reverse();
              const second = eb.atEnd ? [...b].reverse() : b;
              working[i] = first.concat(second);
              working.splice(j, 1);
              mergedAny = true;
              break;
            }
          }
          if (mergedAny) break;
        }
      }
    }
  }

  return working;
}

/* ------------------------------------------------------------------ */
/*  Вспомогательные построители                                        */
/* ------------------------------------------------------------------ */

/** Прямая цепочка из count равномерных точек от (x0,y0) к (x1,y1). */
function straight(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  count = 5
): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    pts.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t });
  }
  return pts;
}

function cloneChains(chains: Point2D[][]): Point2D[][] {
  return chains.map((c) => c.map((p) => ({ x: p.x, y: p.y })));
}

function totalPoints(chains: Point2D[][]): number {
  return chains.reduce((sum, c) => sum + c.length, 0);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ */
/*  1–10: обязательные сценарии                                        */
/* ------------------------------------------------------------------ */

describe('bridgeNearbyPolylines (TASK 010)', () => {
  it('1. Две коллинеарные цепочки с допустимым gap объединяются', () => {
    const a = straight(0, 0, 10, 0);
    const b = straight(12, 0, 22, 0);
    const result = bridgeNearbyPolylines([a, b], 2.5);
    expect(result).toHaveLength(1);
    expect(result[0]).toHaveLength(10);
    expect(result[0].slice(0, 5)).toEqual(a);
    expect(result[0].slice(5)).toEqual(b);
    expect(result).toEqual(referenceBridgeNearbyPolylines([a, b], 2.5));
  });

  it('2. Цепочки за пределами maxGap не объединяются', () => {
    const a = straight(0, 0, 10, 0);
    const b = straight(12.6, 0, 22.6, 0);
    const result = bridgeNearbyPolylines([a, b], 2.5);
    expect(result).toHaveLength(2);
    expect(result).toEqual([a, b]);
    expect(result).toEqual(referenceBridgeNearbyPolylines([a, b], 2.5));
  });

  it('3. Невыровненные цепочки не объединяются', () => {
    const a = straight(0, 0, 10, 0);
    const perpendicular = straight(12, 0, 12, 10);
    expect(bridgeNearbyPolylines([a, perpendicular], 2.5)).toEqual([a, perpendicular]);

    const theta = (50 * Math.PI) / 180;
    const turned = straight(
      12,
      0,
      12 + 10 * Math.cos(theta),
      10 * Math.sin(theta)
    );
    expect(bridgeNearbyPolylines([a, turned], 2.5)).toHaveLength(2);
    expect(bridgeNearbyPolylines([a, turned], 2.5)).toEqual(
      referenceBridgeNearbyPolylines([a, turned], 2.5)
    );
  });

  it('4. Обратная ориентация концов обрабатывается правильно', () => {
    const ascending = straight(0, 0, 10, 0);
    const bReversed = straight(22, 0, 12, 0);
    const endToEnd = bridgeNearbyPolylines([ascending, bReversed], 2.5);
    expect(endToEnd).toHaveLength(1);
    expect(endToEnd[0]).toEqual([
      ...straight(0, 0, 10, 0),
      ...straight(12, 0, 22, 0),
    ]);
    expect(endToEnd).toEqual(referenceBridgeNearbyPolylines([ascending, bReversed], 2.5));

    const aReversed = straight(10, 0, 0, 0);
    const bNormal = straight(12, 0, 22, 0);
    const startToStart = bridgeNearbyPolylines([aReversed, bNormal], 2.5);
    expect(startToStart).toHaveLength(1);
    expect(startToStart[0]).toEqual([
      ...straight(0, 0, 10, 0),
      ...straight(12, 0, 22, 0),
    ]);
    expect(startToStart).toEqual(
      referenceBridgeNearbyPolylines([aReversed, bNormal], 2.5)
    );
  });

  it('5. Несколько возможных кандидатов дают детерминированный результат', () => {
    const a = straight(0, 0, 10, 0);
    const b = straight(12, 0, 22, 0);
    const c = straight(12.2, 0.2, 22.2, 0.2);
    const firstRun = bridgeNearbyPolylines([a, b, c], 3);
    const secondRun = bridgeNearbyPolylines([a, b, c], 3);

    expect(secondRun).toEqual(firstRun);
    expect(firstRun).toHaveLength(2);
    expect(firstRun[0]).toHaveLength(10);
    expect(firstRun[1]).toEqual(c);
    expect(firstRun).toEqual(referenceBridgeNearbyPolylines([a, b, c], 3));

    // Более ранний кандидат выбирается первым (B раньше C).
    const cFirst = bridgeNearbyPolylines([a, c, b], 3);
    expect(cFirst[0]).toEqual([...straight(0, 0, 10, 0), ...c]);
  });

  it('6. Перестановка входных цепочек не вызывает непредусмотренных изменений', () => {
    const a = straight(0, 0, 10, 0);
    const b = straight(12, 0, 22, 0);
    const c = straight(24, 0, 34, 0);
    const baselinePoints = totalPoints([a, b, c]);

    const permutations: Point2D[][][] = [
      [a, b, c],
      [a, c, b],
      [b, a, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
    ];
    for (const input of permutations) {
      const snapshot = cloneChains(input);
      const result = bridgeNearbyPolylines(input, 2.5);
      expect(result).toEqual(referenceBridgeNearbyPolylines(input, 2.5));
      // Ни один входной массив/точка не мутирован.
      expect(input).toEqual(snapshot);
      // Конкатенация сохраняет все исходные точки и их координаты.
      expect(totalPoints(result)).toBe(baselinePoints);
      const flat = result.flat().map((p) => `${p.x},${p.y}`).sort();
      const expected = snapshot.flat().map((p) => `${p.x},${p.y}`).sort();
      expect(flat).toEqual(expected);
    }
  });

  it('7. Пустой массив и одна цепочка', () => {
    expect(bridgeNearbyPolylines([], 5)).toEqual([]);
    const single = [straight(0, 0, 10, 0)];
    const singleResult = bridgeNearbyPolylines(single, 5);
    expect(singleResult).toEqual(single);
    expect(singleResult).toHaveLength(1);
    expect(bridgeNearbyPolylines([single[0]], 0)).toEqual(single);
    expect(referenceBridgeNearbyPolylines([], 5)).toEqual([]);
  });

  it('8. Несколько последовательных слияний', () => {
    const a = straight(0, 0, 10, 0);
    const b = straight(12, 0, 22, 0);
    const c = straight(24, 0, 34, 0);
    const result = bridgeNearbyPolylines([a, b, c], 2.5);
    expect(result).toHaveLength(1);
    expect(result[0]).toHaveLength(15);
    expect(result[0]).toEqual([
      ...straight(0, 0, 10, 0),
      ...straight(12, 0, 22, 0),
      ...straight(24, 0, 34, 0),
    ]);
    expect(result).toEqual(referenceBridgeNearbyPolylines([a, b, c], 2.5));

    // A–B не подходит по gap, B–C сливаются: порядок и состав сохраняются.
    const far = straight(0, 0, 10, 0);
    const mid = straight(13, 0, 23, 0);
    const near = straight(25, 0, 35, 0);
    const partial = bridgeNearbyPolylines([far, mid, near], 2.5);
    expect(partial).toHaveLength(2);
    expect(partial[0]).toEqual(far);
    expect(partial[1]).toEqual([...mid, ...near]);
    expect(partial).toEqual(referenceBridgeNearbyPolylines([far, mid, near], 2.5));
  });

  it('9. Несколько пространственно удалённых кластеров', () => {
    const chains: Point2D[][] = [];
    for (const baseX of [0, 100, 200]) {
      chains.push(straight(baseX, 0, baseX + 10, 0));
      chains.push(straight(baseX + 12, 0, baseX + 22, 0));
      chains.push(straight(baseX + 24, 0, baseX + 34, 0));
    }
    const result = bridgeNearbyPolylines(chains, 2.5);
    expect(result).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      expect(result[i]).toHaveLength(15);
      expect(result[i][0].x).toBe(i * 100);
      expect(result[i][14].x).toBe(i * 100 + 34);
    }
    expect(result).toEqual(referenceBridgeNearbyPolylines(chains, 2.5));
  });

  it('10. Пограничные случаи около maxGap и alignment threshold', () => {
    const a = straight(0, 0, 10, 0);

    // dist === maxGap — допустимо (строгое > отсекает только большие).
    const exact = straight(12.5, 0, 22.5, 0);
    expect(bridgeNearbyPolylines([a, exact], 2.5)).toHaveLength(1);

    // dist чуть больше maxGap — не объединяется.
    const over = straight(12.500001, 0, 22.500001, 0);
    expect(bridgeNearbyPolylines([a, over], 2.5)).toHaveLength(2);

    // dist < 1e-4 (включая совпадающие концы) — не объединяется.
    const tooClose = straight(10 + 5e-5, 0, 20 + 5e-5, 0);
    expect(bridgeNearbyPolylines([a, tooClose], 2.5)).toHaveLength(2);
    const coincident = straight(10, 0, 20, 0);
    expect(bridgeNearbyPolylines([a, coincident], 2.5)).toHaveLength(2);

    // alignment: cos(49°) ≈ 0.656 > 0.65 — объединяется; cos(50°) ≈ 0.643 — нет.
    const makeAngled = (deg: number): Point2D[] => {
      const theta = (deg * Math.PI) / 180;
      const ux = Math.cos(theta);
      const uy = Math.sin(theta);
      const pts: Point2D[] = [];
      for (let i = 0; i < 5; i++) pts.push({ x: 12 + ux * i, y: uy * i });
      return pts;
    };
    expect(bridgeNearbyPolylines([a, makeAngled(49)], 2.5)).toHaveLength(1);
    expect(bridgeNearbyPolylines([a, makeAngled(50)], 2.5)).toHaveLength(2);
  });
});

/* ------------------------------------------------------------------ */
/*  Эквивалентность старой и новой реализаций                         */
/* ------------------------------------------------------------------ */

describe('bridgeNearbyPolylines: эквивалентность старой реализации', () => {
  function makeRandomChains(
    rand: () => number,
    chainCount: number,
    maxGap: number
  ): Point2D[][] {
    const clusters = 2 + Math.floor(rand() * 3);
    const centers: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < clusters; i++) {
      centers.push({ x: rand() * 40, y: rand() * 40 });
    }
    const chains: Point2D[][] = [];
    for (let i = 0; i < chainCount; i++) {
      const center = centers[Math.floor(rand() * centers.length)];
      const angle = rand() * Math.PI * 2;
      const step = 0.5 + rand() * 1.8;
      const pointCount = 2 + Math.floor(rand() * 4);
      const pts: Point2D[] = [];
      let x = center.x + (rand() - 0.5) * maxGap * 2;
      let y = center.y + (rand() - 0.5) * maxGap * 2;
      for (let k = 0; k < pointCount; k++) {
        pts.push({ x, y });
        x += Math.cos(angle) * step;
        y += Math.sin(angle) * step;
      }
      if (rand() < 0.5) pts.reverse();
      chains.push(pts);
    }
    return chains;
  }

  it('Случайные наборы цепочек: новый результат совпадает со старым', () => {
    const rand = mulberry32(0x010010);
    for (let caseIndex = 0; caseIndex < 60; caseIndex++) {
      const maxGap = 1.5 + rand() * 3.5;
      const chainCount = 4 + Math.floor(rand() * 18);
      const chains = makeRandomChains(rand, chainCount, maxGap);
      const expected = referenceBridgeNearbyPolylines(chains, maxGap);
      const actual = bridgeNearbyPolylines(chains, maxGap);
      expect(actual).toEqual(expected);
      expect(totalPoints(actual)).toBe(totalPoints(chains));
    }
  });

  it('Плотные кластеры с большим числом слияний: результат совпадает со старым', () => {
    const rand = mulberry32(0x0b4d6e);
    for (let caseIndex = 0; caseIndex < 6; caseIndex++) {
      const maxGap = 1.5 + rand() * 1.5;
      const chains = makeRandomChains(rand, 45, maxGap);
      const expected = referenceBridgeNearbyPolylines(chains, maxGap);
      const actual = bridgeNearbyPolylines(chains, maxGap);
      expect(actual).toEqual(expected);
      expect(totalPoints(actual)).toBe(totalPoints(chains));
    }
  });

  it('Большой кластер (1200 цепочек) обрабатывается быстро и детерминированно', () => {
    const rand = mulberry32(0x777);
    const chains: Point2D[][] = [];
    const centers = [
      { x: 20, y: 20 },
      { x: 80, y: 20 },
      { x: 50, y: 80 },
    ];
    for (let i = 0; i < 1200; i++) {
      const center = centers[i % centers.length];
      const angle = rand() * Math.PI * 2;
      const x = center.x + (rand() - 0.5) * 18;
      const y = center.y + (rand() - 0.5) * 18;
      const len = 1 + rand() * 2;
      chains.push([
        { x, y },
        { x: x + Math.cos(angle) * len, y: y + Math.sin(angle) * len },
        { x: x + Math.cos(angle) * len * 2, y: y + Math.sin(angle) * len * 2 },
      ]);
    }
    const t0 = performance.now();
    const first = bridgeNearbyPolylines(chains, 3);
    const elapsed = performance.now() - t0;
    const second = bridgeNearbyPolylines(chains, 3);

    expect(second).toEqual(first);
    expect(first.length).toBeLessThan(chains.length);
    expect(totalPoints(first)).toBe(totalPoints(chains));
    expect(elapsed).toBeLessThan(3000);
  });

  it('Пустые входы и нулевой/отрицательный maxGap не ломают поведение', () => {
    const a = straight(0, 0, 10, 0);
    const b = straight(12, 0, 22, 0);
    expect(bridgeNearbyPolylines([a, b], 0)).toEqual([a, b]);
    expect(bridgeNearbyPolylines([a, b], -5)).toEqual([a, b]);
    expect(bridgeNearbyPolylines([a, b], 2.5)).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 016 (D-1): дискриминация тонких деталей                      */
/* ------------------------------------------------------------------ */

const TF_SCALE = 2;
/** 0 — фон, 1 — линия/точка, 2..5 — цвета фона/текстуры. */
const TF_PALETTE = ['#FFFFFF', '#111111', '#D2A679', '#C8A060', '#8A7A60', '#6B4A2E'];
const TF_CURVE_OPTS: CurveFitOptions = {
  curveMode: 'auto',
  smoothing: 60,
  simplifyTolerance: 1,
  cornerAngle: 55,
  scaleFactor: TF_SCALE,
};

function makeLabelCanvas(w: number, h: number, bg = 0): Int16Array {
  return new Int16Array(w * h).fill(bg);
}

function stampSquare(
  labels: Int16Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  thickness: number,
  label: number
): void {
  const x0 = Math.round(cx - (thickness - 1) / 2);
  const y0 = Math.round(cy - (thickness - 1) / 2);
  for (let dy = 0; dy < thickness; dy++) {
    for (let dx = 0; dx < thickness; dx++) {
      const x = x0 + dx;
      const y = y0 + dy;
      if (x >= 0 && x < w && y >= 0 && y < h) labels[y * w + x] = label;
    }
  }
}

function drawLabelLine(
  labels: Int16Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thickness: number,
  label: number
): void {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.ceil(len * 2));
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    stampSquare(labels, w, h, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, thickness, label);
  }
}

function drawLabelArc(
  labels: Int16Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  r: number,
  a0: number,
  a1: number,
  thickness: number,
  label: number
): void {
  const half = thickness / 2;
  const span = a1 - a0;
  const inArc = (a: number): boolean => {
    let v = a - a0;
    while (v < 0) v += Math.PI * 2;
    while (v >= Math.PI * 2) v -= Math.PI * 2;
    return v <= span + 1e-9;
  };
  const x0 = Math.max(0, Math.floor(cx - r - half - 2));
  const x1 = Math.min(w - 1, Math.ceil(cx + r + half + 2));
  const y0 = Math.max(0, Math.floor(cy - r - half - 2));
  const y1 = Math.min(h - 1, Math.ceil(cy + r + half + 2));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.hypot(dx, dy);
      if (Math.abs(d - r) <= half && inArc(Math.atan2(dy, dx))) {
        labels[y * w + x] = label;
      }
    }
  }
}

function drawQuadratic(
  labels: Int16Array,
  w: number,
  h: number,
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  thickness: number,
  label: number
): void {
  for (let k = 0; k <= 120; k++) {
    const t = k / 120;
    const u = 1 - t;
    const x = u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x;
    const y = u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y;
    stampSquare(labels, w, h, x, y, thickness, label);
  }
}

function drawDisc(
  labels: Int16Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  r: number,
  label: number
): void {
  const x0 = Math.max(0, Math.floor(cx - r - 1));
  const x1 = Math.min(w - 1, Math.ceil(cx + r + 1));
  const y0 = Math.max(0, Math.floor(cy - r - 1));
  const y1 = Math.min(h - 1, Math.ceil(cy + r + 1));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= r * r) labels[y * w + x] = label;
    }
  }
}

function countLabel(labels: Int16Array, label: number): number {
  let n = 0;
  for (let i = 0; i < labels.length; i++) if (labels[i] === label) n++;
  return n;
}

function makeStats(): ThinDetailDiagnostics {
  return {
    candidates: 0,
    rawChains: 0,
    bridgedChains: 0,
    emittedChains: 0,
    rejectedChains: 0,
    strokeLengths: [],
    strokeWidths: [],
    microChains: 0,
    microGenuine: 0,
    microArtifacts: 0,
    skeletonMs: 0,
    bridgingMs: 0,
    classificationMs: 0,
    fitMs: 0,
  };
}

function runExtract(
  labels: Int16Array,
  w: number,
  h: number,
  stats?: ThinDetailDiagnostics
): { cleanedLabels: Int16Array; strokes: ReturnType<typeof extractThinDetailStrokes>['strokes']; before: Int16Array } {
  const before = labels.slice();
  const result = extractThinDetailStrokes(
    labels,
    w,
    h,
    TF_PALETTE,
    TF_SCALE,
    12,
    TF_CURVE_OPTS,
    60,
    stats
  );
  // Входной массив не мутируется (TASK 016).
  expect(labels).toEqual(before);
  return { ...result, before };
}

/** Изменения cleanedLabels допустимы только среди пикселей исходных меток из allowed. */
function expectChangedOnlyFrom(
  before: Int16Array,
  after: Int16Array,
  allowedLabels: number[]
): void {
  const allowed = new Set(allowedLabels);
  for (let i = 0; i < before.length; i++) {
    if (before[i] !== after[i]) {
      expect(allowed.has(before[i])).toBe(true);
    }
  }
}

describe('TASK 016: дискриминация тонких деталей (извлечение штрихов)', () => {
  it('1. Прямая тонкая линия — извлекается, пиксели линии растворяются', () => {
    const w = 160;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 30, 60, 100, 60, 1, 1);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(strokes[0].clusterIdx).toBe(1);
    expect(strokes[0].anchors.length).toBeGreaterThanOrEqual(2);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
    expect(stats.emittedChains).toBe(1);
    expect(stats.rawChains).toBeGreaterThanOrEqual(1);
    expect(stats.strokeLengths.length).toBe(1);
    expect(stats.strokeLengths[0]).toBeGreaterThan(0);
    expect(stats.strokeWidths.length).toBe(1);
    expect(stats.strokeWidths[0]).toBeGreaterThan(0);
  });

  it('2. Изогнутая тонкая линия (плавная дуга) — сохраняется как штрих', () => {
    const w = 160;
    const h = 140;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelArc(labels, w, h, 80, 95, 18, Math.PI, Math.PI * 2, 2, 1);
    const { cleanedLabels, strokes } = runExtract(labels, w, h);

    expect(strokes.length).toBe(1);
    expect(strokes[0].anchors.length).toBeGreaterThanOrEqual(2);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
  });

  it('3. Линия с переменной толщиной (1→2→3 px) — сохраняется', () => {
    const w = 160;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    for (let x = 32; x <= 96; x++) {
      const thickness = x < 48 ? 1 : x < 72 ? 2 : 3;
      stampSquare(labels, w, h, x, 60, thickness, 1);
    }
    const { cleanedLabels, strokes } = runExtract(labels, w, h);

    expect(strokes.length).toBe(1);
    expect(strokes[0].anchors.length).toBeGreaterThanOrEqual(2);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
  });

  it('4. Линия с небольшим разрывом — фрагменты объединяются bridging', () => {
    const w = 160;
    const h = 100;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 30, 50, 58, 50, 2, 1);
    drawLabelLine(labels, w, h, 63, 50, 91, 50, 2, 1);
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.rawChains).toBeGreaterThanOrEqual(2);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
  });

  it('5. Две близкие параллельные линии — не сливаются, оба штриха сохранены', () => {
    const w = 160;
    const h = 140;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 35, 50, 110, 50, 1, 1);
    drawLabelLine(labels, w, h, 35, 58, 110, 58, 1, 1);
    const { cleanedLabels, strokes } = runExtract(labels, w, h);

    expect(strokes.length).toBe(2);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
  });

  it('6. Пересекающиеся линии — сохраняются (не считаются шумом)', () => {
    const w = 160;
    const h = 160;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 50, 80, 110, 80, 1, 1);
    drawLabelLine(labels, w, h, 80, 50, 80, 110, 1, 1);
    const { cleanedLabels, strokes } = runExtract(labels, w, h);

    expect(strokes.length).toBeGreaterThanOrEqual(2);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
  });

  it('7. Текстурный шум (плотные короткие фрагменты) — ложных штрихов нет, метки сохранены', () => {
    const w = 160;
    const h = 160;
    const labels = makeLabelCanvas(w, h, 0);
    // Кластеры из трёх близких параллельных фрагментов длины 18 (< longLineLength=30),
    // которые прошли бы предфильтр по длине/контрасту, но плотность окружения > 1.
    for (let cy = 0; cy < 4; cy++) {
      for (let cx = 0; cx < 4; cx++) {
        const ox = 8 + cx * 38;
        const oy = 8 + cy * 38;
        drawLabelLine(labels, w, h, ox, oy, ox + 18, oy, 1, 1);
        drawLabelLine(labels, w, h, ox, oy + 4, ox + 18, oy + 4, 1, 2);
        drawLabelLine(labels, w, h, ox, oy + 8, ox + 18, oy + 8, 1, 3);
      }
    }
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(0);
    expect(stats.rawChains).toBeGreaterThan(0);
    expect(cleanedLabels).toEqual(before);
  });

  it('8. Набор мелких случайных фрагментов — не превращается в штрихи', () => {
    const w = 160;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    const rnd = mulberry32(0x1608);
    for (let gy = 0; gy < 8; gy++) {
      for (let gx = 0; gx < 10; gx++) {
        const ox = gx * 16 + 2 + Math.floor(rnd() * 8);
        const oy = gy * 15 + 2 + Math.floor(rnd() * 7);
        const label = 1 + (gx + gy) % 3;
        const n = 1 + Math.floor(rnd() * 3);
        for (let k = 0; k < n; k++) {
          const px = ox + k * 2;
          if (px < w && oy < h) labels[oy * w + px] = label;
        }
      }
    }
    const before = labels.slice();
    const { cleanedLabels, strokes } = runExtract(labels, w, h);

    expect(strokes.length).toBe(0);
    expect(cleanedLabels).toEqual(before);
  });

  it('9. Веснушки и точечные элементы остаются заполненными деталями (не штрихи)', () => {
    const w = 180;
    const h = 140;
    const labels = makeLabelCanvas(w, h, 2);
    const radii = [1, 1.5, 2, 2.5, 3, 4];
    let idx = 0;
    for (let gy = 0; gy < 4; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        const r = radii[idx % radii.length];
        idx++;
        drawDisc(labels, w, h, 18 + gx * 34, 18 + gy * 30, r, 1);
      }
    }
    // Пара «веснушек» рядом (короткая не-линейная группа)
    drawDisc(labels, w, h, 150, 125, 1.5, 1);
    drawDisc(labels, w, h, 154, 125, 1.5, 1);
    const before = labels.slice();
    const { cleanedLabels, strokes } = runExtract(labels, w, h);

    expect(strokes.length).toBe(0);
    expect(cleanedLabels).toEqual(before);
    expect(countLabel(cleanedLabels, 1)).toBe(countLabel(before, 1));
  });

  it('10. Усы: несколько плавных изогнутых линий сохраняются', () => {
    const w = 240;
    const h = 140;
    const labels = makeLabelCanvas(w, h, 2);
    drawLabelArc(labels, w, h, 50, 80, 15, -0.2 * Math.PI, 1.0 * Math.PI, 2, 1);
    drawLabelArc(labels, w, h, 120, 80, 15, -0.2 * Math.PI, 1.0 * Math.PI, 2, 1);
    drawLabelArc(labels, w, h, 190, 80, 15, -0.2 * Math.PI, 1.0 * Math.PI, 2, 1);
    const { cleanedLabels, strokes } = runExtract(labels, w, h);

    expect(strokes.length).toBe(3);
    expect(strokes.every((s) => s.anchors.length >= 2)).toBe(true);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
  });

  it('11. Ресницы: короткие плавные изогнутые штрихи сохраняются', () => {
    const w = 220;
    const h = 100;
    const labels = makeLabelCanvas(w, h, 2);
    for (let i = 0; i < 6; i++) {
      const bx = 25 + i * 30;
      drawQuadratic(
        labels,
        w,
        h,
        { x: bx, y: 80 },
        { x: bx - 4, y: 68 },
        { x: bx + 2, y: 56 },
        2,
        1
      );
    }
    const { cleanedLabels, strokes } = runExtract(labels, w, h);

    expect(strokes.length).toBe(6);
    expect(strokes.every((s) => s.anchors.length >= 2)).toBe(true);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
  });

  it('12. Настоящая длинная линия на текстурном фоне сохраняется, текстура — нет', () => {
    const w = 180;
    const h = 140;
    const labels = makeLabelCanvas(w, h, 0);
    // Плотная текстура: кластеры коротких (16 px) фрагментов разных цветов.
    for (let cy = 0; cy < 3; cy++) {
      for (let cx = 0; cx < 3; cx++) {
        const ox = 10 + cx * 56;
        const oy = 12 + cy * 44;
        drawLabelLine(labels, w, h, ox, oy, ox + 16, oy, 1, 2);
        drawLabelLine(labels, w, h, ox, oy + 4, ox + 16, oy + 4, 1, 3);
        drawLabelLine(labels, w, h, ox, oy + 8, ox + 16, oy + 8, 1, 5);
      }
    }
    // Длинная тонкая линия (131 px > longLineLength) поверх текстурированного фона.
    drawLabelLine(labels, w, h, 20, 70, 150, 70, 1, 1);
    const before = labels.slice();
    const { cleanedLabels, strokes } = runExtract(labels, w, h);

    expect(strokes.length).toBe(1);
    expect(strokes[0].clusterIdx).toBe(1);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
    // Текстура других цветов не тронута.
    expect(countLabel(cleanedLabels, 2)).toBe(countLabel(before, 2));
    expect(countLabel(cleanedLabels, 3)).toBe(countLabel(before, 3));
    expect(countLabel(cleanedLabels, 5)).toBe(countLabel(before, 5));
  });

  it('Детерминированность и отсутствие мутации входа', () => {
    const w = 160;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 30, 60, 100, 60, 1, 1);
    const snapshot = labels.slice();
    const first = extractThinDetailStrokes(labels, w, h, TF_PALETTE, TF_SCALE, 12, TF_CURVE_OPTS, 60);
    const second = extractThinDetailStrokes(labels, w, h, TF_PALETTE, TF_SCALE, 12, TF_CURVE_OPTS, 60);
    expect(labels).toEqual(snapshot);
    expect(first).toEqual(second);
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 016.1: сохранение отклонённых ветвей при растворении         */
/* ------------------------------------------------------------------ */

describe('TASK 016.1: сохранение отклонённых ветвей thin-detail компонентов', () => {
  function labelAt(labels: Int16Array, w: number, x: number, y: number): number {
    return labels[y * w + x];
  }

  it('1. Длинная линия с короткой боковой ветвью одного цвета: ветвь сохраняется', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    // Длинная горизонтальная линия (30..140, y=60)
    drawLabelLine(labels, w, h, 30, 60, 140, 60, 1, 1);
    // Короткая боковая ветвь вниз (y=61..67) в той же связной компоненте
    drawLabelLine(labels, w, h, 80, 61, 80, 67, 1, 1);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBeGreaterThanOrEqual(1);
    expect(stats.candidates).toBe(1); // один связный компонент
    // Основная линия растворена (вдали от узла ветвления)
    expect(labelAt(cleanedLabels, w, 40, 60)).toBe(0);
    expect(labelAt(cleanedLabels, w, 130, 60)).toBe(0);
    // Отклонённая короткая ветвь сохранена в заливке
    expect(labelAt(cleanedLabels, w, 80, 63)).toBe(1);
    expect(labelAt(cleanedLabels, w, 80, 66)).toBe(1);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
    // Никакой мутации входа и грубая заливка принятой линии не осталась
    expect(countLabel(cleanedLabels, 1)).toBeLessThan(countLabel(before, 1));
    expect(countLabel(cleanedLabels, 1)).toBeLessThanOrEqual(12);
  });

  it('2. Длинная линия с несколькими шумовыми ответвлениями: ветви сохраняются', () => {
    const w = 190;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 25, 60, 155, 60, 1, 1);
    // Три коротких шумовых ответвления в той же компоненте (длина 6 px < minStrokeLength)
    drawLabelLine(labels, w, h, 50, 61, 50, 66, 1, 1);
    drawLabelLine(labels, w, h, 95, 61, 95, 66, 1, 1);
    drawLabelLine(labels, w, h, 140, 61, 140, 66, 1, 1);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBeGreaterThanOrEqual(1);
    expect(stats.candidates).toBe(1);
    // Основная линия растворена
    expect(labelAt(cleanedLabels, w, 35, 60)).toBe(0);
    expect(labelAt(cleanedLabels, w, 75, 60)).toBe(0);
    expect(labelAt(cleanedLabels, w, 120, 60)).toBe(0);
    // Все три ответвления остаются в заливке
    expect(labelAt(cleanedLabels, w, 50, 63)).toBe(1);
    expect(labelAt(cleanedLabels, w, 95, 63)).toBe(1);
    expect(labelAt(cleanedLabels, w, 140, 63)).toBe(1);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
    // 18 пикселей трёх ответвлений + небольшой остаток у узлов ветвления (tie margin)
    expect(countLabel(cleanedLabels, 1)).toBeLessThanOrEqual(24);
  });

  it('3. Пересекающиеся настоящие линии одного цвета извлекаются, заливка не остаётся', () => {
    const w = 160;
    const h = 160;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 50, 80, 110, 80, 1, 1);
    drawLabelLine(labels, w, h, 80, 50, 80, 110, 1, 1);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBeGreaterThanOrEqual(2);
    expect(stats.candidates).toBe(1);
    // Все пиксели пересекающегося компонента растворены (нет грубой заливки)
    expect(countLabel(cleanedLabels, 1)).toBe(0);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
    // Штрихи покрывают обе оси (горизонтальную и вертикальную)
    const xs: number[] = [];
    const ys: number[] = [];
    for (const s of strokes) {
      for (const a of s.anchors) {
        xs.push(a.x);
        ys.push(a.y);
      }
    }
    expect(Math.min(...xs)).toBeLessThanOrEqual(55);
    expect(Math.max(...xs)).toBeGreaterThanOrEqual(105);
    expect(Math.min(...ys)).toBeLessThanOrEqual(55);
    expect(Math.max(...ys)).toBeGreaterThanOrEqual(105);
  });

  it('4. Принятая линия рядом с отклонённым фрагментом через пиксельный мост', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    // Длинная линия y=50, x=25..110
    drawLabelLine(labels, w, h, 25, 50, 110, 50, 1, 1);
    // Пиксельный мост вниз от конца линии (x=110, y=51..54)
    drawLabelLine(labels, w, h, 110, 51, 110, 54, 1, 1);
    // Отклонённый цветовой фрагмент (короткая полоса 12×2, x=102..113, y=55..56),
    // соединённый с линией мостом (одна связная компонента).
    for (let y = 55; y <= 56; y++) {
      for (let x = 102; x <= 113; x++) labels[y * w + x] = 1;
    }
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBeGreaterThanOrEqual(1);
    expect(stats.candidates).toBe(1);
    // Принятая линия растворена
    expect(labelAt(cleanedLabels, w, 30, 50)).toBe(0);
    expect(labelAt(cleanedLabels, w, 90, 50)).toBe(0);
    // Отклонённый фрагмент сохранён (не исчез вместе с линией)
    expect(labelAt(cleanedLabels, w, 105, 55)).toBe(1);
    expect(labelAt(cleanedLabels, w, 110, 56)).toBe(1);
    expect(labelAt(cleanedLabels, w, 112, 55)).toBe(1);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
    // Грубая заливка основной линии не осталась
    expect(countLabel(cleanedLabels, 1)).toBeLessThan(countLabel(before, 1));
  });

  it('5. Компонент, в котором все цепочки отклонены: cleanedLabels равен входу', () => {
    const w = 160;
    const h = 100;
    const labels = makeLabelCanvas(w, h, 0);
    // Кандидат проходит предфильтр (span²/area, контраст), но длина < minStrokeLength=14
    drawLabelLine(labels, w, h, 50, 50, 61, 50, 1, 1);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(0);
    expect(stats.candidates).toBe(1);
    expect(stats.rejectedChains).toBeGreaterThanOrEqual(1);
    expect(cleanedLabels).toEqual(before);
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 016.2: настоящие короткие ветви vs артефакты скелетизации    */
/* ------------------------------------------------------------------ */

describe('TASK 016.2: короткие ответвления и микроветви скелетизации', () => {
  function labelAt(labels: Int16Array, w: number, x: number, y: number): number {
    return labels[y * w + x];
  }

  it('1. Длинная линия + настоящая короткая ветвь < 4 prep px: ветвь сохраняется', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 30, 60, 140, 60, 1, 1);
    // Ветвь 3 prep px (< minRawFragmentLength=4): скелетная цепочка < 4 px
    drawLabelLine(labels, w, h, 80, 61, 80, 63, 1, 1);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microChains).toBeGreaterThanOrEqual(1);
    expect(stats.microGenuine).toBeGreaterThanOrEqual(1);
    // Основная линия растворена
    expect(labelAt(cleanedLabels, w, 40, 60)).toBe(0);
    expect(labelAt(cleanedLabels, w, 130, 60)).toBe(0);
    // Настоящая короткая ветвь сохранена в заливке
    expect(labelAt(cleanedLabels, w, 80, 61)).toBe(1);
    expect(labelAt(cleanedLabels, w, 80, 62)).toBe(1);
    expect(labelAt(cleanedLabels, w, 80, 63)).toBe(1);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
    expect(countLabel(cleanedLabels, 1)).toBeLessThanOrEqual(6);
  });

  it('2. Длинная линия + несколько настоящих коротких ответвлений: все сохраняются', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 30, 60, 140, 60, 1, 1);
    drawLabelLine(labels, w, h, 50, 61, 50, 63, 1, 1); // 3 px вниз
    drawLabelLine(labels, w, h, 90, 58, 90, 59, 1, 1); // 2 px вверх
    drawLabelLine(labels, w, h, 120, 61, 120, 63, 1, 1); // 3 px вниз
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.microGenuine).toBeGreaterThanOrEqual(3);
    // Основная линия растворена
    expect(labelAt(cleanedLabels, w, 40, 60)).toBe(0);
    expect(labelAt(cleanedLabels, w, 75, 60)).toBe(0);
    expect(labelAt(cleanedLabels, w, 110, 60)).toBe(0);
    // Все три коротких ответвления сохранены
    expect(labelAt(cleanedLabels, w, 50, 62)).toBe(1);
    expect(labelAt(cleanedLabels, w, 50, 63)).toBe(1);
    expect(labelAt(cleanedLabels, w, 90, 58)).toBe(1);
    expect(labelAt(cleanedLabels, w, 90, 59)).toBe(1);
    expect(labelAt(cleanedLabels, w, 120, 62)).toBe(1);
    expect(labelAt(cleanedLabels, w, 120, 63)).toBe(1);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
    expect(countLabel(cleanedLabels, 1)).toBeLessThanOrEqual(16);
  });

  it('3. Толстая линия с микроветвями-артефактами скелетизации: артефакты удаляются', () => {
    const w = 160;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    // Уголок толщиной 3 px (area 123 ≤ maxElongatedArea 151.68); скелетизация
    // порождает микроветви в области угла/сочленения.
    for (let y = 59; y <= 61; y++) {
      for (let x = 30; x <= 50; x++) labels[y * w + x] = 1;
    }
    for (let y = 40; y <= 61; y++) {
      for (let x = 49; x <= 51; x++) labels[y * w + x] = 1;
    }
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBeGreaterThanOrEqual(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microChains).toBeGreaterThanOrEqual(1);
    expect(stats.microArtifacts).toBeGreaterThanOrEqual(1);
    expect(stats.microGenuine).toBe(0);
    // Артефакты скелетизации не остались в заливке
    expect(countLabel(cleanedLabels, 1)).toBe(0);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('4. Пересекающиеся линии с короткими ветвями в области пересечения', () => {
    const w = 160;
    const h = 160;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 50, 80, 110, 80, 1, 1);
    drawLabelLine(labels, w, h, 80, 50, 80, 110, 1, 1);
    // Короткие настоящие ветви в области пересечения (на расстоянии 10 px от центра)
    drawLabelLine(labels, w, h, 70, 79, 70, 77, 1, 1);
    drawLabelLine(labels, w, h, 90, 81, 90, 83, 1, 1);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBeGreaterThanOrEqual(2);
    expect(stats.microGenuine).toBeGreaterThanOrEqual(2);
    // Основные линии растворены
    expect(labelAt(cleanedLabels, w, 55, 80)).toBe(0);
    expect(labelAt(cleanedLabels, w, 105, 80)).toBe(0);
    expect(labelAt(cleanedLabels, w, 80, 60)).toBe(0);
    expect(labelAt(cleanedLabels, w, 80, 100)).toBe(0);
    // Короткие ветви сохранены
    expect(labelAt(cleanedLabels, w, 70, 77)).toBe(1);
    expect(labelAt(cleanedLabels, w, 70, 78)).toBe(1);
    expect(labelAt(cleanedLabels, w, 70, 79)).toBe(1);
    expect(labelAt(cleanedLabels, w, 90, 81)).toBe(1);
    expect(labelAt(cleanedLabels, w, 90, 82)).toBe(1);
    expect(labelAt(cleanedLabels, w, 90, 83)).toBe(1);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
    expect(countLabel(cleanedLabels, 1)).toBeLessThanOrEqual(10);
  });

  it('5. Длинная линия с короткими шумовыми выступами (1 px): выступы удаляются', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 30, 60, 140, 60, 1, 1);
    // Единичные шумовые выступы-пиксели по краям линии
    for (const x of [45, 55, 70, 85, 100, 115, 130]) {
      labels[59 * w + x] = 1;
      labels[61 * w + x] = 1;
    }
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    // Шумовые выступы не сохраняются как детали и не создают новых штрихов
    expect(countLabel(cleanedLabels, 1)).toBe(0);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
    expect(stats.microGenuine).toBe(0);
  });

  it('6. Короткая ветвь через утолщённый пиксельный узел сохраняется, линия растворена', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 30, 60, 120, 60, 1, 1);
    // Утолщённый узел 3×3 (x=79..81, y=59..61)
    for (let y = 59; y <= 61; y++) {
      for (let x = 79; x <= 81; x++) labels[y * w + x] = 1;
    }
    // Короткая ветвь 2 px вниз от узла
    drawLabelLine(labels, w, h, 80, 62, 80, 63, 1, 1);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.microGenuine).toBeGreaterThanOrEqual(1);
    // Основная линия растворена
    expect(labelAt(cleanedLabels, w, 40, 60)).toBe(0);
    expect(labelAt(cleanedLabels, w, 110, 60)).toBe(0);
    // Короткая ветвь сохранена
    expect(labelAt(cleanedLabels, w, 80, 62)).toBe(1);
    expect(labelAt(cleanedLabels, w, 80, 63)).toBe(1);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
    // Остаток — только ветвь и небольшой фрагмент узла (≤8 px), без грубой заливки линии
    expect(countLabel(cleanedLabels, 1)).toBeLessThanOrEqual(8);
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 016.3: ветви под острым углом vs продолжение линии           */
/* ------------------------------------------------------------------ */

describe('TASK 016.3: острые ветви, продолжения и шум', () => {
  function labelAt(labels: Int16Array, w: number, x: number, y: number): number {
    return labels[y * w + x];
  }

  /** Пиксели ветви, которых не было на исходной основной линии. */
  function branchPixels(
    labels: Int16Array,
    mainOnly: Int16Array
  ): number[] {
    const result: number[] = [];
    for (let i = 0; i < labels.length; i++) {
      if (labels[i] === 1 && mainOnly[i] !== 1) result.push(i);
    }
    return result;
  }

  function keptCount(labels: Int16Array, pixels: number[]): number {
    let kept = 0;
    for (const idx of pixels) if (labels[idx] === 1) kept++;
    return kept;
  }

  it('1. Настоящая короткая ветвь под углом 30° к основной линии сохраняется', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    const mainOnly = makeLabelCanvas(w, h, 0);
    drawLabelLine(mainOnly, w, h, 30, 65, 140, 65, 1, 1);
    drawLabelLine(labels, w, h, 30, 65, 140, 65, 1, 1);
    const rad = (30 * Math.PI) / 180;
    drawLabelLine(
      labels,
      w,
      h,
      80,
      65,
      80 + Math.cos(rad) * 8,
      65 + Math.sin(rad) * 8,
      2,
      1
    );
    const pixels = branchPixels(labels, mainOnly);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microChains).toBeGreaterThanOrEqual(1);
    expect(stats.microGenuine).toBeGreaterThanOrEqual(1);
    // Основная линия растворена
    expect(labelAt(cleanedLabels, w, 40, 65)).toBe(0);
    expect(labelAt(cleanedLabels, w, 130, 65)).toBe(0);
    // Ветвь сохранена (включая дальнюю от линии часть); у корня допустим
    // небольшой остаток, относящийся к ближайшей принятой цепочке.
    const kept = keptCount(cleanedLabels, pixels);
    expect(kept).toBeGreaterThanOrEqual(12);
    expect(pixels.length - kept).toBeLessThanOrEqual(7);
    expect(labelAt(cleanedLabels, w, 84, 66)).toBe(1);
    expect(labelAt(cleanedLabels, w, 86, 68)).toBe(1);
    expect(labelAt(cleanedLabels, w, 86, 70)).toBe(1);
    expect(labelAt(cleanedLabels, w, 87, 70)).toBe(1);
    expect(countLabel(cleanedLabels, 1)).toBeLessThanOrEqual(18);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('2. Настоящая короткая ветвь под углом 20° сохраняется при пиксельной поддержке', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    const mainOnly = makeLabelCanvas(w, h, 0);
    drawLabelLine(mainOnly, w, h, 30, 65, 140, 65, 1, 1);
    drawLabelLine(labels, w, h, 30, 65, 140, 65, 1, 1);
    const rad = (20 * Math.PI) / 180;
    drawLabelLine(
      labels,
      w,
      h,
      80,
      65,
      80 + Math.cos(rad) * 8,
      65 + Math.sin(rad) * 8,
      2,
      1
    );
    const pixels = branchPixels(labels, mainOnly);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microChains).toBeGreaterThanOrEqual(1);
    expect(stats.microGenuine).toBeGreaterThanOrEqual(1);
    // Основная линия растворена
    expect(labelAt(cleanedLabels, w, 40, 65)).toBe(0);
    expect(labelAt(cleanedLabels, w, 130, 65)).toBe(0);
    // Пиксельная поддержка подтверждает самостоятельное ответвление:
    // отделившаяся от линии часть ветви сохранена, без грубой заливки.
    const kept = keptCount(cleanedLabels, pixels);
    expect(kept).toBeGreaterThanOrEqual(5);
    expect(pixels.length - kept).toBeLessThanOrEqual(13);
    expect(labelAt(cleanedLabels, w, 86, 66)).toBe(1);
    expect(labelAt(cleanedLabels, w, 87, 67)).toBe(1);
    expect(labelAt(cleanedLabels, w, 88, 68)).toBe(1);
    expect(countLabel(cleanedLabels, 1)).toBeLessThanOrEqual(12);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('3. Настоящая короткая ветвь под углом 45° сохраняется', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    const mainOnly = makeLabelCanvas(w, h, 0);
    drawLabelLine(mainOnly, w, h, 30, 65, 140, 65, 1, 1);
    drawLabelLine(labels, w, h, 30, 65, 140, 65, 1, 1);
    const rad = (45 * Math.PI) / 180;
    drawLabelLine(
      labels,
      w,
      h,
      80,
      65,
      80 + Math.cos(rad) * 8,
      65 + Math.sin(rad) * 8,
      2,
      1
    );
    const pixels = branchPixels(labels, mainOnly);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microChains).toBeGreaterThanOrEqual(1);
    // Основная линия растворена
    expect(labelAt(cleanedLabels, w, 40, 65)).toBe(0);
    expect(labelAt(cleanedLabels, w, 130, 65)).toBe(0);
    // Ветвь сохранена почти целиком (потеря — только пиксель у корня)
    const kept = keptCount(cleanedLabels, pixels);
    expect(kept).toBeGreaterThanOrEqual(14);
    expect(pixels.length - kept).toBeLessThanOrEqual(3);
    expect(labelAt(cleanedLabels, w, 83, 68)).toBe(1);
    expect(labelAt(cleanedLabels, w, 85, 70)).toBe(1);
    expect(labelAt(cleanedLabels, w, 85, 71)).toBe(1);
    expect(labelAt(cleanedLabels, w, 86, 71)).toBe(1);
    // Небольшой остаток узла у линии допустим, грубой заливки нет
    expect(countLabel(cleanedLabels, 1)).toBeLessThanOrEqual(20);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('4. Коллинеарное продолжение основной линии не оставляет грубой заливки', () => {
    const w = 160;
    const h = 100;
    const labels = makeLabelCanvas(w, h, 0);
    // Основная линия (2 px) и её короткое коллинеарное продолжение (1 px).
    drawLabelLine(labels, w, h, 30, 50, 90, 50, 2, 1);
    drawLabelLine(labels, w, h, 91, 50, 97, 50, 1, 1);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    // Продолжение не становится отдельной ветвью и не остаётся заливкой
    expect(stats.microGenuine).toBe(0);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('5. Продолжение слегка изогнутой линии не классифицируется как самостоятельная ветвь', () => {
    const w = 220;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    // Слегка изогнутая тонкая линия (та же геометрия, что у ресниц/кривых
    // штрихов): скелет на конце даёт микроветви-продолжение.
    drawQuadratic(
      labels,
      w,
      h,
      { x: 30, y: 80 },
      { x: 30, y: 68 },
      { x: 26, y: 56 },
      2,
      1
    );
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microChains).toBeGreaterThanOrEqual(1);
    expect(stats.microGenuine).toBe(0);
    // Продолжение растворено полностью: грубой заливки и ложной ветви нет
    expect(countLabel(cleanedLabels, 1)).toBe(0);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('6. Короткая настоящая ветвь на участке кривой линии сохраняется', () => {
    const w = 220;
    const h = 130;
    const labels = makeLabelCanvas(w, h, 0);
    const mainOnly = makeLabelCanvas(w, h, 0);
    // Плавная дуга (верхняя полуокружность радиуса 18)
    drawLabelArc(mainOnly, w, h, 100, 95, 18, Math.PI, Math.PI * 2, 2, 1);
    drawLabelArc(labels, w, h, 100, 95, 18, Math.PI, Math.PI * 2, 2, 1);
    // Короткая ветвь на правом участке дуги
    drawLabelLine(labels, w, h, 112, 83, 117, 78, 2, 1);
    const pixels = branchPixels(labels, mainOnly);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microChains).toBeGreaterThanOrEqual(1);
    expect(stats.microGenuine).toBeGreaterThanOrEqual(1);
    // Ветвь сохранена (почти все пиксели, потеря — у самого узла)
    const kept = keptCount(cleanedLabels, pixels);
    expect(kept).toBeGreaterThanOrEqual(14);
    expect(pixels.length - kept).toBeLessThanOrEqual(4);
    expect(labelAt(cleanedLabels, w, 116, 78)).toBe(1);
    expect(labelAt(cleanedLabels, w, 117, 78)).toBe(1);
    expect(labelAt(cleanedLabels, w, 115, 80)).toBe(1);
    expect(labelAt(cleanedLabels, w, 115, 82)).toBe(1);
    // Основная дуга растворена, остаётся только ветвь и малый узел
    const residual = countLabel(cleanedLabels, 1);
    expect(residual).toBeLessThanOrEqual(25);
    expect(residual - kept).toBeLessThanOrEqual(5);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('7. Шумовые выступы под острыми углами не становятся настоящими ветвями', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 30, 60, 140, 60, 1, 1);
    // Одиночные шумовые пиксели-выступы с обеих сторон линии
    for (const x of [40, 55, 75, 95, 115]) {
      labels[59 * w + x] = 1;
      labels[61 * w + x] = 1;
    }
    // Пологие (под острым углом к линии) горизонтальные выступы-ступеньки
    for (const x of [48, 88, 122]) {
      labels[61 * w + x] = 1;
      labels[61 * w + x + 1] = 1;
    }
    for (const x of [64, 104]) {
      labels[59 * w + x] = 1;
      labels[59 * w + x + 1] = 1;
    }
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    // Ни один шумовой выступ не превращён в настоящую ветвь
    expect(stats.microGenuine).toBe(0);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('8. Толстая линия с артефактами скелетизации: прежнее поведение сохраняется', () => {
    const w = 160;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    // Уголок толщиной 3 px: скелетизация порождает микроветви-артефакты.
    for (let y = 59; y <= 61; y++) {
      for (let x = 30; x <= 50; x++) labels[y * w + x] = 1;
    }
    for (let y = 40; y <= 61; y++) {
      for (let x = 49; x <= 51; x++) labels[y * w + x] = 1;
    }
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBeGreaterThanOrEqual(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microChains).toBeGreaterThanOrEqual(1);
    expect(stats.microArtifacts).toBeGreaterThanOrEqual(1);
    expect(stats.microGenuine).toBe(0);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 016.4: острые ветви на терминальном конце                    */
/* ------------------------------------------------------------------ */

describe('TASK 016.4: терминальные острые ветви vs продолжения', () => {
  function labelAt(labels: Int16Array, w: number, x: number, y: number): number {
    return labels[y * w + x];
  }

  function branchPixels(
    labels: Int16Array,
    mainOnly: Int16Array
  ): number[] {
    const result: number[] = [];
    for (let i = 0; i < labels.length; i++) {
      if (labels[i] === 1 && mainOnly[i] !== 1) result.push(i);
    }
    return result;
  }

  function keptCount(labels: Int16Array, pixels: number[]): number {
    let kept = 0;
    for (const idx of pixels) if (labels[idx] === 1) kept++;
    return kept;
  }

  it('1. Настоящая ветвь 20° от терминального конца сохраняется', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    const mainOnly = makeLabelCanvas(w, h, 0);
    drawLabelLine(mainOnly, w, h, 30, 65, 100, 65, 1, 1);
    drawLabelLine(labels, w, h, 30, 65, 100, 65, 1, 1);
    const rad = (20 * Math.PI) / 180;
    drawLabelLine(
      labels,
      w,
      h,
      100,
      65,
      100 + Math.cos(rad) * 5,
      65 - Math.sin(rad) * 5,
      2,
      1
    );
    const pixels = branchPixels(labels, mainOnly);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microChains).toBeGreaterThanOrEqual(1);
    expect(stats.microGenuine).toBeGreaterThanOrEqual(1);
    // Основная линия растворена
    expect(labelAt(cleanedLabels, w, 40, 65)).toBe(0);
    expect(labelAt(cleanedLabels, w, 90, 65)).toBe(0);
    // Ветвь фактически сохранена в cleanedLabels (включая дальнюю часть)
    const kept = keptCount(cleanedLabels, pixels);
    expect(kept).toBeGreaterThanOrEqual(9);
    expect(pixels.length - kept).toBeLessThanOrEqual(5);
    expect(labelAt(cleanedLabels, w, 103, 63)).toBe(1);
    expect(labelAt(cleanedLabels, w, 104, 64)).toBe(1);
    expect(labelAt(cleanedLabels, w, 102, 65)).toBe(1);
    expect(countLabel(cleanedLabels, 1)).toBeLessThanOrEqual(16);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('2. Настоящая ветвь 30° от терминального конца сохраняется', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    const mainOnly = makeLabelCanvas(w, h, 0);
    drawLabelLine(mainOnly, w, h, 30, 65, 100, 65, 1, 1);
    drawLabelLine(labels, w, h, 30, 65, 100, 65, 1, 1);
    const rad = (30 * Math.PI) / 180;
    drawLabelLine(
      labels,
      w,
      h,
      100,
      65,
      100 + Math.cos(rad) * 6,
      65 - Math.sin(rad) * 6,
      2,
      1
    );
    const pixels = branchPixels(labels, mainOnly);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microChains).toBeGreaterThanOrEqual(1);
    expect(stats.microGenuine).toBeGreaterThanOrEqual(1);
    expect(labelAt(cleanedLabels, w, 40, 65)).toBe(0);
    expect(labelAt(cleanedLabels, w, 90, 65)).toBe(0);
    const kept = keptCount(cleanedLabels, pixels);
    expect(kept).toBeGreaterThanOrEqual(12);
    expect(pixels.length - kept).toBeLessThanOrEqual(6);
    expect(labelAt(cleanedLabels, w, 104, 62)).toBe(1);
    expect(labelAt(cleanedLabels, w, 105, 63)).toBe(1);
    expect(labelAt(cleanedLabels, w, 103, 64)).toBe(1);
    expect(countLabel(cleanedLabels, 1)).toBeLessThanOrEqual(20);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('3. Настоящая ветвь 45° от терминального конца сохраняется', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    const mainOnly = makeLabelCanvas(w, h, 0);
    drawLabelLine(mainOnly, w, h, 30, 65, 100, 65, 1, 1);
    drawLabelLine(labels, w, h, 30, 65, 100, 65, 1, 1);
    const rad = (45 * Math.PI) / 180;
    drawLabelLine(
      labels,
      w,
      h,
      100,
      64,
      100 + Math.cos(rad) * 4,
      64 - Math.sin(rad) * 4,
      2,
      1
    );
    const pixels = branchPixels(labels, mainOnly);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microChains).toBeGreaterThanOrEqual(1);
    expect(stats.microGenuine).toBeGreaterThanOrEqual(1);
    expect(labelAt(cleanedLabels, w, 40, 65)).toBe(0);
    expect(labelAt(cleanedLabels, w, 90, 65)).toBe(0);
    const kept = keptCount(cleanedLabels, pixels);
    expect(kept).toBe(pixels.length);
    expect(labelAt(cleanedLabels, w, 103, 61)).toBe(1);
    expect(labelAt(cleanedLabels, w, 102, 62)).toBe(1);
    expect(labelAt(cleanedLabels, w, 101, 63)).toBe(1);
    expect(countLabel(cleanedLabels, 1)).toBeLessThanOrEqual(14);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('4. Коллинеарное продолжение от терминального конца растворяется', () => {
    const w = 160;
    const h = 100;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 30, 50, 90, 50, 2, 1);
    drawLabelLine(labels, w, h, 91, 50, 100, 50, 1, 1);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microGenuine).toBe(0);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('5. Слегка изогнутое продолжение от терминального конца растворяется', () => {
    const w = 220;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    drawQuadratic(
      labels,
      w,
      h,
      { x: 30, y: 80 },
      { x: 30, y: 68 },
      { x: 26, y: 56 },
      2,
      1
    );
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microChains).toBeGreaterThanOrEqual(1);
    // Продолжение кривой не должно превращаться в настоящую ветвь
    expect(stats.microGenuine).toBe(0);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('6. Настоящая ветвь 20° с выраженной пиксельной поддержкой сохраняется', () => {
    const w = 180;
    const h = 130;
    const labels = makeLabelCanvas(w, h, 0);
    const mainOnly = makeLabelCanvas(w, h, 0);
    drawLabelLine(mainOnly, w, h, 30, 85, 100, 85, 1, 1);
    drawLabelLine(labels, w, h, 30, 85, 100, 85, 1, 1);
    const rad = (20 * Math.PI) / 180;
    drawLabelLine(
      labels,
      w,
      h,
      100,
      85,
      100 + Math.cos(rad) * 10,
      85 + Math.sin(rad) * 10,
      2,
      1
    );
    const pixels = branchPixels(labels, mainOnly);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microChains).toBeGreaterThanOrEqual(1);
    expect(stats.microGenuine).toBeGreaterThanOrEqual(1);
    expect(labelAt(cleanedLabels, w, 40, 85)).toBe(0);
    expect(labelAt(cleanedLabels, w, 90, 85)).toBe(0);
    const kept = keptCount(cleanedLabels, pixels);
    expect(kept).toBeGreaterThanOrEqual(14);
    expect(pixels.length - kept).toBeLessThanOrEqual(12);
    expect(labelAt(cleanedLabels, w, 108, 88)).toBe(1);
    expect(labelAt(cleanedLabels, w, 108, 89)).toBe(1);
    expect(labelAt(cleanedLabels, w, 110, 89)).toBe(1);
    expect(countLabel(cleanedLabels, 1)).toBeLessThanOrEqual(24);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('7. Шумовой выступ 20–30° от терминального конца не становится ветвью', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    drawLabelLine(labels, w, h, 30, 65, 100, 65, 1, 1);
    const rad = (30 * Math.PI) / 180;
    drawLabelLine(
      labels,
      w,
      h,
      100,
      65,
      100 + Math.cos(rad) * 3,
      65 - Math.sin(rad) * 3,
      1,
      1
    );
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    // Шумовой выступ не должен автоматически стать настоящей ветвью
    expect(stats.microGenuine).toBe(0);
    expect(countLabel(cleanedLabels, 1)).toBe(0);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });

  it('8. Настоящая ветвь на внутреннем узле: прежнее поведение сохраняется', () => {
    const w = 180;
    const h = 120;
    const labels = makeLabelCanvas(w, h, 0);
    const mainOnly = makeLabelCanvas(w, h, 0);
    drawLabelLine(mainOnly, w, h, 30, 65, 140, 65, 1, 1);
    drawLabelLine(labels, w, h, 30, 65, 140, 65, 1, 1);
    const rad = (30 * Math.PI) / 180;
    drawLabelLine(
      labels,
      w,
      h,
      80,
      65,
      80 + Math.cos(rad) * 8,
      65 + Math.sin(rad) * 8,
      2,
      1
    );
    const pixels = branchPixels(labels, mainOnly);
    const before = labels.slice();
    const stats = makeStats();
    const { cleanedLabels, strokes } = runExtract(labels, w, h, stats);

    expect(strokes.length).toBe(1);
    expect(stats.candidates).toBe(1);
    expect(stats.microChains).toBeGreaterThanOrEqual(1);
    expect(stats.microGenuine).toBeGreaterThanOrEqual(1);
    expect(labelAt(cleanedLabels, w, 40, 65)).toBe(0);
    expect(labelAt(cleanedLabels, w, 130, 65)).toBe(0);
    const kept = keptCount(cleanedLabels, pixels);
    expect(kept).toBeGreaterThanOrEqual(12);
    expect(pixels.length - kept).toBeLessThanOrEqual(7);
    expect(labelAt(cleanedLabels, w, 84, 66)).toBe(1);
    expect(labelAt(cleanedLabels, w, 86, 68)).toBe(1);
    expect(labelAt(cleanedLabels, w, 86, 70)).toBe(1);
    expect(labelAt(cleanedLabels, w, 87, 70)).toBe(1);
    expect(countLabel(cleanedLabels, 1)).toBeLessThanOrEqual(18);
    expectChangedOnlyFrom(before, cleanedLabels, [1]);
  });
});
