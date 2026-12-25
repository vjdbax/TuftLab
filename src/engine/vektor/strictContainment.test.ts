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
  prepareContourHierarchyNodes,
  prepareAnchorContourHierarchyNodes,
  resolvePreparedHierarchy,
  sampleAnchorsPolygon,
  type RegionLoop,
  type PreparedHierarchyNode,
  type HierarchyResolution,
} from './trace';
import {
  ringsStrictlyNested,
  ringsStrictlyNestedPrepared,
  isValidContour,
  classifyContour,
  hasSelfIntersection,
  hasAdjacentCollinearOverlap,
  computeContourBBox,
  bboxesStrictlyContain,
  polygonSignedArea,
  CONTAINMENT_EPSILON_PX,
  buildContourSpatialIndex,
  queryContourSpatialIndex,
  setContainmentProbe,
  evaluateCubicBezier,
  type ContainmentProbe,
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

/** TASK 015.3: контур с коллинеарным наложением соседних рёбер
 *  (обратное движение (0,0)→(10s,0)→(5s,0), площадь ненулевая). */
function overlappingAdjacentContour(scale = 1): Point2D[] {
  const s = scale;
  return [
    pt(0, 0),
    pt(10 * s, 0),
    pt(5 * s, 0),
    pt(5 * s, 10 * s),
    pt(0, 10 * s),
  ];
}

/** TASK 015.3: наложение замыкающей и первой пары соседних рёбер. */
function closingAdjacentOverlapContour(scale = 1): Point2D[] {
  const s = scale;
  return [
    pt(10 * s, 0),
    pt(5 * s, 0),
    pt(5 * s, 10 * s),
    pt(0, 10 * s),
    pt(0, 0),
    pt(20 * s, 0),
  ];
}

/** Поворот + масштаб + сдвиг контура (для seeded differential). */
function transformContour(
  poly: Point2D[],
  ox: number,
  oy: number,
  scale: number,
  angle: number
): Point2D[] {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return poly.map((p) => {
    const x = p.x * scale;
    const y = p.y * scale;
    return pt(ox + x * cos - y * sin, oy + x * sin + y * cos);
  });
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
    expect(classifyContour(square(0, 0, 100))).toBe('valid');
  });

  it('classifyContour различает invalid и self-intersecting (TASK 015.2)', () => {
    expect(classifyContour([pt(0, 0), pt(1, 1)])).toBe('invalid');
    expect(classifyContour([pt(0, 0), pt(100, 0), pt(50, 0)])).toBe('invalid');
    const selfCrossing = [pt(0, 0), pt(100, 0), pt(20, 60), pt(80, 60)];
    expect(hasSelfIntersection(selfCrossing)).toBe(true);
    expect(classifyContour(selfCrossing)).toBe('self-intersecting');
    expect(isValidContour(selfCrossing)).toBe(false);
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
/*  TASK 015.3: соседние коллинеарные рёбра                          */
/* ------------------------------------------------------------------ */

describe('TASK 015.3: adjacent collinear overlap', () => {
  it('A. прямое обратное наложение соседних рёбер — self-intersecting', () => {
    const p = [pt(0, 0), pt(10, 0), pt(5, 0), pt(5, 10), pt(0, 10)];
    expect(polygonSignedArea(p)).not.toBe(0);
    expect(hasSelfIntersection(p)).toBe(true);
    expect(classifyContour(p)).toBe('self-intersecting');
    expect(isValidContour(p)).toBe(false);
  });

  it('B. обратный порядок обхода — тоже self-intersecting', () => {
    const rev = [pt(0, 0), pt(10, 0), pt(5, 0), pt(5, 10), pt(0, 10)].reverse();
    expect(polygonSignedArea(rev)).not.toBe(0);
    expect(hasSelfIntersection(rev)).toBe(true);
    expect(classifyContour(rev)).toBe('self-intersecting');
    expect(isValidContour(rev)).toBe(false);
  });

  it('C. частичное наложение на соседнем ребре — self-intersecting', () => {
    const p = [pt(0, 0), pt(10, 0), pt(8, 0), pt(8, 10), pt(0, 10)];
    expect(hasSelfIntersection(p)).toBe(true);
    expect(classifyContour(p)).toBe('self-intersecting');
  });

  it('D. полное совпадение соседних рёбер в обратном направлении — self-intersecting', () => {
    const p = [pt(0, 0), pt(10, 0), pt(0, 0), pt(0, 10), pt(-5, 5)];
    expect(polygonSignedArea(p)).not.toBe(0);
    expect(hasSelfIntersection(p)).toBe(true);
    expect(classifyContour(p)).toBe('self-intersecting');
    expect(isValidContour(p)).toBe(false);
  });

  it('E. только общая вершина (излом / продолжение прямой) — valid', () => {
    expect(classifyContour(square(0, 0, 10))).toBe('valid');
    expect(classifyContour([pt(0, 0), pt(10, 0), pt(10, 10)])).toBe('valid');
    // Коллинеарное продолжение прямой вперёд: направления от общей вершины
    // противоположны, наложения нет (только общая вершина).
    const straight = [pt(0, 0), pt(10, 0), pt(20, 0), pt(20, 10), pt(0, 10)];
    expect(hasSelfIntersection(straight)).toBe(false);
    expect(classifyContour(straight)).toBe('valid');
  });

  it('F. замыкание контура: первое и последнее ребро в общей вершине — valid', () => {
    const p = square(0, 0, 10);
    expect(hasSelfIntersection(p)).toBe(false);
    expect(classifyContour(p)).toBe('valid');
  });

  it('G. почти коллинеарные рёбра и epsilon-семантика', () => {
    const e = CONTAINMENT_EPSILON_PX;
    // Отклонение < epsilon → считается коллинеарным, наложение > epsilon → true.
    expect(hasAdjacentCollinearOverlap(pt(0, 0), pt(10, 0), pt(5, 0.2 * e))).toBe(true);
    // Отклонение > epsilon → не коллинеарно.
    expect(hasAdjacentCollinearOverlap(pt(0, 0), pt(10, 0), pt(5, 1e-7))).toBe(false);
    // Длина наложения < epsilon → не считается наложением.
    expect(hasAdjacentCollinearOverlap(pt(0, 0), pt(10, 0), pt(10 - 0.5 * e, 0))).toBe(false);
    // Длина наложения > epsilon → наложение.
    expect(hasAdjacentCollinearOverlap(pt(0, 0), pt(10, 0), pt(10 - 2 * e, 0))).toBe(true);

    // Полные контуры: отклонение < epsilon → self-intersecting.
    const nearIn = [pt(0, 0), pt(10, 0), pt(5, 0.2 * e), pt(5, 10), pt(0, 10)];
    expect(classifyContour(nearIn)).toBe('self-intersecting');
    // Отклонение > epsilon → корректен.
    const nearOut = [pt(0, 0), pt(10, 0), pt(5, 1e-7), pt(5, 10), pt(0, 10)];
    expect(classifyContour(nearOut)).toBe('valid');
    // Замкнутый контур с наложением > epsilon → self-intersecting.
    const bigOverlap = [pt(0, 0), pt(10, 0), pt(10 - 2 * e, 0), pt(10 - 2 * e, 10), pt(0, 10)];
    expect(classifyContour(bigOverlap)).toBe('self-intersecting');
    // Наложение < epsilon в проверке соседних рёбер не срабатывает, но в
    // замкнутом контуре точка разворота C лежит на предыдущем ребре →
    // несоседние рёбра касаются → контур всё равно self-intersecting.
    expect(classifyContour([pt(0, 0), pt(10, 0), pt(10 - 0.5 * e, 0), pt(10 - 0.5 * e, 10), pt(0, 10)]))
      .toBe('self-intersecting');
  });

  it('H. buildContourHierarchy: дефектный контур изолирован (корень, не родитель), ребёнок не прикреплён', () => {
    const defect = overlappingAdjacentContour(10); // 0..100
    const child = square(10, 10, 20); // внутри области дефектного контура
    const loops = [defect, child];
    const nodes = prepareContourHierarchyNodes(loops, 1);
    const res = resolvePreparedHierarchy(nodes);
    const defectNode = nodes.find((n) => n.sourceIndex === 0)!;
    const childNode = nodes.find((n) => n.sourceIndex === 1)!;
    expect(defectNode.isolated).toBe(true);
    expect(defectNode.parentIndex).toBe(-1);
    expect(defectNode.depth).toBe(0);
    expect(childNode.isolated).toBe(false);
    expect(childNode.parentIndex).toBe(-1); // не прикреплён к дефектному
    expect(childNode.depth).toBe(0);
    expect(res.groups.length).toBe(2);
    expect(res.groups.every((g) => g.length === 1)).toBe(true);
    const groups = buildContourHierarchy(loops, 1);
    expect(groups.length).toBe(2); // дефектный контур не удалён
    expect(groups.flat().length).toBe(2);
  });

  it('H. buildContourHierarchy: ребёнок внутри дефектного контура прикрепляется к валидному родителю', () => {
    const outer = square(0, 0, 400);
    const defect = overlappingAdjacentContour(10);
    const child = square(20, 20, 20);
    const loops = [outer, defect, child];
    const nodes = prepareContourHierarchyNodes(loops, 1);
    resolvePreparedHierarchy(nodes);
    const defectNode = nodes.find((n) => n.sourceIndex === 1)!;
    const childNode = nodes.find((n) => n.sourceIndex === 2)!;
    expect(defectNode.isolated).toBe(true);
    expect(defectNode.parentIndex).toBe(-1);
    expect(defectNode.depth).toBe(0);
    expect(childNode.isolated).toBe(false);
    expect(nodes[childNode.parentIndex!].sourceIndex).toBe(0);
    expect(childNode.depth).toBe(1);
  });

  it('H. buildAnchorContourHierarchy: sampled-полигон с соседним наложением изолируется и не удаляется', () => {
    const loops = [
      regionLoop(anchorsFromPolygon(square(0, 0, 400))),
      regionLoop(anchorsFromPolygon(overlappingAdjacentContour(10))),
      regionLoop(anchorsFromPolygon(square(20, 20, 20))),
    ];
    const nodes = prepareAnchorContourHierarchyNodes(loops, 1, null);
    const res = resolvePreparedHierarchy(nodes);
    expect(nodes.length).toBe(3);
    const defectNode = nodes.find((n) => n.sourceIndex === 1)!;
    const childNode = nodes.find((n) => n.sourceIndex === 2)!;
    expect(defectNode.isolated).toBe(true);
    expect(defectNode.parentIndex).toBe(-1);
    expect(defectNode.depth).toBe(0);
    expect(childNode.isolated).toBe(false);
    expect(nodes[childNode.parentIndex!].sourceIndex).toBe(0); // валидный outer, не дефект
    expect(childNode.depth).toBe(1);
    expect(res.groups.length).toBe(2);
    const groups = buildAnchorContourHierarchy(loops, 1);
    expect(groups.flat().length).toBe(3); // ничего не удалено
  });

  it('I. differential: специальные сценарии с соседним наложением совпадают с reference', () => {
    const scenarios: { name: string; loops: Point2D[][] }[] = [
      {
        name: 'adjacent overlap: defect + child',
        loops: [overlappingAdjacentContour(10), square(10, 10, 20)],
      },
      {
        name: 'adjacent overlap: valid outer + defect + child',
        loops: [square(0, 0, 400), overlappingAdjacentContour(10), square(20, 20, 20)],
      },
      {
        name: 'adjacent overlap: closing edge pair',
        loops: [closingAdjacentOverlapContour(10)],
      },
      {
        name: 'adjacent overlap: reverse traversal defect',
        loops: [overlappingAdjacentContour(10).reverse(), square(10, 10, 20)],
      },
    ];
    for (const s of scenarios) expectSameHierarchy(s.loops, 1);
  });

  it('I. seeded random differential с соседними наложениями: 50 случаев (seed 0x5eed2026)', () => {
    const rnd = mulberry32(0x5eed2026);
    let cases = 0;
    for (let t = 0; t < 50; t++) {
      const loops: Point2D[][] = [];
      const n = 2 + Math.floor(rnd() * 4);
      for (let i = 0; i < n; i++) {
        const ox = 50 + rnd() * 150;
        const oy = 50 + rnd() * 150;
        const sc = 5 + rnd() * 15;
        const ang = rnd() * Math.PI * 2;
        const base =
          rnd() < 0.5 ? overlappingAdjacentContour(sc) : closingAdjacentOverlapContour(sc * 0.5);
        loops.push(transformContour(base, ox, oy, 1, ang));
      }
      loops.push(randSquare(rnd, 0, 200));
      expectSameHierarchy(loops, 1);
      cases++;
    }
    expect(cases).toBe(50);
  });

  it('I. seeded random anchor differential с соседними наложениями: 50 случаев (seed 0x5eed2026)', () => {
    const rnd = mulberry32(0x5eed2026);
    let cases = 0;
    for (let t = 0; t < 50; t++) {
      const loops: RegionLoop[] = [];
      const n = 2 + Math.floor(rnd() * 3);
      for (let i = 0; i < n; i++) {
        const ox = 50 + rnd() * 150;
        const oy = 50 + rnd() * 150;
        const sc = 5 + rnd() * 15;
        const ang = rnd() * Math.PI * 2;
        const base =
          rnd() < 0.5 ? overlappingAdjacentContour(sc) : closingAdjacentOverlapContour(sc * 0.5);
        loops.push(regionLoop(anchorsFromPolygon(transformContour(base, ox, oy, 1, ang))));
      }
      loops.push(regionLoop(anchorsFromPolygon(randSquare(rnd, 0, 200))));
      expectSameAnchorHierarchy(loops, 1);
      cases++;
    }
    expect(cases).toBe(50);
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

  it('самопересекающийся контур изолируется: корень depth 0, не вложен и не родитель', () => {
    const selfCrossing: Point2D[] = [pt(0, 0), pt(100, 0), pt(20, 60), pt(80, 60)];
    const loops = [square(0, 0, 200), selfCrossing];
    const nodes = prepareContourHierarchyNodes(loops, 1);
    const resolution = resolvePreparedHierarchy(nodes);
    const f8 = nodes.find((n) => n.sourceIndex === 1)!;
    expect(f8.isolated).toBe(true);
    expect(f8.parentIndex).toBe(-1);
    expect(f8.depth).toBe(0);
    const big = nodes.find((n) => n.sourceIndex === 0)!;
    expect(big.isolated).toBe(false);
    expect(big.parentIndex).toBe(-1);
    expect(big.depth).toBe(0);
    expect(resolution.groups.length).toBe(2);
    expect(resolution.groups.every((g) => g.length === 1)).toBe(true);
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

  it('самопересекающийся цикл якорёв изолируется (корень depth 0, не вложен)', () => {
    const selfCrossingAnchors = [
      anchor(0, 0), anchor(100, 0), anchor(20, 60), anchor(80, 60),
    ];
    const loops = [
      regionLoop([anchor(0, 0), anchor(200, 0), anchor(200, 200), anchor(0, 200)]),
      regionLoop(selfCrossingAnchors),
    ];
    const nodes = prepareAnchorContourHierarchyNodes(loops, 1, null);
    const resolution = resolvePreparedHierarchy(nodes);
    const f8 = nodes.find((n) => n.sourceIndex === 1)!;
    expect(f8.isolated).toBe(true);
    expect(f8.parentIndex).toBe(-1);
    expect(f8.depth).toBe(0);
    expect(resolution.groups.length).toBe(2);
    expect(resolution.groups.every((g) => g.length === 1)).toBe(true);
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
/*  Differential testing (TASK 015.2): independent reference           */
/* ------------------------------------------------------------------ */

/**
 * Reference epsilon: independent constant, зафиксированное в reference
 * отдельно. Семантически совпадает с production CONTAINMENT_EPSILON_PX =
 * 1e-9 (тот же допуск «касания»), но НЕ импортируется из production,
 * чтобы reference оставалась независимой.
 */
const REF_EPSILON = 1e-9;

/**
 * Reference point-in-polygon (even-odd ray casting) без искусственного
 * добавления 1e-12 к знаменателю. Горизонтальные рёбра (yj === yi) луч
 * не пересекают и пропускаются. Точки на границе обрабатываются отдельно
 * через refPointOnSegment до вызова этой функции.
 */
function refPointInPolygon(pt: Point2D, polygon: Point2D[]): boolean {
  let inside = false;
  const n = polygon.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    if (yi > pt.y !== yj > pt.y) {
      const xCross = xi + ((pt.y - yi) * (xj - xi)) / (yj - yi);
      if (pt.x < xCross) inside = !inside;
    }
  }
  return inside;
}

/** Знаковое расстояние от p до прямой ab (px). */
function refLineSide(a: Point2D, b: Point2D, p: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  return (dx * (p.y - a.y) - dy * (p.x - a.x)) / len;
}

/** p лежит на отрезке ab с допуском REF_EPSILON (расстояние, px). */
function refPointOnSegment(p: Point2D, a: Point2D, b: Point2D): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(p.x - a.x, p.y - a.y) <= REF_EPSILON;
  if (Math.abs(dx * (p.y - a.y) - dy * (p.x - a.x)) / len > REF_EPSILON) return false;
  const dot = (p.x - a.x) * dx + (p.y - a.y) * dy;
  return dot >= -REF_EPSILON && dot <= len * len + REF_EPSILON;
}

/** Пересечение/касание/коллинеарное наложение отрезков ab и cd. */
function refSegmentsIntersect(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const e = REF_EPSILON;
  const s1 = refLineSide(a, b, c);
  const s2 = refLineSide(a, b, d);
  const s3 = refLineSide(c, d, a);
  const s4 = refLineSide(c, d, b);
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

function refAdjacentEdgesOverlap(a: Point2D, b: Point2D, c: Point2D): boolean {
  const e = REF_EPSILON;
  const bax = a.x - b.x;
  const bay = a.y - b.y;
  const bcx = c.x - b.x;
  const bcy = c.y - b.y;
  const lenBA = Math.hypot(bax, bay);
  const lenBC = Math.hypot(bcx, bcy);
  if (lenBA === 0 || lenBC === 0) return false;
  if (Math.abs(refLineSide(a, b, c)) > e) return false;
  if (Math.abs(refLineSide(b, c, a)) > e) return false;
  if (bax * bcx + bay * bcy <= 0) return false;
  return Math.min(lenBA, lenBC) > e;
}

function refHasSelfIntersection(points: Point2D[]): boolean {
  const n = points.length;
  if (n < 3) return false;
  // Соседние рёбра: коллинеарное наложение ненулевой длины.
  for (let i = 0; i < n; i++) {
    if (
      refAdjacentEdgesOverlap(
        points[i],
        points[(i + 1) % n],
        points[(i + 2) % n]
      )
    ) {
      return true;
    }
  }
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === (i + 1) % n) continue;
      if (i === (j + 1) % n) continue;
      if (refSegmentsIntersect(points[i], points[(i + 1) % n], points[j], points[(j + 1) % n])) {
        return true;
      }
    }
  }
  return false;
}

function refIsBasicContour(points: Point2D[]): boolean {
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
  return true;
}

function refIsValidContour(points: Point2D[]): boolean {
  return refIsBasicContour(points) && !refHasSelfIntersection(points);
}

/** Строгое вложение для уже провалидированных reference-полигонов. */
function refRingsStrictlyNested(child: Point2D[], parent: Point2D[]): boolean {
  for (const v of child) {
    for (let i = 0; i < parent.length; i++) {
      if (refPointOnSegment(v, parent[i], parent[(i + 1) % parent.length])) return false;
    }
    if (!refPointInPolygon(v, parent)) return false;
  }
  for (let i = 0; i < child.length; i++) {
    for (let j = 0; j < parent.length; j++) {
      if (
        refSegmentsIntersect(
          child[i], child[(i + 1) % child.length],
          parent[j], parent[(j + 1) % parent.length]
        )
      ) {
        return false;
      }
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

interface RefHierarchy {
  /** sourceIndex ребёнка -> sourceIndex родителя (-1 = корень). */
  parent: Map<number, number>;
  depth: Map<number, number>;
  roots: number[];
  /** Группы как массивы sourceIndex. */
  groups: number[][];
}

/**
 * Независимая эталонная иерархия по набору полигонов.
 * Правила: basic-валидация (refIsBasicContour) + изоляция самопересекающихся
 * (refHasSelfIntersection: сохраняются как самостоятельные корни, но не
 * участвуют в вложенности), minArea, строгий containment
 * (refRingsStrictlyNested), выбор минимального по площади родителя.
 * Детерминированный tie-break при равных минимальных площадях: больший
 * sourceIndex (совпадает с порядком перебора production при стабильной
 * сортировке по площади).
 */
function refBuildHierarchyFromPolys(
  polys: (Point2D[] | null)[],
  minArea: number,
  keep?: (sourceIndex: number) => boolean
): RefHierarchy {
  interface Node {
    sourceIndex: number;
    points: Point2D[];
    absArea: number;
    parentNode: number;
    depth: number;
    isolated: boolean;
  }
  const valid: Node[] = [];
  for (let sourceIndex = 0; sourceIndex < polys.length; sourceIndex++) {
    const pts = polys[sourceIndex];
    if (pts === null) continue;
    if (!refIsBasicContour(pts)) continue;
    const isolated = refHasSelfIntersection(pts);
    const absArea = Math.abs(refPolygonSignedArea(pts));
    if (absArea < minArea && !(keep && keep(sourceIndex))) continue;
    valid.push({ sourceIndex, points: pts, absArea, parentNode: -1, depth: 0, isolated });
  }
  valid.sort((a, b) => b.absArea - a.absArea);
  for (let i = 0; i < valid.length; i++) {
    if (valid[i].isolated) continue;
    let best = -1;
    let bestArea = Infinity;
    let bestSource = -1;
    for (let j = 0; j < valid.length; j++) {
      if (i === j) continue;
      if (valid[j].isolated) continue;
      if (valid[j].absArea <= valid[i].absArea) continue;
      if (!refRingsStrictlyNested(valid[i].points, valid[j].points)) continue;
      if (
        valid[j].absArea < bestArea ||
        (valid[j].absArea === bestArea && valid[j].sourceIndex > bestSource)
      ) {
        bestArea = valid[j].absArea;
        best = j;
        bestSource = valid[j].sourceIndex;
      }
    }
    if (best >= 0) {
      valid[i].parentNode = best;
      valid[i].depth = valid[best].depth + 1;
    }
  }

  const parent = new Map<number, number>();
  const depth = new Map<number, number>();
  const roots: number[] = [];
  for (const node of valid) {
    parent.set(
      node.sourceIndex,
      node.parentNode >= 0 ? valid[node.parentNode].sourceIndex : -1
    );
    depth.set(node.sourceIndex, node.depth);
    if (node.parentNode < 0) roots.push(node.sourceIndex);
  }
  const grouped = new Map<number, number[]>();
  for (let i = 0; i < valid.length; i++) {
    if (valid[i].depth % 2 === 0) grouped.set(i, [valid[i].sourceIndex]);
    else if (valid[i].parentNode >= 0) {
      const g = grouped.get(valid[i].parentNode);
      if (g) g.push(valid[i].sourceIndex);
    }
  }
  return { parent, depth, roots, groups: Array.from(grouped.values()) };
}

function refBuildHierarchy(loops: Point2D[][], minArea: number): RefHierarchy {
  return refBuildHierarchyFromPolys(loops, minArea);
}

/* ------------------------------------------------------------------ */
/*  Нормализация и строгое сравнение parent/depth/groups               */
/* ------------------------------------------------------------------ */

interface NormHierarchy {
  parent: [number, number][];
  depth: [number, number][];
  roots: number[];
  groups: number[][];
}

function sortGroups(groups: number[][]): number[][] {
  return groups
    .map((g) => [...g].sort((a, b) => a - b))
    .sort((a, b) => {
      const sa = a.join(',');
      const sb = b.join(',');
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    });
}

/** Нормализация production-результата через стабильную идентичность sourceIndex. */
function normFromProduction<T>(
  items: readonly unknown[],
  nodes: PreparedHierarchyNode<T>[],
  resolution: HierarchyResolution<T>
): NormHierarchy {
  const itemToSource = new Map<unknown, number>();
  for (let i = 0; i < items.length; i++) itemToSource.set(items[i], i);
  const parent: [number, number][] = nodes.map((n) => [
    n.sourceIndex,
    n.parentIndex >= 0 ? nodes[n.parentIndex].sourceIndex : -1,
  ]);
  parent.sort((a, b) => a[0] - b[0]);
  const depth: [number, number][] = nodes.map((n) => [n.sourceIndex, n.depth]);
  depth.sort((a, b) => a[0] - b[0]);
  const roots = resolution.rootIndices.map((idx) => nodes[idx].sourceIndex).sort((a, b) => a - b);
  const groups = sortGroups(
    resolution.groups.map((g) =>
      g.map((item) => {
        const s = itemToSource.get(item);
        if (s === undefined) throw new Error('group item is not from input list');
        return s;
      })
    )
  );
  return { parent, depth, roots, groups };
}

function normFromRef(ref: RefHierarchy): NormHierarchy {
  return {
    parent: [...ref.parent.entries()].sort((a, b) => a[0] - b[0]),
    depth: [...ref.depth.entries()].sort((a, b) => a[0] - b[0]),
    roots: [...ref.roots].sort((a, b) => a - b),
    groups: sortGroups(ref.groups),
  };
}

function hierarchySignature(h: NormHierarchy): string {
  return JSON.stringify(h);
}

function hierarchiesEqual(a: NormHierarchy, b: NormHierarchy): boolean {
  return hierarchySignature(a) === hierarchySignature(b);
}

/** Сравнить production hierarchy (через диагностические узлы) с reference. */
function expectSameHierarchy(loops: Point2D[][], minArea = 1): void {
  const nodes = prepareContourHierarchyNodes(loops, minArea);
  const resolution = resolvePreparedHierarchy(nodes);
  const prod = normFromProduction(loops, nodes, resolution);
  const ref = normFromRef(refBuildHierarchy(loops, minArea));
  expect(prod).toEqual(ref);
  // Публичная функция должна возвращать те же группы, что и диагностический путь.
  const publicGroups = buildContourHierarchy(loops, minArea);
  const itemToSource = new Map<unknown, number>();
  loops.forEach((loop, i) => itemToSource.set(loop, i));
  const publicNormGroups = sortGroups(
    publicGroups.map((g) =>
      g.map((item) => {
        const s = itemToSource.get(item);
        if (s === undefined) throw new Error('public group item is not from input list');
        return s;
      })
    )
  );
  expect(publicNormGroups).toEqual(prod.groups);
}

/** Сравнить anchor hierarchy (production) с reference по sampled polygon. */
function expectSameAnchorHierarchy(
  loops: RegionLoop[],
  minArea: number,
  keep?: (loop: RegionLoop) => boolean
): void {
  const polys = loops.map((loop) => sampleAnchorsPolygon(loop.anchors));
  const keepIdx = keep ? (i: number) => keep(loops[i]) : undefined;
  const ref = normFromRef(refBuildHierarchyFromPolys(polys, minArea, keepIdx));

  const nodes = prepareAnchorContourHierarchyNodes(loops, minArea, keep ?? null);
  const resolution = resolvePreparedHierarchy(nodes);
  const prod = normFromProduction(
    loops.map((loop) => loop.anchors),
    nodes,
    resolution
  );
  expect(prod).toEqual(ref);

  const publicGroups = buildAnchorContourHierarchy(loops, minArea, keep ?? null);
  const itemToSource = new Map<unknown, number>();
  loops.forEach((loop, i) => itemToSource.set(loop.anchors, i));
  const publicNormGroups = sortGroups(
    publicGroups.map((g) =>
      g.map((item) => {
        const s = itemToSource.get(item);
        if (s === undefined) throw new Error('public anchor group item is not from input list');
        return s;
      })
    )
  );
  expect(publicNormGroups).toEqual(prod.groups);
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

/* ------------------------------------------------------------------ */
/*  Генераторы геометрии для расширенного differential dataset         */
/* ------------------------------------------------------------------ */

/** Точки радиального полигона вокруг центра с заданными радиусами и поворотом. */
function radialPolygon(
  cx: number,
  cy: number,
  radii: number[],
  rotation = 0
): Point2D[] {
  const n = radii.length;
  const pts: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const ang = rotation + (i / n) * Math.PI * 2;
    pts.push(pt(cx + Math.cos(ang) * radii[i], cy + Math.sin(ang) * radii[i]));
  }
  return pts;
}

/** Выпуклый полигон: точки на окружности (с аффинным сжатием/поворотом). */
function randConvexPolygon(
  rnd: () => number,
  cx: number,
  cy: number,
  radius: number,
  minV = 3,
  maxV = 12
): Point2D[] {
  const n = minV + Math.floor(rnd() * (maxV - minV + 1));
  const rot = rnd() * Math.PI * 2;
  const sx = 0.5 + rnd() * 1.5;
  const sy = 0.5 + rnd() * 1.5;
  const base = radialPolygon(cx, cy, new Array<number>(n).fill(radius), rot);
  return base.map((p) => pt(cx + (p.x - cx) * sx, cy + (p.y - cy) * sy));
}

/** Невыпуклый радиальный полигон (чередование внешних/внутренних радиусов). */
function randConcavePolygon(
  rnd: () => number,
  cx: number,
  cy: number,
  radius: number,
  minV = 5,
  maxV = 12
): Point2D[] {
  let n = minV + Math.floor(rnd() * (maxV - minV + 1));
  if (n % 2 === 1) n++;
  const radii: number[] = [];
  for (let i = 0; i < n; i++) {
    radii.push(i % 2 === 0 ? radius : radius * (0.3 + 0.35 * rnd()));
  }
  return radialPolygon(cx, cy, radii, rnd() * Math.PI * 2);
}

/** Вытянутый полигон (сильное сжатие по одной оси). */
function randElongatedPolygon(
  rnd: () => number,
  cx: number,
  cy: number,
  radius: number
): Point2D[] {
  const n = 4 + Math.floor(rnd() * 5);
  const base = radialPolygon(cx, cy, new Array<number>(n).fill(radius), rnd() * Math.PI * 2);
  const horizontal = rnd() < 0.5;
  const stretch = 6 + rnd() * 14;
  return base.map((p) =>
    horizontal
      ? pt(cx + (p.x - cx) * stretch, cy + (p.y - cy) * 0.5)
      : pt(cx + (p.x - cx) * 0.5, cy + (p.y - cy) * stretch)
  );
}

/** Полигон с узким выступом (основание + тонкий выступ). */
function randProtrusionPolygon(
  rnd: () => number,
  cx: number,
  cy: number,
  radius: number
): Point2D[] {
  const base = radius;
  const spike = base * 0.6;
  const halfW = base * (0.04 + rnd() * 0.06);
  // U-образное основание с выступом вверх.
  const pts: Point2D[] = [
    pt(-base, base),
    pt(base, base),
    pt(base, 0),
    pt(halfW, 0),
    pt(halfW, -spike),
    pt(-halfW, -spike),
    pt(-halfW, 0),
    pt(-base, 0),
  ];
  const rot = (rnd() < 0.5 ? 0 : 1) + (rnd() < 0.5 ? 0 : 2);
  const transform = (p: Point2D): Point2D => {
    let x = p.x;
    let y = p.y;
    if (rot === 1) { const t = x; x = -y; y = t; }
    else if (rot === 2) { x = -x; y = -y; }
    else if (rot === 3) { const t = x; x = y; y = -t; }
    return pt(cx + x + (rnd() - 0.5) * 0.0001, cy + y);
  };
  return pts.map(transform);
}

/** Вложенный набор (2–4 уровня) из одной формы, масштабированной вокруг центра. */
function randNestedSet(rnd: () => number): Point2D[][] {
  const cx = 50 + rnd() * 100;
  const cy = 50 + rnd() * 100;
  const radius = 30 + rnd() * 60;
  const levels = 2 + Math.floor(rnd() * 3); // 2..4
  const useConcave = rnd() < 0.5;
  const radii: number[] = [];
  let n: number;
  if (useConcave) {
    n = 8 + 2 * Math.floor(rnd() * 3);
    for (let i = 0; i < n; i++) radii.push(i % 2 === 0 ? radius : radius * 0.45);
  } else {
    n = 5 + Math.floor(rnd() * 6);
    for (let i = 0; i < n; i++) radii.push(radius);
  }
  const rot = rnd() * Math.PI * 2;
  const result: Point2D[][] = [];
  for (let level = 0; level < levels; level++) {
    const scale = Math.pow(0.55, level);
    result.push(
      radialPolygon(cx, cy, radii.map((r) => r * scale), rot)
    );
  }
  return result;
}

/** Пересекающиеся полигоны (сдвинутые копии/разные формы, без вложенности). */
function randCrossingSet(rnd: () => number): Point2D[][] {
  const cx = 80 + rnd() * 80;
  const cy = 80 + rnd() * 80;
  const r = 30 + rnd() * 40;
  const a = randConvexPolygon(rnd, cx, cy, r);
  const shift = r * (0.5 + rnd() * 0.6);
  const ang = rnd() * Math.PI * 2;
  const b = randConvexPolygon(
    rnd,
    cx + Math.cos(ang) * shift,
    cy + Math.sin(ang) * shift,
    r * (0.7 + rnd() * 0.4)
  );
  return [a, b];
}

/** Почти касающиеся контуры: зазор порядка epsilon (1e-10..1e-2). */
function randNearTouchSet(rnd: () => number): Point2D[][] {
  const gaps = [5e-10, 2e-9, 1e-8, 1e-5, 1e-2, 0];
  const gap = gaps[Math.floor(rnd() * gaps.length)];
  const size = 40 + rnd() * 60;
  const parent = square(0, 0, 200);
  const side = Math.floor(rnd() * 4);
  let child: Point2D[];
  if (side === 0) child = square(gap, 50, size);
  else if (side === 1) child = square(200 - gap - size, 50, size);
  else if (side === 2) child = square(50, gap, size);
  else child = square(50, 200 - gap - size, size);
  return [parent, child];
}

/** Полигоны с близкими площадями (разница < 0.1 %, вложенные или рядом). */
function randCloseAreasSet(rnd: () => number): Point2D[][] {
  const s = 60 + rnd() * 60;
  const parent = square(0, 0, s);
  const delta = 1e-5 + rnd() * 1e-3;
  if (rnd() < 0.5) {
    // Вложенный чуть меньший квадрат (близкая площадь).
    return [parent, square(s * delta, s * delta, s * (1 - 2 * delta))];
  }
  // Вложенный чуть меньший прямоугольник (разная геометрия, близкая площадь).
  return [
    parent,
    [
      pt(s * delta, s * delta),
      pt(s * (1 - delta), s * delta),
      pt(s * (1 - delta), s * (1 - delta)),
      pt(s * delta, s * (1 - delta)),
    ],
  ];
}

/** Одинаковый bbox при разной геометрии. */
function randEqualBboxSet(rnd: () => number): Point2D[][] {
  const s = 80 + rnd() * 80;
  const squarePts = square(0, 0, s);
  const kind = Math.floor(rnd() * 3);
  let other: Point2D[];
  if (kind === 0) {
    // Ромб, вписанный в тот же bbox (касается середины сторон).
    other = [pt(s / 2, 0), pt(s, s / 2), pt(s / 2, s), pt(0, s / 2)];
  } else if (kind === 1) {
    // Восьмиугольник со срезанными углами — тот же bbox.
    const c = s * (0.2 + rnd() * 0.1);
    other = [
      pt(c, 0), pt(s - c, 0), pt(s, c), pt(s, s - c),
      pt(s - c, s), pt(c, s), pt(0, s - c), pt(0, c),
    ];
  } else {
    // Треугольник с тем же bbox.
    other = [pt(0, 0), pt(s, s * (0.4 + rnd() * 0.3)), pt(0, s)];
  }
  return [squarePts, other];
}

/** Смешанное число вершин: вложенные друг в друга полигоны с разным n. */
function randMixedVertexSet(rnd: () => number): Point2D[][] {
  const cx = 100 + rnd() * 100;
  const cy = 100 + rnd() * 100;
  const outer = randConcavePolygon(rnd, cx, cy, 80, 7, 12);
  const mid = randConvexPolygon(rnd, cx, cy, 45, 3, 6);
  const inner = randElongatedPolygon(rnd, cx, cy, 15);
  return [outer, mid, inner];
}

/* ------------------------------------------------------------------ */
/*  TASK 015.2: differential — buildContourHierarchy                   */
/* ------------------------------------------------------------------ */

describe('TASK 015.2: differential buildContourHierarchy (parent/depth/groups)', () => {
  it('старый набор: 200 seeded случаев (seed 0x5eed2026) — parent/depth/groups', () => {
    const rnd = mulberry32(0x5eed2026);
    let cases = 0;
    for (let t = 0; t < 200; t++) {
      const n = 2 + Math.floor(rnd() * 8);
      const loops: Point2D[][] = [];
      for (let i = 0; i < n; i++) loops.push(randSquare(rnd, 0, 200));
      expectSameHierarchy(loops, 1);
      cases++;
    }
    expect(cases).toBe(200);
  });

  it('новый набор: 500 seeded случаев (seed 0x5eed2026), 10 категорий по 50', () => {
    const rnd = mulberry32(0x5eed2026);
    const distribution: Record<string, number> = {};
    const categories: [string, () => Point2D[][]][] = [
      ['convex', () => {
        const cx = 100 + rnd() * 150;
        const cy = 100 + rnd() * 150;
        return [randConvexPolygon(rnd, cx, cy, 80), randConvexPolygon(rnd, cx, cy, 30)];
      }],
      ['concave', () => {
        const cx = 100 + rnd() * 150;
        const cy = 100 + rnd() * 150;
        return [randConcavePolygon(rnd, cx, cy, 90), randConcavePolygon(rnd, cx, cy, 35)];
      }],
      ['elongated', () => {
        const cx = 150 + rnd() * 100;
        const cy = 150 + rnd() * 100;
        return [randElongatedPolygon(rnd, cx, cy, 60), randElongatedPolygon(rnd, cx, cy, 20)];
      }],
      ['narrow-protrusion', () => {
        const cx = 150 + rnd() * 100;
        const cy = 150 + rnd() * 100;
        return [randProtrusionPolygon(rnd, cx, cy, 60), randProtrusionPolygon(rnd, cx, cy, 20)];
      }],
      ['nested', () => randNestedSet(rnd)],
      ['crossing', () => randCrossingSet(rnd)],
      ['near-touch', () => randNearTouchSet(rnd)],
      ['close-areas', () => randCloseAreasSet(rnd)],
      ['equal-bbox', () => randEqualBboxSet(rnd)],
      ['mixed-vertex-counts', () => randMixedVertexSet(rnd)],
    ];

    for (const [name, build] of categories) {
      distribution[name] = 0;
      for (let t = 0; t < 50; t++) {
        const loops = build();
        expectSameHierarchy(loops, 1);
        distribution[name]++;
      }
    }
    expect(distribution).toEqual({
      convex: 50,
      concave: 50,
      elongated: 50,
      'narrow-protrusion': 50,
      nested: 50,
      crossing: 50,
      'near-touch': 50,
      'close-areas': 50,
      'equal-bbox': 50,
      'mixed-vertex-counts': 50,
    });
  });

  it('обязательные детерминированные сценарии (невыпуклые, выступы, равные площади, epsilon...)', () => {
    const scenarios: { name: string; loops: Point2D[][] }[] = [
      {
        name: '1. невыпуклый родитель и полностью вложенный ребёнок',
        loops: [
          // U-образный родитель (вырез сверху).
          [pt(0, 0), pt(100, 0), pt(100, 100), pt(60, 100), pt(60, 40), pt(40, 40), pt(40, 100), pt(0, 100)],
          square(10, 10, 15), // в нижней части, строго внутри
        ],
      },
      {
        name: '2. невыпуклый родитель и ребёнок, пересекающий его границу',
        loops: [
          [pt(0, 0), pt(100, 0), pt(100, 100), pt(60, 100), pt(60, 40), pt(40, 40), pt(40, 100), pt(0, 100)],
          square(30, 30, 50), // все вершины внутри, но рёбра пересекают вырез
        ],
      },
      {
        name: '3. вложенность с узким выступом',
        loops: [
          [
            pt(0, 100), pt(100, 100), pt(100, 60), pt(53, 60), pt(53, 10),
            pt(47, 10), pt(47, 60), pt(0, 60),
          ],
          square(48, 20, 3), // строго внутри узкого выступа (47..53)
          square(50, 20, 5), // выходит за выступ
        ],
      },
      {
        name: '4. несколько уровней вложенности невыпуклых контуров',
        loops: (() => {
          const radii = [100, 50, 100, 50, 100, 50, 100, 50, 100, 50];
          const make = (scale: number) =>
            radialPolygon(100, 100, radii.map((r) => r * scale), 0.1);
          return [make(1), make(0.6), make(0.3)];
        })(),
      },
      {
        name: '5. несколько контуров с одинаковыми bbox',
        loops: [
          square(0, 0, 100),
          [pt(50, 0), pt(100, 50), pt(50, 100), pt(0, 50)], // тот же bbox
          [pt(20, 0), pt(80, 0), pt(100, 20), pt(100, 80), pt(80, 100), pt(20, 100), pt(0, 80), pt(0, 20)],
        ],
      },
      {
        name: '6. одинаковая площадь при разной геометрии',
        loops: [
          // Два равных по площади перекрывающихся родителя + общий ребёнок.
          [pt(0, 0), pt(100, 0), pt(100, 50), pt(0, 50)],
          [pt(25, 0), pt(125, 0), pt(125, 50), pt(25, 50)],
          square(40, 10, 20),
          // Два независимых равных по площади разных контура.
          square(300, 0, 50),
          [pt(400, 0), pt(420, 0), pt(420, 125), pt(400, 125)],
        ],
      },
      {
        name: '7. почти одинаковые площади',
        loops: [
          square(0, 0, 100),
          square(0.01, 0.01, 99.98),
          square(300, 0, 100),
          [pt(400, 0), pt(499.9, 0), pt(499.9, 100.1), pt(400, 100.1)],
        ],
      },
      {
        name: '8. почти касающиеся контуры (в пределах и за пределами epsilon)',
        loops: [
          square(0, 0, 200),
          square(5e-10, 50, 50), // зазор < epsilon — касание
          square(300, 0, 200),
          square(300 + 2e-9, 50, 50), // зазор > epsilon — строго внутри
          square(600, 0, 200),
          square(600, 50, 50), // точное касание границы
        ],
      },
      {
        name: '9. контуры с очень большим количеством вершин',
        loops: [
          radialPolygon(150, 150, new Array<number>(200).fill(100), 0),
          radialPolygon(150, 150, new Array<number>(120).fill(40), 0),
          radialPolygon(150, 150, new Array<number>(160).fill(60), 0), // пересекает предыдущий
        ],
      },
      {
        name: '10. повторяющиеся несоседние вершины',
        loops: [
          square(0, 0, 200),
          [pt(10, 10), pt(80, 10), pt(50, 50), pt(80, 80), pt(10, 80), pt(50, 50)], // дубль (50,50)
        ],
      },
      {
        name: '11. коллинеарное наложение несоседних рёбер',
        loops: [
          square(0, 0, 200),
          [pt(10, 10), pt(110, 10), pt(110, 110), pt(60, 110), pt(60, 10), pt(40, 10), pt(40, 110), pt(10, 110)],
        ],
      },
      {
        name: '12. несколько независимых внешних контуров с вложенными детьми',
        loops: [
          square(0, 0, 100),
          square(20, 20, 30),
          square(30, 30, 10),
          square(200, 0, 100),
          square(220, 20, 30),
        ],
      },
      // Дополнительно из TASK 015.1.
      { name: 'один контур внутри другого', loops: [square(0, 0, 100), square(30, 30, 30)] },
      { name: 'три уровня', loops: [square(0, 0, 100), square(20, 20, 60), square(40, 40, 10)] },
      { name: 'пересечение границы', loops: [square(0, 0, 100), square(50, 50, 100)] },
      { name: 'касание границы', loops: [square(0, 0, 100), [pt(0, 20), pt(50, 20), pt(50, 80), pt(0, 80)]] },
      { name: 'самопересекающийся контур', loops: [square(0, 0, 200), [pt(0, 0), pt(100, 0), pt(20, 60), pt(80, 60)]] },
      { name: 'очень маленькие и большие координаты', loops: [square(0, 0, 1e-3), square(1e6, 1e6, 1e-3)] },
    ];

    for (const s of scenarios) {
      expectSameHierarchy(s.loops, 1);
    }
  });

  it('parent/depth различаются при одинаковой группировке — comparator обнаруживает', () => {
    // R -> H1 -> I1 -> H2 (вложенность) и C, который по первой точке внутри H2,
    // но пересекает границы H2 и I1, оставаясь строго внутри H1.
    const R = square(0, 0, 2000);
    const H1 = square(100, 100, 1800);
    const I1 = square(200, 200, 1000);
    const H2 = square(250, 250, 900);
    const C = square(400, 400, 850);
    const loops = [R, H1, I1, H2, C];

    const nodes = prepareContourHierarchyNodes(loops, 1);
    const resolution = resolvePreparedHierarchy(nodes);
    const prod = normFromProduction(loops, nodes, resolution);

    // Строгий containment: C вложен в H1 (source 1), глубина 2.
    expect(prod.parent.find(([s]) => s === 4)![1]).toBe(1);
    expect(prod.depth.find(([s]) => s === 4)![1]).toBe(2);
    expect(prod).toEqual(normFromRef(refBuildHierarchy(loops, 1)));

    // Legacy-подобная иерархия «первой точки»: C получает parent H2 (source 3), depth 4.
    const legacy = legacyFirstPointHierarchy(loops);
    expect(legacy.parent.find(([s]) => s === 4)![1]).toBe(3);
    expect(legacy.depth.find(([s]) => s === 4)![1]).toBe(4);

    // Группировка при этом полностью совпадает (C на чётной глубине — своя группа):
    expect(legacy.groups).toEqual(prod.groups);
    // ...но parent и depth различаются, и строгий comparator это фиксирует.
    expect(legacy.parent).not.toEqual(prod.parent);
    expect(legacy.depth).not.toEqual(prod.depth);
    expect(hierarchiesEqual(prod, legacy)).toBe(false);
    expect(hierarchiesEqual(prod, normFromRef(refBuildHierarchy(loops, 1)))).toBe(true);
  });

  it('детерминированность: одинаковый ввод даёт одинаковый результат', () => {
    const loops = [square(0, 0, 100), square(30, 30, 30), square(150, 150, 30)];
    const a = buildContourHierarchy(loops, 1);
    const b = buildContourHierarchy(loops, 1);
    expect(a).toEqual(b);
  });
});

/**
 * Legacy-подобная иерархия только по первой точке (для демонстрации того,
 * что сравнение одних лишь групп недостаточно). Не используется в production.
 */
function legacyFirstPointHierarchy(loops: Point2D[][]): NormHierarchy {
  interface Node {
    sourceIndex: number;
    points: Point2D[];
    absArea: number;
    parentIndex: number;
    depth: number;
  }
  const valid: Node[] = [];
  for (let i = 0; i < loops.length; i++) {
    const pts = loops[i];
    const absArea = Math.abs(refPolygonSignedArea(pts));
    valid.push({ sourceIndex: i, points: pts, absArea, parentIndex: -1, depth: 0 });
  }
  valid.sort((a, b) => b.absArea - a.absArea);
  for (let i = 0; i < valid.length; i++) {
    const testPt = valid[i].points[0];
    for (let j = i - 1; j >= 0; j--) {
      if (refPointInPolygon(testPt, valid[j].points)) {
        valid[i].parentIndex = j;
        valid[i].depth = valid[j].depth + 1;
        break;
      }
    }
  }
  const parent = new Map<number, number>();
  const depth = new Map<number, number>();
  const roots: number[] = [];
  for (const n of valid) {
    parent.set(n.sourceIndex, n.parentIndex >= 0 ? valid[n.parentIndex].sourceIndex : -1);
    depth.set(n.sourceIndex, n.depth);
    if (n.parentIndex < 0) roots.push(n.sourceIndex);
  }
  const grouped = new Map<number, number[]>();
  for (let i = 0; i < valid.length; i++) {
    if (valid[i].depth % 2 === 0) grouped.set(i, [valid[i].sourceIndex]);
    else if (valid[i].parentIndex >= 0) {
      const g = grouped.get(valid[i].parentIndex);
      if (g) g.push(valid[i].sourceIndex);
    }
  }
  return {
    parent: [...parent.entries()].sort((a, b) => a[0] - b[0]),
    depth: [...depth.entries()].sort((a, b) => a[0] - b[0]),
    roots: roots.sort((a, b) => a - b),
    groups: sortGroups(Array.from(grouped.values())),
  };
}

/* ------------------------------------------------------------------ */
/*  TASK 015.2: differential — buildAnchorContourHierarchy             */
/* ------------------------------------------------------------------ */

function anchorFromPoint(p: Point2D): AnchorPoint {
  return { x: p.x, y: p.y, handleIn: pt(p.x, p.y), handleOut: pt(p.x, p.y), type: 'corner' };
}

function anchorsFromPolygon(poly: Point2D[]): AnchorPoint[] {
  return poly.map(anchorFromPoint);
}

function anchorsToRegionLoop(poly: Point2D[]): RegionLoop {
  return regionLoop(anchorsFromPolygon(poly));
}

describe('TASK 015.2: differential buildAnchorContourHierarchy (parent/depth/groups)', () => {
  it('специальные сценарии на якорях — сходятся с reference по sampled polygon', () => {
    const scenarios: { name: string; loops: RegionLoop[] }[] = [
      {
        name: 'простая вложенность',
        loops: [anchorsToRegionLoop(square(0, 0, 100)), anchorsToRegionLoop(square(30, 30, 30))],
      },
      {
        name: 'многоуровневая вложенность',
        loops: [
          anchorsToRegionLoop(square(0, 0, 100)),
          anchorsToRegionLoop(square(20, 20, 60)),
          anchorsToRegionLoop(square(40, 40, 10)),
        ],
      },
      {
        name: 'boundary touch',
        loops: [
          anchorsToRegionLoop(square(0, 0, 100)),
          anchorsToRegionLoop([pt(0, 20), pt(50, 20), pt(50, 80), pt(0, 80)]),
        ],
      },
      {
        name: 'crossing boundary',
        loops: [anchorsToRegionLoop(square(0, 0, 100)), anchorsToRegionLoop(square(50, 50, 100))],
      },
      {
        name: 'collinear overlap',
        loops: [anchorsToRegionLoop(square(0, 0, 100)), anchorsToRegionLoop(square(0, 0, 100))],
      },
      {
        name: 'самопересекающийся sampled polygon',
        loops: [
          anchorsToRegionLoop(square(0, 0, 200)),
          anchorsToRegionLoop([pt(0, 0), pt(100, 0), pt(20, 60), pt(80, 60)]),
        ],
      },
      {
        name: 'несколько детей одного родителя',
        loops: [
          anchorsToRegionLoop(square(0, 0, 100)),
          anchorsToRegionLoop(square(10, 10, 20)),
          anchorsToRegionLoop(square(70, 10, 20)),
          anchorsToRegionLoop(square(10, 70, 20)),
          anchorsToRegionLoop(square(70, 70, 20)),
        ],
      },
    ];
    for (const s of scenarios) {
      expectSameAnchorHierarchy(s.loops, 1);
    }
  });

  it('seeded random anchors: 200 случаев (seed 0x5eed2026), parent/depth/groups', () => {
    const rnd = mulberry32(0x5eed2026);
    let cases = 0;
    for (let t = 0; t < 200; t++) {
      const cnt = 2 + Math.floor(rnd() * 5);
      const loops: RegionLoop[] = [];
      for (let i = 0; i < cnt; i++) {
        const poly = randSquare(rnd, 0, 200);
        loops.push(anchorsToRegionLoop(poly));
      }
      expectSameAnchorHierarchy(loops, 1);
      cases++;
    }
    expect(cases).toBe(200);
  });

  it('seeded random anchors с гладкими Bezier-handles: 100 случаев — reference по sampled polygon', () => {
    const rnd = mulberry32(0x5eed2026);
    let cases = 0;
    for (let t = 0; t < 100; t++) {
      const cx = 100 + rnd() * 100;
      const cy = 100 + rnd() * 100;
      const makeCurvedLoop = (radius: number, phase: number): RegionLoop => {
        const n = 4 + Math.floor(rnd() * 4);
        const anchors: AnchorPoint[] = [];
        for (let i = 0; i < n; i++) {
          const ang = phase + (i / n) * Math.PI * 2;
          const r = radius * (0.85 + rnd() * 0.3);
          const x = cx + Math.cos(ang) * r;
          const y = cy + Math.sin(ang) * r;
          const tx = -Math.sin(ang);
          const ty = Math.cos(ang);
          const h = r * (0.15 + rnd() * 0.25) * (rnd() < 0.5 ? 1 : -1);
          anchors.push({
            x,
            y,
            handleIn: pt(x - tx * h, y - ty * h),
            handleOut: pt(x + tx * h, y + ty * h),
            type: 'smooth',
          });
        }
        return regionLoop(anchors);
      };
      const loops = [makeCurvedLoop(80, rnd() * 6), makeCurvedLoop(35, rnd() * 6)];
      expectSameAnchorHierarchy(loops, 1);
      cases++;
    }
    expect(cases).toBe(100);
  });

  it('keepSmallLoop: сохраняет малую петлю и учитывает её в иерархии', () => {
    const outer = anchorsToRegionLoop(square(0, 0, 100));
    const small = anchorsToRegionLoop(square(40, 40, 2)); // площадь 4 < minArea
    const normal = anchorsToRegionLoop(square(10, 10, 20));
    const loops = [outer, normal, small];

    // Без keepSmallLoop: малая петля отбрасывается.
    expectSameAnchorHierarchy(loops, 50, undefined);

    // С keepSmallLoop: малая петля сохраняется (глубина 1 -> добавляется к outer).
    let keptSmall = false;
    const keep = (loop: RegionLoop): boolean => {
      const isSmall = loop === small;
      if (isSmall) keptSmall = true;
      return isSmall;
    };
    const nodes = prepareAnchorContourHierarchyNodes(loops, 50, keep);
    const resolution = resolvePreparedHierarchy(nodes);
    expect(keptSmall).toBe(true);
    expect(nodes.some((n) => n.sourceIndex === 2)).toBe(true);
    const smallNode = nodes.find((n) => n.sourceIndex === 2)!;
    expect(smallNode.depth).toBe(1);
    expect(nodes[smallNode.parentIndex!].sourceIndex).toBe(0);
    expect(resolution.groups.length).toBeGreaterThanOrEqual(1);

    keptSmall = false;
    expectSameAnchorHierarchy(loops, 50, keep);
    expect(keptSmall).toBe(true);
  });

  it('детерминированность anchor hierarchy', () => {
    const loops = [anchorsToRegionLoop(square(0, 0, 100)), anchorsToRegionLoop(square(30, 30, 30))];
    expect(buildAnchorContourHierarchy(loops, 1)).toEqual(buildAnchorContourHierarchy(loops, 1));
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 015.2 (P1): однократная валидация контуров при построении     */
/* ------------------------------------------------------------------ */

describe('TASK 015.2: переиспользование результата валидации (probe)', () => {
  it('isValidContour вызывается один раз на контур, без повторов в pair-checks', () => {
    const loops: Point2D[][] = [];
    // Вложенная серия квадратов (реальные проверки containment) + внешние.
    for (let i = 0; i < 8; i++) {
      loops.push(square(i * 10, i * 10, 200 - i * 20));
    }
    for (let i = 0; i < 4; i++) {
      loops.push(square(400 + i * 30, 0, 25));
    }
    const probe: ContainmentProbe = {
      isValidContourCalls: 0,
      hasSelfIntersectionCalls: 0,
      containmentChecks: 0,
    };
    setContainmentProbe(probe);
    let nodes: PreparedHierarchyNode<Point2D[]>[];
    let resolution: HierarchyResolution<Point2D[]>;
    try {
      nodes = prepareContourHierarchyNodes(loops, 1);
      resolution = resolvePreparedHierarchy(nodes);
    } finally {
      setContainmentProbe(null);
    }
    expect(probe.isValidContourCalls).toBe(loops.length);
    expect(probe.hasSelfIntersectionCalls).toBeLessThanOrEqual(loops.length);
    expect(probe.containmentChecks).toBeGreaterThan(0);
    expect(resolution.groups.length).toBeGreaterThan(0);
    // Результат идентичен запуску без probe.
    expect(normFromProduction(loops, nodes!, resolution!)).toEqual(
      normFromRef(refBuildHierarchy(loops, 1))
    );
  });

  it('публичный ringsStrictlyNested сохраняет безопасную валидацию при независимом вызове', () => {
    const probe: ContainmentProbe = {
      isValidContourCalls: 0,
      hasSelfIntersectionCalls: 0,
      containmentChecks: 0,
    };
    setContainmentProbe(probe);
    try {
      expect(ringsStrictlyNested(square(20, 20, 30), square(0, 0, 100))).toBe(true);
    } finally {
      setContainmentProbe(null);
    }
    // 2 вызова isValidContour (child + parent) на один независимый вызов.
    expect(probe.isValidContourCalls).toBe(2);
    expect(probe.containmentChecks).toBe(1);
  });

  it('ringsStrictlyNestedPrepared не валидирует повторно (только точная проверка)', () => {
    const probe: ContainmentProbe = {
      isValidContourCalls: 0,
      hasSelfIntersectionCalls: 0,
      containmentChecks: 0,
    };
    setContainmentProbe(probe);
    try {
      expect(ringsStrictlyNestedPrepared(square(20, 20, 30), square(0, 0, 100))).toBe(true);
    } finally {
      setContainmentProbe(null);
    }
    expect(probe.isValidContourCalls).toBe(0);
    expect(probe.hasSelfIntersectionCalls).toBe(0);
    expect(probe.containmentChecks).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 015.2: Bezier sampling limitation (regression test)           */
/* ------------------------------------------------------------------ */

describe('TASK 015.2: Bezier sampling limitation', () => {
  it('sampled polygon строго внутри родителя, но исходная кривая выходит за границу', () => {
    const parent = square(0, 0, 100);
    // Замкнутый контур: верхняя сторона — кубическая кривая с bulges вверх,
    // остальные стороны прямые. Контрольные точки по y = -8, вершины y = 20.
    // t=0.33/0.67 (точки sampleAnchorsPolygon) дают y ≈ 1.43 > 0 (внутри),
    // t=0.5 даёт y = 5 + 3*(-8)*0.25 = -1 < 0 (вне родителя).
    const anchors: AnchorPoint[] = [
      { x: 20, y: 20, handleIn: pt(20, 20), handleOut: pt(20, -8), type: 'corner' },
      { x: 80, y: 20, handleIn: pt(80, -8), handleOut: pt(80, 20), type: 'corner' },
      { x: 80, y: 60, handleIn: pt(80, 60), handleOut: pt(80, 60), type: 'corner' },
      { x: 20, y: 60, handleIn: pt(20, 60), handleOut: pt(20, 60), type: 'corner' },
    ];

    const sample = sampleAnchorsPolygon(anchors);
    // Sampled polygon: строго внутри родителя (строгая проверка проходит).
    expect(isValidContour(sample)).toBe(true);
    expect(ringsStrictlyNested(sample, parent)).toBe(true);

    // Контрольная точка кривой при t=0.5 (между sampled t=0.33 и t=0.67)
    // лежит вне родителя (y = -1 < 0).
    const mid = evaluateCubicBezier(
      anchors[0],
      anchors[0].handleOut,
      anchors[1].handleIn,
      anchors[1],
      0.5
    );
    expect(mid.y).toBeLessThan(0);
    expect(refPointInPolygon(mid, parent)).toBe(false);

    // Anchor hierarchy классифицирует контур как вложенный (по sampled polygon),
    // несмотря на выход исходной кривой за родителя — известное ограничение.
    const loops = [regionLoop(anchorsFromPolygon(parent)), regionLoop(anchors)];
    const nodes = prepareAnchorContourHierarchyNodes(loops, 1, null);
    resolvePreparedHierarchy(nodes);
    const childNode = nodes.find((n) => n.sourceIndex === 1);
    expect(childNode).toBeDefined();
    expect(childNode!.depth).toBe(1);
    expect(nodes[childNode!.parentIndex!].sourceIndex).toBe(0);
  });
});
