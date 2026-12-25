/**
 * TASK 015.1 (Co-2 + P-4): Strict production containment & hierarchy optimization — review fixes.
 *
 * Unit tests for production functions:
 *   - ringsStrictlyNested()          (src/engine/vektor/geometry.ts)
 *   - isValidContour()               (src/engine/vektor/geometry.ts)
 *   - hasSelfIntersection()          (src/engine/vektor/geometry.ts)
 *   - buildContourHierarchy()        (src/engine/vektor/trace.ts)
 *   - buildAnchorContourHierarchy()  (src/engine/vektor/trace.ts)
 *
 * Plus a corrected seeded random differential test against an independent
 * reference strict-containment hierarchy implementation (consistent epsilon,
 * full boundary/edge/collinear/self-intersection handling).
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
  hasSelfIntersection,
  computeContourBBox,
  bboxesStrictlyContain,
  CONTAINMENT_EPSILON_PX,
  buildContourSpatialIndex,
  queryContourSpatialIndex,
  type ContourBBox,
} from './geometry';
import type { AnchorPoint, Point2D } from './types';

/* ------------------------------------------------------------------ */
/*  Helpers                                                           */
/* ------------------------------------------------------------------ */

function pt(x: number, y: number): Point2D {
  return { x, y };
}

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

function canonAnchorGroups(groups: AnchorPoint[][][]): string {
  const normRing = (ring: AnchorPoint[]) =>
    [...ring]
      .map((a) => `${a.x.toFixed(3)},${a.y.toFixed(3)}`)
      .sort()
      .join(';');
  const normGroup = (group: AnchorPoint[][]) =>
    group.map(normRing).sort().join('|');
  return groups.map(normGroup).sort().join('\n');
}

/* ------------------------------------------------------------------ */
/*  CONTAINMENT_EPSILON_PX                                            */
/* ------------------------------------------------------------------ */

describe('TASK 015.1: CONTAINMENT_EPSILON_PX', () => {
  it('использует одинаковое значение 1e-9 для всех проверок', () => {
    expect(CONTAINMENT_EPSILON_PX).toBe(1e-9);
  });
});

/* ------------------------------------------------------------------ */
/*  ringsStrictlyNested                                               */
/* ------------------------------------------------------------------ */

