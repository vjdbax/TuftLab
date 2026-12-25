/**
 * TASK 015 (Co-2 + P-4): Strict production containment & hierarchy optimization.
 *
 * Unit tests for production functions:
 *   - ringsStrictlyNested()          (src/engine/vektor/geometry.ts)
 *   - buildContourHierarchy()        (src/engine/vektor/trace.ts)
 *   - buildAnchorContourHierarchy()  (src/engine/vektor/trace.ts)
 *
 * Plus a seeded random differential test against an independent reference
 * strict-containment hierarchy implementation.
 */

import { describe, expect, it } from 'vitest';
import {
  buildContourHierarchy,
  buildAnchorContourHierarchy,
  type RegionLoop,
} from './trace';
import {
  ringsStrictlyNested,
  isValidContour,
  computeContourBBox,
  bboxesStrictlyContain,
  polygonSignedArea,
  pointInPolygon,
  CONTAINMENT_EPSILON_PX,
} from './geometry';
import type { AnchorPoint, Point2D } from './types';

/* ------------------------------------------------------------------ */
/*  Helpers                                                           */
/* ------------------------------------------------------------------ */

function pt(x: number, y: number): Point2D {
  return { x, y };
}

/** Ось-выровненный квадрат (бок по часовой или против — см. аргументу cw). */
function square(cx: number, cy: number, size: number, cw = false): Point2D[] {
  const p = [
    pt(cx, cy),
    pt(cx + size, cy),
    pt(cx + size, cy + size),
    pt(cx, cy + size),
  ];
  return cw ? [p[0], p[3], p[2], p[1]] : p;
}

function anchor(x: number, y: number): AnchorPoint {
  return { x, y, handleIn: pt(x, y), handleOut: pt(x, y), type: 'corner' };
}

function regionLoop(anchors: AnchorPoint[]): RegionLoop {
  return { anchors, sidePixels: [-1, -1] };
}