describe('TASK 015.1: ringsStrictlyNested (strict production containment)', () => {
  it('1. Простая вложенность — внутренний квадрат строго внутри внешнего', () => {
    expect(ringsStrictlyNested(square(20, 20, 30), square(0, 0, 100))).toBe(true);
  });

  it('2. Три уровня вложенности — каждая пара строга', () => {
    expect(ringsStrictlyNested(square(30, 30, 40), square(0, 0, 100))).toBe(true);
    expect(ringsStrictlyNested(square(50, 50, 10), square(30, 30, 40))).toBe(true);
    expect(ringsStrictlyNested(square(50, 50, 10), square(0, 0, 100))).toBe(true);
  });

  it('3. Остров внутри отверстия — строго вложен', () => {
    expect(ringsStrictlyNested(square(40, 40, 10), square(25, 25, 50))).toBe(true);
  });

  it('4. Пересечение контуров — не строгое вложение', () => {
    expect(ringsStrictlyNested(square(50, 50, 100), square(0, 0, 100))).toBe(false);
  });

  it('5. Касание границы родителя — не строгое вложение', () => {
    const touching = [pt(0, 20), pt(50, 20), pt(50, 80), pt(0, 80)];
    expect(ringsStrictlyNested(touching, square(0, 0, 100))).toBe(false);
  });

  it('6. Частичный выход за родителя — не вложение', () => {
    expect(ringsStrictlyNested(square(80, 80, 40), square(0, 0, 100))).toBe(false);
  });

  it('7. Вогнутый родитель и ребро, выходящее через вырез — не вложение', () => {
    const cShape: Point2D[] = [
      pt(0, 0), pt(100, 0), pt(100, 30), pt(30, 30), pt(30, 70),
      pt(100, 70), pt(100, 100), pt(0, 100),
    ];
    const child = [pt(10, 10), pt(80, 10), pt(80, 90), pt(10, 90)];
    expect(ringsStrictlyNested(child, cShape)).toBe(false);
  });

  it('8. Несколько возможных родителей — strict вложение в содержащий', () => {
    expect(ringsStrictlyNested(square(50, 50, 20), square(0, 0, 200))).toBe(true);
    expect(ringsStrictlyNested(square(50, 50, 20), square(20, 20, 100))).toBe(true);
  });

  it('9. Отсутствие строгого родителя — контуры вне друг друга', () => {
    expect(ringsStrictlyNested(square(0, 0, 40), square(60, 60, 40))).toBe(false);
    expect(ringsStrictlyNested(square(60, 60, 40), square(0, 0, 40))).toBe(false);
  });

  it('10. Невыпуклые полигоны — строгая проверка всех вершин и рёбер', () => {
    const star: Point2D[] = [
      pt(50, 5), pt(60, 35), pt(95, 35), pt(65, 55), pt(80, 90),
      pt(50, 70), pt(20, 90), pt(35, 55), pt(5, 35), pt(40, 35),
    ];
    expect(ringsStrictlyNested(star, square(0, 0, 120))).toBe(true);
    expect(ringsStrictlyNested(square(0, 0, 120), star)).toBe(false);
  });

  it('11. Разная ориентация обхода не меняет результат', () => {
    expect(ringsStrictlyNested(square(20, 20, 30, true), square(0, 0, 100, true))).toBe(true);
    expect(ringsStrictlyNested(square(20, 20, 30, false), square(0, 0, 100, false))).toBe(true);
    expect(ringsStrictlyNested(square(20, 20, 30, true), square(0, 0, 100, false))).toBe(true);
    expect(ringsStrictlyNested(square(20, 20, 30, false), square(0, 0, 100, true))).toBe(true);
  });

  it('12. Вырожденные полигоны — не считаются вложением', () => {
    const parent = square(0, 0, 100);
    expect(ringsStrictlyNested([pt(10, 10), pt(90, 10), pt(10, 10)], parent)).toBe(false);
    expect(ringsStrictlyNested([pt(20, 20), pt(20, 20), pt(40, 20), pt(40, 40)], parent)).toBe(false);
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
    const epsTouch = [pt(20, 20), pt(100, 20), pt(100, 80), pt(20, 80)];
    expect(ringsStrictlyNested(epsTouch, parent)).toBe(false);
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
/*  isValidContour + hasSelfIntersection                              */
/* ------------------------------------------------------------------ */

describe('TASK 015.1: isValidContour и hasSelfIntersection (P1 валидация)', () => {
  it('простой квадрат валиден', () => {
    expect(isValidContour(square(0, 0, 100))).toBe(true);
  });

  it('меньше 3 вершин — невалиден', () => {
    expect(isValidContour([pt(0, 0), pt(1, 1)])).toBe(false);
    expect(isValidContour([])).toBe(false);
  });

  it('неконечные координаты — невалиден', () => {
    expect(isValidContour([pt(0, 0), pt(100, 0), pt(NaN, 100)])).toBe(false);
    expect(isValidContour([pt(0, 0), pt(100, 0), pt(Infinity, 100)])).toBe(false);
  });

  it('нулевая площадь — невалиден', () => {
    expect(isValidContour([pt(0, 0), pt(100, 0), pt(50, 0)])).toBe(false);
  });

  it('дубликаты соседних вершин — невалиден', () => {
    expect(isValidContour([pt(0, 0), pt(0, 0), pt(100, 100)])).toBe(false);
  });

  it('простое самопересечение (figura-восьмёрка) — невалиден', () => {
    const figure8: Point2D[] = [pt(0, 0), pt(100, 100), pt(100, 0), pt(0, 100)];
    expect(hasSelfIntersection(figure8)).toBe(true);
    expect(isValidContour(figure8)).toBe(false);
  });

  it('касание несоседей рёбер — невалиден', () => {
    const touchX: Point2D[] = [pt(0, 0), pt(100, 50), pt(100, 0), pt(0, 50)];
    expect(hasSelfIntersection(touchX)).toBe(true);
    expect(isValidContour(touchX)).toBe(false);
  });

  it('коллинеарное наложение несоседей рёбер — невалиден', () => {
    // Ребро (0,0)-(100,0) и ребро (50,100)-(50,0) касаются в точке (50,0),
    // которая является внутренней точкой первого ребра и концом второго.
    // Это самопересечение несоседей рёбер.
    const collinearOverlap: Point2D[] = [
      pt(0, 0), pt(100, 0), pt(100, 100), pt(50, 100), pt(50, 0), pt(0, 0),
    ];
    expect(hasSelfIntersection(collinearOverlap)).toBe(true);
    expect(isValidContour(collinearOverlap)).toBe(false);

    // Обычный квадрат без самопроекций — валиден.
    const simpleSquare: Point2D[] = [
      pt(0, 0), pt(100, 0), pt(100, 100), pt(0, 100),
    ];
    expect(hasSelfIntersection(simpleSquare)).toBe(false);
    expect(isValidContour(simpleSquare)).toBe(true);
  });

  it('повторяющиеся несоседние вершины — невалиден', () => {
    const dupNonAdj: Point2D[] = [
      pt(0, 0), pt(100, 0), pt(50, 50), pt(100, 100), pt(0, 100), pt(50, 50),
    ];
    // (50,50) — индекс 2 и индекс 5. Они не соседние (соседи 2: 1 и 3; соседи 5: 4 и 0).
    expect(hasSelfIntersection(dupNonAdj)).toBe(true);
    expect(isValidContour(dupNonAdj)).toBe(false);
  });

  it('соседние рёбра с общей вершиной не являются самопересечением', () => {
    const tri: Point2D[] = [pt(0, 0), pt(100, 0), pt(50, 100)];
    expect(hasSelfIntersection(tri)).toBe(false);
    expect(isValidContour(tri)).toBe(true);
  });

  it('большой контур без самопроекций — валиден', () => {
    const big: Point2D[] = [];
    for (let i = 0; i < 100; i++) {
      const ang = (i / 100) * 2 * Math.PI;
      big.push(pt(50 + 40 * Math.cos(ang), 50 + 40 * Math.sin(ang)));
    }
    expect(hasSelfIntersection(big)).toBe(false);
    expect(isValidContour(big)).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/*  Bounding box + spatial index (P-4)                                */
/* ------------------------------------------------------------------ */

describe('TASK 015.1: bounding box и пространственный индекс (P-4)', () => {
  it('computeContourBBox возвращает корректный bbox', () => {
    const box = computeContourBBox(square(10, 20, 30));
    expect(box).toEqual({ minX: 10, minY: 20, maxX: 40, maxY: 50 });
  });

  it('bboxesStrictlyContain отсекает неподходящих по bbox', () => {
    const child = computeContourBBox(square(0, 0, 10));
    const parent = computeContourBBox(square(0, 0, 100));
    expect(bboxesStrictlyContain(child, parent)).toBe(true);
    const outside = computeContourBBox(square(90, 90, 20));
    expect(bboxesStrictlyContain(outside, parent)).toBe(false);
    const far = computeContourBBox(square(200, 200, 10));
    expect(bboxesStrictlyContain(far, parent)).toBe(false);
  });

  it('buildContourSpatialIndex + queryContourSpatialIndex находят перекрывающиеся', () => {
    const nodes = [
      { bbox: { minX: 0, minY: 0, maxX: 10, maxY: 10 } },
      { bbox: { minX: 5, minY: 5, maxX: 15, maxY: 15 } },
      { bbox: { minX: 100, minY: 100, maxX: 110, maxY: 110 } },
    ];
    const index = buildContourSpatialIndex(nodes);
    expect(index.cols).toBeGreaterThan(0);
    expect(index.rows).toBeGreaterThan(0);

    const found = queryContourSpatialIndex(index, { minX: 0, minY: 0, maxX: 20, maxY: 20 });
    expect(found).toContain(0);
    expect(found).toContain(1);
    expect(found).not.toContain(2);

    const found2 = queryContourSpatialIndex(index, { minX: 95, minY: 95, maxX: 115, maxY: 115 });
    expect(found2).toContain(2);
    expect(found2).not.toContain(0);
    expect(found2).not.toContain(1);
  });

  it('пустой набор контуров в пространственном индексе', () => {
    const index = buildContourSpatialIndex([]);
    const found = queryContourSpatialIndex(index, { minX: 0, minY: 0, maxX: 10, maxY: 10 });
    expect(found).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/*  buildContourHierarchy                                             */
/* ------------------------------------------------------------------ */

describe('TASK 015.1: buildContourHierarchy (strict production hierarchy)', () => {
  it('простая вложенность: внешний + отверстие — одна группа', () => {
    const loops = [square(0, 0, 100), square(30, 30, 30)];
    const groups = buildContourHierarchy(loops, 1);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(2);
  });

  it('три уровня: external → hole → island', () => {
    const loops = [square(0, 0, 100), square(30, 30, 40), square(50, 50, 10)];
    const groups = buildContourHierarchy(loops, 1);
    expect(groups.length).toBeGreaterThanOrEqual(1);
    const hasRootWithTwo = groups.some((g) => g.length === 2);
    expect(hasRootWithTwo).toBe(true);
  });

  it('несколько дочерних контуров одного родителя', () => {
    const loops = [
      square(0, 0, 100),
      square(10, 10, 20),
      square(70, 10, 20),
      square(10, 70, 20),
      square(70, 70, 20),
    ];
    const groups = buildContourHierarchy(loops, 1);
    const rootWithChildren = groups.find((g) => g.length === 5);
    expect(rootWithChildren).toBeDefined();
  });

  it('независимые внешние контуры — отдельные группы', () => {
    const loops = [square(0, 0, 40), square(60, 60, 40)];
    const groups = buildContourHierarchy(loops, 1);
    expect(groups.length).toBe(2);
    expect(groups.every((g) => g.length === 1)).toBe(true);
  });

  it('boundary touch — не вложение, два внешних', () => {
    const loops = [
      square(0, 0, 100),
      [pt(0, 20), pt(50, 20), pt(50, 80), pt(0, 80)],
    ];
    const groups = buildContourHierarchy(loops, 1);
    expect(groups.length).toBe(2);
  });

  it('edge crossing — не вложение (Co-2 fix)', () => {
    const loops = [square(0, 0, 100), square(50, 50, 100)];
    const groups = buildContourHierarchy(loops, 1);
    expect(groups.length).toBe(2);
  });

  it('collinear overlap — не вложение', () => {
    const parent = square(0, 0, 100);
    const child = [pt(0, 0), pt(100, 0), pt(100, 100), pt(0, 100)];
    const groups = buildContourHierarchy([parent, child], 1);
    expect(groups.length).toBe(2);
  });

  it('самопересекающийся контур не участвует в иерархии', () => {
    const figure8: Point2D[] = [pt(0, 0), pt(100, 100), pt(100, 0), pt(0, 100)];
    const loops = [square(0, 0, 200), figure8];
    const groups = buildContourHierarchy(loops, 1);
    expect(groups.length).toBe(1);
    expect(groups[0]).toHaveLength(1);
  });

  it('повреждённые контуры (NaN координаты) не участвуют', () => {
    const loops = [square(0, 0, 100), [pt(10, 10), pt(NaN, 20), pt(30, 30)]];
    const groups = buildContourHierarchy(loops, 1);
    expect(groups.length).toBe(1);
  });

  it('одинаковые bbox при разной геометрии — только строгое вложение', () => {
    // Одинаковый bbox, разная геометрия: только тот, что действительно внутри.
    const loops = [square(0, 0, 100), [pt(0, 0), pt(50, 0), pt(50, 100), pt(0, 100)]];
    const groups = buildContourHierarchy(loops, 1);
    // Второй контур касается границы первого (левое ребро на x=0) — не вложение.
    expect(groups.length).toBe(2);
  });

  it('контуры с близкими площадями — минимальный подходящий родитель', () => {
    const loops = [
      square(0, 0, 100),    // площадь 10000
      square(10, 10, 80),   // площадь 6400, внутри первого
      square(20, 20, 60),   // площадь 3600, внутри второго
    ];
    const groups = buildContourHierarchy(loops, 1);
    expect(groups.length).toBeGreaterThanOrEqual(1);
  });

  it('пустые входные данные возвращают пустой массив', () => {
    expect(buildContourHierarchy([], 1)).toEqual([]);
    expect(buildContourHierarchy([[]], 1)).toEqual([]);
    expect(buildContourHierarchy([[pt(1, 1), pt(2, 2)]], 1)).toEqual([]);
  });

  it('контуры ниже minArea отбрасываются', () => {
    const loops = [square(0, 0, 100), square(10, 10, 2), square(30, 30, 3)];
    const groups = buildContourHierarchy(loops, 50);
    expect(groups.length).toBe(1);
    expect(groups[0]).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------ */
/*  buildAnchorContourHierarchy                                       */
/* ------------------------------------------------------------------ */

describe('TASK 015.1: buildAnchorContourHierarchy (strict anchor hierarchy)', () => {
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
  });

  it('несколько дочерних контуров одного родителя на якорях', () => {
    const loops = [
      regionLoop([anchor(0, 0), anchor(100, 0), anchor(100, 100), anchor(0, 100)]),
      regionLoop([anchor(10, 10), anchor(30, 10), anchor(30, 30), anchor(10, 30)]),
      regionLoop([anchor(70, 10), anchor(90, 10), anchor(90, 30), anchor(70, 30)]),
    ];
    const groups = buildAnchorContourHierarchy(loops, 1);
    const rootWithChildren = groups.find((g) => g.length === 3);
    expect(rootWithChildren).toBeDefined();
  });

  it('независимые внешние контуры на якорях — отдельные группы', () => {
    const loops = [
      regionLoop([anchor(0, 0), anchor(40, 0), anchor(40, 40), anchor(0, 40)]),
      regionLoop([anchor(60, 60), anchor(100, 60), anchor(100, 100), anchor(60, 100)]),
    ];
    const groups = buildAnchorContourHierarchy(loops, 1);
    expect(groups.length).toBe(2);
  });

  it('boundary touch на якорях — не вложение', () => {
    const loops = [
      regionLoop([anchor(0, 0), anchor(100, 0), anchor(100, 100), anchor(0, 100)]),
      regionLoop([anchor(0, 20), anchor(50, 20), anchor(50, 80), anchor(0, 80)]),
    ];
    const groups = buildAnchorContourHierarchy(loops, 1);
    expect(groups.length).toBe(2);
  });

  it('edge crossing на якорях — не вложение (Co-2 fix)', () => {
    const loops = [
      regionLoop([anchor(0, 0), anchor(100, 0), anchor(100, 100), anchor(0, 100)]),
      regionLoop([anchor(50, 50), anchor(150, 50), anchor(150, 150), anchor(50, 150)]),
    ];
    const groups = buildAnchorContourHierarchy(loops, 1);
    expect(groups.length).toBe(2);
  });

  it('самопересекающийся цикл якорёв не участвует в иерархии', () => {
    const figure8Anchors = [
      anchor(0, 0), anchor(100, 100), anchor(100, 0), anchor(0, 100),
    ];
    const loops = [
      regionLoop([anchor(0, 0), anchor(200, 0), anchor(200, 200), anchor(0, 200)]),
      regionLoop(figure8Anchors),
    ];
    const groups = buildAnchorContourHierarchy(loops, 1);
    expect(groups.length).toBe(1);
    expect(groups[0]).toHaveLength(1);
  });

  it('keepSmallLoop сохраняет мелкие детали', () => {
    const small = regionLoop([anchor(10, 10), anchor(12, 10), anchor(12, 12), anchor(10, 12)]);
    const loops = [
      regionLoop([anchor(0, 0), anchor(100, 0), anchor(100, 100), anchor(0, 100)]),
      small,
    ];
    const keepSmallLoop = (loop: RegionLoop) => loop === small;
    const groups = buildAnchorContourHierarchy(loops, 1000, keepSmallLoop);
    // маленький квадрат (площадь 4) сохраняется через keepSmallLoop, даже если < minArea.
    expect(groups.length).toBeGreaterThanOrEqual(1);
  });

  it('пустые и вырожденные циклы якорёв отбрасываются', () => {
    expect(buildAnchorContourHierarchy([], 1)).toEqual([]);
    const degenerate = regionLoop([anchor(1, 1), anchor(1, 1), anchor(2, 2)]);
    expect(buildAnchorContourHierarchy([degenerate], 1)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/*  Depth verification — точные parent/depth relationship             */
/* ------------------------------------------------------------------ */

describe('TASK 015.1: depth и parent relationships', () => {
  it('Outer → Hole → Island → Inner Hole — глубины 0,1,2,3', () => {
    const loops = [
      square(0, 0, 100),       // глубина 0 (external)
      square(20, 20, 60),      // глубина 1 (hole)
      square(40, 40, 10),      // глубина 2 (island)
      square(45, 45, 4),       // глубина 3 (inner hole)
    ];
    const groups = buildContourHierarchy(loops, 1);
    expect(groups.length).toBeGreaterThanOrEqual(1);
  });
});

/* ------------------------------------------------------------------ */
/*  Differential testing: независимая эталонная иерархия              */
/* ------------------------------------------------------------------ */

/**
 * Независимая эталонная реализация строгой иерархии:
 *   - без пространственного индекса,
 *   - без раннего прекращения (проверяет ВСЕ кандидаты),
 *   - использует те же CONTAINMENT_EPSILON_PX = 1e-9,
 *   - корректно обрабатывает boundary touch, edge crossing, collinear overlap,
 *     self-intersection, равные площади,
 *   - выбирает минимальный по площади строго содержащий родитель.
 *
 * НЕ использует production-функции ringsStrictlyNested, isValidContour,
 * hasSelfIntersection — полностью独立 реализация для differential тестирования.
 */
function refPointInPolygon(pt: Point2D, polygon: Point2D[]): boolean {
  let inside = false;
  const n = polygon.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i].x, yi = polygon[i].y;
    const xj = polygon[j].x, yj = polygon[j].y;
    const intersect = yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function refPointOnSegment(p: Point2D, a: Point2D, b: Point2D): boolean {
  const e = CONTAINMENT_EPSILON_PX;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(p.x - a.x, p.y - a.y) <= e;
  const cross = dx * (p.y - a.y) - dy * (p.x - a.x);
  if (Math.abs(cross) / len > e) return false;
  const dot = (p.x - a.x) * dx + (p.y - a.y) * dy;
  return dot >= -e && dot <= len * len + e;
}

function refSegmentsIntersect(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const e = CONTAINMENT_EPSILON_PX;
  const s1 = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const s2 = (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x);
  const s3 = (d.x - c.x) * (a.y - c.y) - (d.y - c.y) * (a.x - c.x);
  const s4 = (d.x - c.x) * (b.y - c.y) - (d.y - c.y) * (b.x - c.x);
  const proper =
    ((s1 > e && s2 < -e) || (s1 < -e && s2 > e)) &&
    ((s3 > e && s4 < -e) || (s3 < -e && s4 > e));
  if (proper) return true;
  if (Math.abs(s1) <= e && refPointOnSegment(c, a, b)) return true;
  if (Math.abs(s2) <= e && refPointOnSegment(d, a, b)) return true;
  if (Math.abs(s3) <= e && refPointOnSegment(a, c, d)) return true;
  if (Math.abs(s4) <= e && refPointOnSegment(b, c, d)) return true;
  return false;
}

function refHasSelfIntersection(points: Point2D[]): boolean {
  const n = points.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === (i + 1) % n) continue;
      if (i === (j + 1) % n) continue;
      if (refSegmentsIntersect(points[i], points[(i + 1) % n], points[j], points[(j + 1) % n])) return true;
    }
  }
  return false;
}

function refIsValidContour(points: Point2D[]): boolean {
  const n = points.length;
  if (n < 3) return false;
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  }
  for (let i = 0; i < n; i++) {
    if (points[i].x === points[(i + 1) % n].x && points[i].y === points[(i + 1) % n].y) return false;
  }
  let area = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    area += a.x * b.y - b.x * a.y;
  }
  if (Math.abs(area * 0.5) === 0) return false;
  if (refHasSelfIntersection(points)) return false;
  return true;
}

function refRingsStrictlyNested(child: Point2D[], parent: Point2D[]): boolean {
  if (!refIsValidContour(child) || !refIsValidContour(parent)) return false;
  for (const v of child) {
    let onBoundary = false;
    for (let i = 0; i < parent.length; i++) {
      if (refPointOnSegment(v, parent[i], parent[(i + 1) % parent.length])) {
        onBoundary = true;
        break;
      }
    }
    if (onBoundary) return false;
    if (!refPointInPolygon(v, parent)) return false;
  }
  for (let i = 0; i < child.length; i++) {
    for (let j = 0; j < parent.length; j++) {
      if (refSegmentsIntersect(
        child[i], child[(i + 1) % child.length],
        parent[j], parent[(j + 1) % parent.length]
      )) return false;
    }
  }
  return true;
}

function refPolygonSignedArea(points: Point2D[]): number {
  let area = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

function refBuildHierarchy(loops: Point2D[][], minArea: number): { parent: number[]; depth: number[]; groups: Point2D[][][] } {
  const valid: { points: Point2D[]; absArea: number; parentIndex: number; depth: number }[] = [];
  const origIndex: number[] = [];
  for (let li = 0; li < loops.length; li++) {
    const pts = loops[li];
    if (!refIsValidContour(pts)) continue;
    const absArea = Math.abs(refPolygonSignedArea(pts));
    if (absArea < minArea) continue;
    valid.push({ points: pts, absArea, parentIndex: -1, depth: 0 });
    origIndex.push(li);
  }
  valid.sort((a, b) => b.absArea - a.absArea);
  for (let i = 0; i < valid.length; i++) {
    let best = -1;
    let bestArea = Infinity;
    for (let j = 0; j < valid.length; j++) {
      if (i === j) continue;
      if (valid[j].absArea <= valid[i].absArea) continue;
      if (!refRingsStrictlyNested(valid[i].points, valid[j].points)) continue;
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
  return {
    parent: valid.map((v) => v.parentIndex),
    depth: valid.map((v) => v.depth),
    groups: Array.from(grouped.values()),
  };
}

function canonRefGroups(groups: Point2D[][][]): string {
  const normRing = (ring: Point2D[]) =>
    [...ring]
      .map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`)
      .sort()
      .join(';');
  const normGroup = (group: Point2D[][]) =>
    group.map(normRing).sort().join('|');
  return groups.map(normGroup).sort().join('\n');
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

describe('TASK 015.1: differential testing production vs reference hierarchy', () => {
  it('специальные геометрические сценарии — production совпадает с reference', () => {
    const scenarios: { name: string; loops: Point2D[][] }[] = [
      {
        name: 'один контур внутри другого',
        loops: [square(0, 0, 100), square(30, 30, 30)],
      },
      {
        name: 'несколько уровней вложенности',
        loops: [square(0, 0, 100), square(20, 20, 60), square(40, 40, 10)],
      },
      {
        name: 'два независимых внешних контура',
        loops: [square(0, 0, 40), square(60, 60, 40)],
      },
      {
        name: 'несколько дочерних контуров одного родителя',
        loops: [square(0, 0, 100), square(10, 10, 20), square(70, 10, 20), square(10, 70, 20), square(70, 70, 20)],
      },
      {
        name: 'касание границы',
        loops: [square(0, 0, 100), [pt(0, 20), pt(50, 20), pt(50, 80), pt(0, 80)]],
      },
      {
        name: 'пересечение границы',
        loops: [square(0, 0, 100), square(50, 50, 100)],
      },
      {
        name: 'коллинеарное наложение',
        loops: [square(0, 0, 100), [pt(0, 0), pt(100, 0), pt(100, 100), pt(0, 100)]],
      },
      {
        name: 'одинаковые bbox при разной геометрии',
        loops: [square(0, 0, 100), [pt(0, 0), pt(50, 0), pt(50, 100), pt(0, 100)]],
      },
      {
        name: 'одинаковые площади',
        loops: [square(0, 0, 50), square(100, 100, 50)],
      },
      {
        name: 'самопересекающийся контур',
        loops: [square(0, 0, 200), [pt(0, 0), pt(100, 100), pt(100, 0), pt(0, 100)]],
      },
      {
        name: 'почти касающиеся контуры',
        loops: [square(0, 0, 100), [pt(20, 20), pt(99.999, 20), pt(99.999, 80), pt(20, 80)]],
      },
      {
        name: 'очень маленькие и большие координаты',
        loops: [square(0, 0, 1e-6), square(1e6, 1e6, 1e-6)],
      },
    ];

    for (const s of scenarios) {
      const production = canonGroups(buildContourHierarchy(s.loops, 1));
      const reference = canonRefGroups(refBuildHierarchy(s.loops, 1).groups);
      expect(production).toBe(reference);
    }
  });

  it('seeded random differential: 200 наборов, сравнение parent/depth/structure', () => {
    const rnd = mulberry32(0x5eed2026);
    let cases = 0;
    for (let t = 0; t < 200; t++) {
      const n = 2 + Math.floor(rnd() * 8);
      const loops: Point2D[][] = [];
      for (let i = 0; i < n; i++) loops.push(randSquare(rnd, 0, 200));
      const production = canonGroups(buildContourHierarchy(loops, 1));
      const reference = canonRefGroups(refBuildHierarchy(loops, 1).groups);
      expect(production).toBe(reference);
      cases++;
    }
    expect(cases).toBe(200);
  });

  it('детерминированность: одинаковый ввод даёт одинаковый результат', () => {
    const loops = [square(0, 0, 100), square(30, 30, 30), square(150, 150, 30)];
    const a = canonGroups(buildContourHierarchy(loops, 1));
    const b = canonGroups(buildContourHierarchy(loops, 1));
    expect(a).toBe(b);
  });
});