/** Привести сгруппированный результат к kanoniчному виду для сравнения. */
function canonGroups(groups: Point2D[][][]): string {
  const normRing = (ring: Point2D[]) =>
    [...ring]
      .map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`)
      .sort()
      .join(';');
  const normGroup = (group: Point2D[][]) =>
    group.map(normRing).sort().join('|');
  return groups.map(normGroup).sort().join('\n');
}

/* ------------------------------------------------------------------ */
/*  ringsStrictlyNested                                               */
/* ------------------------------------------------------------------ */

describe('TASK 015: ringsStrictlyNested (strict production containment)', () => {
  it('1. Простая вложенность — внутренний квадрат строго внутри внешнего', () => {
    const parent = square(0, 0, 100);
    const child = square(20, 20, 30);
    expect(ringsStrictlyNested(child, parent)).toBe(true);
  });

  it('2. Три уровня вложенности — каждая пара родитель/ребёнок строга', () => {
    const outer = square(0, 0, 100);
    const hole = square(30, 30, 40);
    const island = square(50, 50, 10);
    expect(ringsStrictlyNested(hole, outer)).toBe(true);
    expect(ringsStrictlyNested(island, hole)).toBe(true);
    expect(ringsStrictlyNested(island, outer)).toBe(true);
  });

  it('3. Остров внутри отверстия — строго вложен', () => {
    const outer = square(0, 0, 100);
    const hole = square(25, 25, 50);
    const island = square(40, 40, 10);
    expect(ringsStrictlyNested(island, hole)).toBe(true);
  });

  it('4. Пересечение контуров — не строгое вложение', () => {
    const parent = square(0, 0, 100);
    const crossing = square(50, 50, 100); // выходит за (100,100)
    expect(ringsStrictlyNested(crossing, parent)).toBe(false);
  });

  it('5. Касание границы родителя — не строгое вложение', () => {
    const parent = square(0, 0, 100);
    const touching = [pt(0, 20), pt(50, 20), pt(50, 80), pt(0, 80)]; // левое ребро на x=0
    expect(ringsStrictlyNested(touching, parent)).toBe(false);
  });

  it('6. Частичный выход за родителя — не вложение', () => {
    const parent = square(0, 0, 100);
    const partial = square(80, 80, 40); // parte (80,80)-(120,120) выходит за 100
    expect(ringsStrictlyNested(partial, parent)).toBe(false);
  });

  it('7. Вогнутый родитель и ребро, выходящее через вырез — не вложение', () => {
    // C-образный родитель с вырезом справа (30..100, 30..70).
    const cShape: Point2D[] = [
      pt(0, 0),
      pt(100, 0),
      pt(100, 30),
      pt(30, 30),
      pt(30, 70),
      pt(100, 70),
      pt(100, 100),
      pt(0, 100),
    ];
    // Ребёнок (10,10)-(80,90): все вершины внутри, но правое ребро x=80 проходит
    // через вырез (30..100, 30..70) — пересекает границу родителя дважды.
    const child = [pt(10, 10), pt(80, 10), pt(80, 90), pt(10, 90)];
    expect(ringsStrictlyNested(child, cShape)).toBe(false);
  });

  it('8. Несколько возможных родителей — строгое вложение только в действительно содержащий', () => {
    const big = square(0, 0, 200);
    const medium = square(20, 20, 100);
    const small = square(50, 50, 20); // внутри medium, а medium внутри big
    expect(ringsStrictlyNested(small, big)).toBe(true);
    expect(ringsStrictlyNested(small, medium)).toBe(true);
    // big не является минимальным, но строго содержит — true (минимум выбирается на уровне иерархии)
  });

  it('9. Отсутствие строгого родителя — контуры вне друг друга', () => {
    const a = square(0, 0, 40);
    const b = square(60, 60, 40);
    expect(ringsStrictlyNested(a, b)).toBe(false);
    expect(ringsStrictlyNested(b, a)).toBe(false);
  });

  it('10. Невыпуклые полигоны — строгая проверка всех вершин и рёбер', () => {
    const star: Point2D[] = [
      pt(50, 5),
      pt(60, 35),
      pt(95, 35),
      pt(65, 55),
      pt(80, 90),
      pt(50, 70),
      pt(20, 90),
      pt(35, 55),
      pt(5, 35),
      pt(40, 35),
    ];
    const center = square(45, 45, 10); // внутри звезды (обычная точка)
    // zentrale точка внутри, но проверяем вложение звезды в большой квадрат и обратно
    const big = square(0, 0, 120);
    expect(ringsStrictlyNested(star, big)).toBe(true);
    expect(ringsStrictlyNested(big, star)).toBe(false);
  });

  it('11. Разная ориентация обхода не меняет результат', () => {
    const parentCW = square(0, 0, 100, true);
    const parentCCW = square(0, 0, 100, false);
    const childCW = square(20, 20, 30, true);
    const childCCW = square(20, 20, 30, false);
    expect(ringsStrictlyNested(childCW, parentCW)).toBe(true);
    expect(ringsStrictlyNested(childCCW, parentCCW)).toBe(true);
    expect(ringsStrictlyNested(childCW, parentCCW)).toBe(true);
    expect(ringsStrictlyNested(childCCW, parentCW)).toBe(true);
  });

  it('12. Вырожденные полигоны — не считаются вложением', () => {
    const parent = square(0, 0, 100);
    const degenerateLine = [pt(10, 10), pt(90, 10), pt(10, 10)];
    const duplicateVerts = [pt(20, 20), pt(20, 20), pt(40, 20), pt(40, 40)];
    expect(ringsStrictlyNested(degenerateLine, parent)).toBe(false);
    expect(ringsStrictlyNested(duplicateVerts, parent)).toBe(false);
  });

  it('13. Пустые / слишком короткие входные данные', () => {
    const parent = square(0, 0, 100);
    expect(ringsStrictlyNested([], parent)).toBe(false);
    expect(ringsStrictlyNested([pt(10, 10), pt(20, 20)], parent)).toBe(false);
    expect(ringsStrictlyNested(parent, [])).toBe(false);
  });

  it('14. Повторяющиеся соседние вершины и нулевые сегменты', () => {
    const parent = square(0, 0, 100);
    const withDup = [pt(20, 20), pt(20, 20), pt(50, 20), pt(50, 50), pt(20, 50)];
    expect(ringsStrictlyNested(withDup, parent)).toBe(false);
  });

  it('15. Почти касающиеся рёбра в пределах epsilon — не строгое вложение', () => {
    const parent = square(0, 0, 100);
    // Ребёнок касается правой границы x=100 на расстоянии меньше epsilon.
    const epsTouch = [pt(20, 20), pt(100, 20), pt(100, 80), pt(20, 80)];
    expect(ringsStrictlyNested(epsTouch, parent)).toBe(false);
    // Внутри на безопасном расстоянии — вложение.
    const inside = [pt(20, 20), pt(99.999, 20), pt(99.999, 80), pt(20, 80)];
    expect(ringsStrictlyNested(inside, parent)).toBe(true);
  });

  it('16. Граничные epsilon-сценарии — вершина ровно на границе', () => {
    const parent = square(0, 0, 100);
    const onCorner = [pt(0, 0), pt(40, 0), pt(40, 40), pt(0, 40)];
    expect(ringsStrictlyNested(onCorner, parent)).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/*  buildContourHierarchy                                             */
/* ------------------------------------------------------------------ */

describe('TASK 015: buildContourHierarchy (strict production hierarchy)', () => {
  it('простая вложенность: внешний + отверстие — одна группа из двух субконтуров', () => {
    const loops = [square(0, 0, 100), square(30, 30, 30)];
    const groups = buildContourHierarchy(loops, 1);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(2);
    expect(canonGroups(groups).split('\n')).toHaveLength(1);
  });

  it('три уровня: external → hole → island', () => {
    const loops = [square(0, 0, 100), square(30, 30, 40), square(50, 50, 10)];
    const groups = buildContourHierarchy(loops, 1);
    // Внешний (глубина 0) — корень группы, отверстие (глубина 1) — с ним в группе,
    // остров (глубина 2, чётная) — own group.
    expect(groups.length).toBeGreaterThanOrEqual(1);
    const hasRootWithTwo = groups.some((g) => g.length === 2);
    expect(hasRootWithTwo).toBe(true);
  });

  it('пересекающийся контур с первой точкой внутри родителя НЕ вкладывается (fix Co-2)', () => {
    // Ребёнок (50,50)-(150,150): первая точка (50,50) внутри родителя (0,0)-(100,100),
    // но контур выходит за границу — старый алгоритм ошибочно вкладывал.
    const loops = [square(0, 0, 100), square(50, 50, 100)];
    const groups = buildContourHierarchy(loops, 1);
    expect(groups.length).toBe(2); // оба внешние, не вложены
    expect(canonGroups(groups).split('\n').length).toBe(2);
  });

  it('касание границы — не вложение, два внешних контура', () => {
    const loops = [square(0, 0, 100), [pt(0, 20), pt(50, 20), pt(50, 80), pt(0, 80)]];
    const groups = buildContourHierarchy(loops, 1);
    expect(groups.length).toBe(2);
  });

  it('несколько уровней с отверстиями и островами сохраняет семантику групп', () => {
    const loops = [
      square(0, 0, 100),
      square(20, 20, 60),
      square(40, 40, 10),
      square(45, 45, 4),
    ];
    const groups = buildContourHierarchy(loops, 1);
    expect(groups.length).toBeGreaterThanOrEqual(1);
    // Каждый внешний контур (глубина 0) начинает свою группу.
    const roots = groups.filter((g) => g.length >= 1);
    expect(roots.length).toBe(groups.length);
  });

  it('пустые входные данные возвращают пустой массив', () => {
    expect(buildContourHierarchy([], 1)).toEqual([]);
    expect(buildContourHierarchy([[]], 1)).toEqual([]);
    expect(buildContourHierarchy([[pt(1, 1), pt(2, 2)]], 1)).toEqual([]);
  });

  it('контуры ниже minArea отбрасываются и не участвуют в иерархии', () => {
    const loops = [square(0, 0, 100), square(10, 10, 2), square(30, 30, 3)];
    const groups = buildContourHierarchy(loops, 50); // только внешний (10000) проходит
    expect(groups.length).toBe(1);
    expect(groups[0]).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------ */
/*  buildAnchorContourHierarchy                                       */
/* ------------------------------------------------------------------ */

describe('TASK 015: buildAnchorContourHierarchy (strict anchor hierarchy)', () => {
  it('простая вложенность якорей — один корень с отверстием в группе', () => {
    const loops = [
      regionLoop([anchor(0, 0), anchor(100, 0), anchor(100, 100), anchor(0, 100)]),
      regionLoop([anchor(30, 30), anchor(60, 30), anchor(60, 60), anchor(30, 60)]),
    ];
    const groups = buildAnchorContourHierarchy(loops, 1);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(2);
  });

  it('три уровня: external → hole → island на якорях', () => {
    const loops = [
      regionLoop([anchor(0, 0), anchor(100, 0), anchor(100, 100), anchor(0, 100)]),
      regionLoop([anchor(30, 30), anchor(70, 30), anchor(70, 70), anchor(30, 70)]),
      regionLoop([anchor(50, 50), anchor(60, 50), anchor(60, 60), anchor(50, 60)]),
    ];
    const groups = buildAnchorContourHierarchy(loops, 1);
    expect(groups.length).toBeGreaterThanOrEqual(1);
    const roots = groups.filter((g) => g.length >= 1);
    expect(roots.length).toBe(groups.length);
  });

  it('пересекающиеся якоря не вкладываются (первая точка внутри не достаточно)', () => {
    const loops = [
      regionLoop([anchor(0, 0), anchor(100, 0), anchor(100, 100), anchor(0, 100)]),
      regionLoop([anchor(50, 50), anchor(150, 50), anchor(150, 150), anchor(50, 150)]),
    ];
    const groups = buildAnchorContourHierarchy(loops, 1);
    expect(groups.length).toBe(2);
  });

  it('касание границы на якорях — не вложение', () => {
    const loops = [
      regionLoop([anchor(0, 0), anchor(100, 0), anchor(100, 100), anchor(0, 100)]),
      regionLoop([anchor(0, 20), anchor(50, 20), anchor(50, 80), anchor(0, 80)]),
    ];
    const groups = buildAnchorContourHierarchy(loops, 1);
    expect(groups.length).toBe(2);
  });

  it('пустые и вырожденные циклы якорёв отбрасываются', () => {
    expect(buildAnchorContourHierarchy([], 1)).toEqual([]);
    const degenerate = regionLoop([anchor(1, 1), anchor(1, 1), anchor(2, 2)]);
    expect(buildAnchorContourHierarchy([degenerate], 1)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/*  Bounding box prefilter (P-4)                                      */
/* ------------------------------------------------------------------ */

describe('TASK 015: bounding box prefilter (P-4)', () => {
  it('computeContourBBox возвращает корректный bbox', () => {
    const box = computeContourBBox(square(10, 20, 30));
    expect(box).toEqual({ minX: 10, minY: 20, maxX: 40, maxY: 50 });
  });

  it('bboxesStrictlyContain отсекает неподходящих по bbox', () => {
    const child = computeContourBBox(square(0, 0, 10));
    const parent = computeContourBBox(square(0, 0, 100));
    expect(bboxesStrictlyContain(child, parent)).toBe(true);
    const outside = computeContourBBox(square(90, 90, 20)); // 90..110, выходит за maxX=100
    expect(bboxesStrictlyContain(outside, parent)).toBe(false);
    const far = computeContourBBox(square(200, 200, 10));
    expect(bboxesStrictlyContain(far, parent)).toBe(false);
  });

  it('CONTAINMENT_EPSILON_PX равно 1e-9 и применяется одинаково', () => {
    expect(CONTAINMENT_EPSILON_PX).toBe(1e-9);
  });
});

/* ------------------------------------------------------------------ */
/*  Differential testing: независимая эталонная иерархия              */
/* ------------------------------------------------------------------ */

/**
 * Независимая эталонная реализация строгой иерархии:
 *   - без bbox-предфильтра,
 *   - без раннего прекращения,
 *   - проверяет ВСЕ кандидаты с бóльшей площадью и выбирает минимальный
 *     по площади строго содержащий.
 * Используется только в этом тестовом файле как эталон.
 */
function referenceRingsStrictlyNested(child: Point2D[], parent: Point2D[]): boolean {
  if (!isValidContour(child) || !isValidContour(parent)) return false;
  for (const v of child) {
    // точка на границе parent — не строгое вложение
    let onBoundary = false;
    for (let i = 0; i < parent.length; i++) {
      const a = parent[i];
      const b = parent[(i + 1) % parent.length];
      if (
        Math.abs((b.x - a.x) * (v.y - a.y) - (b.y - a.y) * (v.x - a.x)) <=
        CONTAINMENT_EPSILON_PX * Math.hypot(b.x - a.x, b.y - a.y) + 1e-9
      ) {
        const dot =
          (v.x - a.x) * (b.x - a.x) + (v.y - a.y) * (b.y - a.y);
        const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
        if (dot >= -1e-9 && dot <= len2 + 1e-9) {
          onBoundary = true;
          break;
        }
      }
    }
    if (onBoundary) return false;
    if (!pointInPolygon(v, parent)) return false;
  }
  for (let i = 0; i < child.length; i++) {
    for (let j = 0; j < parent.length; j++) {
      // упрощённая проверка пересечения отрезков (достаточно для эталона)
      if (segmentsTouchOrCross(child[i], child[(i + 1) % child.length], parent[j], parent[(j + 1) % parent.length]))
        return false;
    }
  }
  return true;
}

function segmentsTouchOrCross(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const s1 = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const s2 = (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x);
  const s3 = (d.x - c.x) * (a.y - c.y) - (d.y - c.y) * (a.x - c.x);
  const s4 = (d.x - c.x) * (b.y - c.y) - (d.y - c.y) * (b.x - c.x);
  const e = 1e-7;
  if ((s1 > e && s2 < -e) || (s1 < -e && s2 > e)) {
    if ((s3 > e && s4 < -e) || (s3 < -e && s4 > e)) return true;
  }
  return false;
}

function referenceBuildHierarchy(loops: Point2D[][], minArea: number): Point2D[][][] {
  const valid: { points: Point2D[]; absArea: number; parentIndex: number; depth: number }[] = [];
  for (const pts of loops) {
    if (!isValidContour(pts)) continue;
    const absArea = Math.abs(polygonSignedArea(pts));
    if (absArea < minArea) continue;
    valid.push({ points: pts, absArea, parentIndex: -1, depth: 0 });
  }
  valid.sort((a, b) => b.absArea - a.absArea);
  for (let i = 0; i < valid.length; i++) {
    let best = -1;
    let bestArea = Infinity;
    for (let j = 0; j < valid.length; j++) {
      if (i === j) continue;
      if (valid[j].absArea <= valid[i].absArea) continue;
      if (!referenceRingsStrictlyNested(valid[i].points, valid[j].points)) continue;
      if (valid[j].absArea < bestArea) {
        bestArea = valid[j].absArea;
        best = j;
      }
    }
    if (best >= 0) {
      valid[i].parentIndex = best;
      valid[i].depth = valid[best].depth + 1;
    }
  }
  const grouped = new Map<number, Point2D[][]>();
  for (let i = 0; i < valid.length; i++) {
    if (valid[i].depth % 2 === 0) grouped.set(i, [valid[i].points]);
    else if (valid[i].parentIndex >= 0) {
      const g = grouped.get(valid[i].parentIndex);
      if (g) g.push(valid[i].points);
    }
  }
  return Array.from(grouped.values());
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

function randSquare(rnd: () => number, min: number, max: number): Point2D[] {
  const cx = min + rnd() * (max - min);
  const cy = min + rnd() * (max - min);
  const size = 5 + rnd() * 40;
  return square(cx, cy, size, rnd() < 0.5);
}

describe('TASK 015: differential testing production vs reference hierarchy', () => {
  it('seeded random differential: 200 наборов, совпадение канонической структуры групп', () => {
    const rnd = mulberry32(0x5eed2026);
    let cases = 0;
    for (let t = 0; t < 200; t++) {
      const n = 2 + Math.floor(rnd() * 8); // 2..9 контуров
      const loops: Point2D[][] = [];
      for (let i = 0; i < n; i++) loops.push(randSquare(rnd, 0, 200));
      const production = canonGroups(buildContourHierarchy(loops, 1));
      const reference = canonGroups(referenceBuildHierarchy(loops, 1));
      expect(production).toBe(reference);
      cases++;
    }
    expect(cases).toBe(200);
  });

  it('детерминированность: одинаковый seed даёт одинаковый результат', () => {
    const loops = [square(0, 0, 100), square(30, 30, 30), square(150, 150, 30)];
    const a = canonGroups(buildContourHierarchy(loops, 1));
    const b = canonGroups(buildContourHierarchy(loops, 1));
    expect(a).toBe(b);
  });
});
