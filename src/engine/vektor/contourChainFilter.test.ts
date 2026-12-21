/**
 * Тесты фильтрации коротких граничных цепочек contourDoc (TASK 011).
 * 12 обязательных сценариев + дополнительные граничные случаи.
 */
import { describe, expect, it } from 'vitest';
import {
  filterShortBoundaryChains,
  filterBoundaryChainsWithJunctionProtection,
  CONTOUR_MIN_OPEN_LENGTH_WORKING_PX,
  CONTOUR_MIN_CLOSED_PERIMETER_WORKING_PX,
  CONTOUR_MIN_CLOSED_AREA_WORKING_PX2,
  type BoundaryChainFilterOptions,
  type JunctionBoundaryChain,
  type JunctionFilterOptions,
} from './contourChainFilter';

interface TestChain {
  points: { x: number; y: number }[];
  closed: boolean;
  tag?: string;
}

const defaultOptions: BoundaryChainFilterOptions = {
  minOpenLengthWorkingPx: CONTOUR_MIN_OPEN_LENGTH_WORKING_PX,
  minClosedPerimeterWorkingPx: CONTOUR_MIN_CLOSED_PERIMETER_WORKING_PX,
  minClosedAreaWorkingPx2: CONTOUR_MIN_CLOSED_AREA_WORKING_PX2,
  workingPxPerCoordX: 1,
  workingPxPerCoordY: 1,
};

function withOptions(partial: Partial<BoundaryChainFilterOptions> = {}): BoundaryChainFilterOptions {
  return { ...defaultOptions, ...partial };
}

function openLine(x0: number, y0: number, x1: number, y1: number, tag = 'open'): TestChain {
  return {
    points: [
      { x: x0, y: y0 },
      { x: x1, y: y1 },
    ],
    closed: false,
    tag,
  };
}

function square(x: number, y: number, side: number, tag = 'square'): TestChain {
  return {
    points: [
      { x, y },
      { x: x + side, y },
      { x: x + side, y: y + side },
      { x, y: y + side },
    ],
    closed: true,
    tag,
  };
}

/** Правильный восьмиугольник радиуса r: компактная петля с малым периметром. */
function compactOctagon(radius: number, tag = 'octagon'): TestChain {
  const points: { x: number; y: number }[] = [];
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    points.push({ x: radius * Math.cos(a), y: radius * Math.sin(a) });
  }
  return { points, closed: true, tag };
}

describe('filterShortBoundaryChains (TASK 011)', () => {
  it('1. Короткая открытая цепочка отбрасывается', () => {
    const short = openLine(0, 0, 5, 0);
    expect(filterShortBoundaryChains([short], defaultOptions)).toEqual([]);
  });

  it('2. Длинная открытая цепочка сохраняется (тот же объект)', () => {
    const long = openLine(0, 0, 20, 0);
    const result = filterShortBoundaryChains([long], defaultOptions);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe(long);
  });

  it('3. Короткая замкнутая петля проверяется отдельно и отбрасывается', () => {
    const tiny = square(0, 0, 1); // периметр 4 < 8, площадь 1 < 4
    expect(filterShortBoundaryChains([tiny], defaultOptions)).toEqual([]);

    // Узкий вытянутый треугольник: периметр < 8 и площадь < 4.
    const sliver: TestChain = {
      points: [
        { x: 0, y: 0 },
        { x: 3, y: 0 },
        { x: 1.5, y: 0.5 },
      ],
      closed: true,
    };
    expect(filterShortBoundaryChains([sliver], defaultOptions)).toEqual([]);
  });

  it('4. Значимая маленькая замкнутая петля не удаляется благодаря защите', () => {
    // Квадрат 2×2: периметр ровно 8, площадь 4 — проходит по обоим критериям.
    const smallSquare = square(0, 0, 2);
    expect(filterShortBoundaryChains([smallSquare], defaultOptions)).toHaveLength(1);

    // Квадрат 3×3 (периметр 12, площадь 9) — тем более сохраняется.
    expect(filterShortBoundaryChains([square(0, 0, 3)], defaultOptions)).toHaveLength(1);

    // Площадь защищает компактную петлю с периметром НИЖЕ порога:
    // восьмиугольник r=1.2: периметр ≈ 7.35 < 8, площадь ≈ 4.07 ≥ 4.
    const octagon = compactOctagon(1.2);
    expect(filterShortBoundaryChains([octagon], defaultOptions)).toHaveLength(1);

    // Явная проверка защиты по площади при высоком пороге периметра.
    const areaOnly = withOptions({
      minClosedPerimeterWorkingPx: 100,
      minClosedAreaWorkingPx2: 4,
    });
    expect(filterShortBoundaryChains([square(0, 0, 2)], areaOnly)).toHaveLength(1);
    expect(filterShortBoundaryChains([square(0, 0, 1.99)], areaOnly)).toHaveLength(0);
  });

  it('5. Цепочка ровно на пороге сохраняется (>=)', () => {
    expect(filterShortBoundaryChains([openLine(0, 0, 14, 0)], defaultOptions)).toHaveLength(1);

    const perimeterOnly = withOptions({
      minClosedPerimeterWorkingPx: 8,
      minClosedAreaWorkingPx2: 100,
    });
    expect(filterShortBoundaryChains([square(0, 0, 2)], perimeterOnly)).toHaveLength(1);

    const areaOnly = withOptions({
      minClosedPerimeterWorkingPx: 100,
      minClosedAreaWorkingPx2: 4,
    });
    expect(filterShortBoundaryChains([square(0, 0, 2)], areaOnly)).toHaveLength(1);
  });

  it('6. Непосредственно ниже и выше порога', () => {
    expect(filterShortBoundaryChains([openLine(0, 0, 13.999, 0)], defaultOptions)).toHaveLength(0);
    expect(filterShortBoundaryChains([openLine(0, 0, 14.001, 0)], defaultOptions)).toHaveLength(1);

    // Квадрат чуть меньше 2×2 — и периметр, и площадь ниже порогов.
    expect(filterShortBoundaryChains([square(0, 0, 1.999)], defaultOptions)).toHaveLength(0);
    expect(filterShortBoundaryChains([square(0, 0, 2.001)], defaultOptions)).toHaveLength(1);

    const perimeterOnly = withOptions({
      minClosedPerimeterWorkingPx: 8,
      minClosedAreaWorkingPx2: 100,
    });
    expect(filterShortBoundaryChains([square(0, 0, 1.999)], perimeterOnly)).toHaveLength(0);
    expect(filterShortBoundaryChains([square(0, 0, 2.001)], perimeterOnly)).toHaveLength(1);
  });

  it('7. Разные scaleFactor / множители перевода в рабочие px', () => {
    // 28 prep-px open chain → 14 рабочих px при множителе 0.5 (scaleFactor=2 без downsample).
    const chain = openLine(0, 0, 28, 0);
    expect(filterShortBoundaryChains([chain], withOptions({ workingPxPerCoordX: 0.5 }))).toHaveLength(1);
    // scaleFactor=4 → множитель 0.25 → 7 рабочих px < 14.
    expect(filterShortBoundaryChains([chain], withOptions({ workingPxPerCoordX: 0.25 }))).toHaveLength(0);
    // 1:1 → 28 рабочих px.
    expect(filterShortBoundaryChains([chain], withOptions({ workingPxPerCoordX: 1 }))).toHaveLength(1);

    // Замкнутый квадрат 4×4 prep-px: периметр 16 → при 0.5 = 8 рабочих px (на пороге).
    const prepSquare = square(0, 0, 4);
    expect(filterShortBoundaryChains([prepSquare], withOptions({ workingPxPerCoordX: 0.5, workingPxPerCoordY: 0.5 }))).toHaveLength(1);
    // При 0.25: периметр 4 < 8, площадь 16·0.0625 = 1 < 4 → удаляется.
    expect(filterShortBoundaryChains([prepSquare], withOptions({ workingPxPerCoordX: 0.25, workingPxPerCoordY: 0.25 }))).toHaveLength(0);

    // Разные множители по X и Y учитываются в длине и площади.
    const diagonal = openLine(0, 0, 20, 20);
    // factor 0.5/0.5 → длина ≈ 14.14 ≥ 14 (сохраняется); 0.49/0.49 → ≈ 13.86 (удаляется).
    expect(filterShortBoundaryChains([diagonal], withOptions({ workingPxPerCoordX: 0.5, workingPxPerCoordY: 0.5 }))).toHaveLength(1);
    expect(filterShortBoundaryChains([diagonal], withOptions({ workingPxPerCoordX: 0.49, workingPxPerCoordY: 0.49 }))).toHaveLength(0);
  });

  it('8. Нулевая длина и повторяющиеся точки', () => {
    const zero = openLine(5, 5, 5, 5);
    expect(filterShortBoundaryChains([zero], defaultOptions)).toHaveLength(0);

    const repeatedZero: TestChain = {
      points: [
        { x: 3, y: 3 },
        { x: 3, y: 3 },
        { x: 3, y: 3 },
      ],
      closed: false,
    };
    expect(filterShortBoundaryChains([repeatedZero], defaultOptions)).toHaveLength(0);

    // Повторяющаяся точка в длинной цепочке не мешает сохранению (длина считается по рёбрам).
    const longWithDuplicate: TestChain = {
      points: [
        { x: 0, y: 0 },
        { x: 0, y: 0 },
        { x: 20, y: 0 },
      ],
      closed: false,
    };
    expect(filterShortBoundaryChains([longWithDuplicate], defaultOptions)).toHaveLength(1);

    // Замкнутый квадрат с дублированной замыкающей точкой: периметр не удваивается.
    const closedWithRepeat: TestChain = {
      points: [
        { x: 0, y: 0 },
        { x: 2, y: 0 },
        { x: 2, y: 2 },
        { x: 0, y: 2 },
        { x: 0, y: 0 },
      ],
      closed: true,
    };
    expect(filterShortBoundaryChains([closedWithRepeat], defaultOptions)).toHaveLength(1);

    const degenerateClosed: TestChain = {
      points: [
        { x: 1, y: 1 },
        { x: 1, y: 1 },
      ],
      closed: true,
    };
    expect(filterShortBoundaryChains([degenerateClosed], defaultOptions)).toHaveLength(0);
  });

  it('9. Некорректные числовые координаты не удаляют цепочку и не дают NaN-решений', () => {
    const nanChain: TestChain = {
      points: [
        { x: Number.NaN, y: 0 },
        { x: 20, y: 0 },
      ],
      closed: false,
    };
    const infChain: TestChain = {
      points: [
        { x: 0, y: 0 },
        { x: Number.POSITIVE_INFINITY, y: 0 },
      ],
      closed: false,
    };
    const nanClosed: TestChain = {
      points: [
        { x: 0, y: 0 },
        { x: Number.NaN, y: 0 },
        { x: 0, y: 1 },
      ],
      closed: true,
    };
    const result = filterShortBoundaryChains([nanChain, infChain, nanClosed], defaultOptions);
    // Консервативно: повреждённая геометрия сохраняется как есть.
    expect(result).toEqual([nanChain, infChain, nanClosed]);

    // Некорректные опции не приводят к NaN-сравнениям: fallback масштаб 1, порог 0.
    const invalidOptions: BoundaryChainFilterOptions = {
      minOpenLengthWorkingPx: Number.NaN,
      minClosedPerimeterWorkingPx: Number.NaN,
      minClosedAreaWorkingPx2: Number.NaN,
      workingPxPerCoordX: Number.NaN,
      workingPxPerCoordY: -1,
    };
    expect(filterShortBoundaryChains([openLine(0, 0, 5, 0), square(0, 0, 1)], invalidOptions)).toHaveLength(2);
  });

  it('10. Порядок и координаты сохранённых цепочек не меняются', () => {
    const shortOpen = openLine(0, 0, 3, 0, 'shortOpen');
    const longOpen1 = openLine(0, 10, 20, 10, 'longOpen1');
    const tinyClosed = square(40, 40, 1, 'tinyClosed');
    const smallClosed = square(50, 50, 3, 'smallClosed');
    const longOpen2 = openLine(0, 20, 30, 20, 'longOpen2');
    const input = [shortOpen, longOpen1, tinyClosed, smallClosed, longOpen2];
    const snapshot = JSON.parse(JSON.stringify(input)) as TestChain[];

    const result = filterShortBoundaryChains(input, defaultOptions);
    expect(result.map((c) => c.tag)).toEqual(['longOpen1', 'smallClosed', 'longOpen2']);
    // Те же объекты (не копии) и неизменённые координаты/исходный массив.
    expect(result[0]).toBe(longOpen1);
    expect(result[1]).toBe(smallClosed);
    expect(result[2]).toBe(longOpen2);
    expect(result).toEqual([longOpen1, smallClosed, longOpen2]);
    expect(input).toEqual(snapshot);
  });

  it('11. Пустой набор цепочек', () => {
    const result = filterShortBoundaryChains([], defaultOptions);
    expect(result).toEqual([]);
    expect(result).toHaveLength(0);
  });

  it('12. Детерминированность', () => {
    const input: TestChain[] = [
      openLine(0, 0, 13.5, 0),
      openLine(0, 5, 14.5, 5),
      square(0, 0, 1.5),
      square(10, 10, 2,
        'keep'),
      openLine(0, 20, 14, 20),
    ];
    const first = filterShortBoundaryChains(input, defaultOptions);
    const second = filterShortBoundaryChains(input, defaultOptions);
    expect(second).toEqual(first);
    expect(second.length).toBe(first.length);
    for (let i = 0; i < first.length; i++) expect(second[i]).toBe(first[i]);
  });

  it('Дополнительно: цепочка из одной точки и замкнутая из <3 точек', () => {
    const singlePoint: TestChain = { points: [{ x: 1, y: 1 }], closed: false };
    expect(filterShortBoundaryChains([singlePoint], defaultOptions)).toHaveLength(0);
    const closedOnePoint: TestChain = { points: [{ x: 1, y: 1 }], closed: true };
    expect(filterShortBoundaryChains([closedOnePoint], defaultOptions)).toHaveLength(0);
    const closedTwoPoints: TestChain = {
      points: [
        { x: 0, y: 0 },
        { x: 3, y: 0 },
      ],
      closed: true,
    };
    // Периметр 6 < 8, площадь 0 < 4 → удаляется.
    expect(filterShortBoundaryChains([closedTwoPoints], defaultOptions)).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 011.1: защита значимых коротких фрагментов в узлах графа      */
/* ------------------------------------------------------------------ */

interface TestJunctionChain extends JunctionBoundaryChain {
  tag: string;
}

function jchain(
  tag: string,
  coords: Array<[number, number]>,
  closed: boolean,
  clusterIdx: number,
  pairLo: number,
  pairHi: number,
  startVertex: number,
  endVertex: number
): TestJunctionChain {
  return {
    tag,
    points: coords.map(([x, y]) => ({ x, y })),
    closed,
    clusterIdx,
    pairLo,
    pairHi,
    startVertex,
    endVertex,
  };
}

function junctionOptions(degrees: Record<number, number> = {}): JunctionFilterOptions {
  return {
    ...defaultOptions,
    vertexDegree: (vertex) => degrees[vertex] ?? 0,
  };
}

describe('filterBoundaryChainsWithJunctionProtection (TASK 011.1)', () => {
  it('1. Прямое продолжение того же кластера объединяется без разрыва и дубликата узла', () => {
    const c = jchain('C', [[0, 0], [10, 0], [20, 0]], false, 0, 0, 1, 1, 2);
    const s = jchain('S', [[20, 0], [21, 0], [26, 0]], false, 0, 0, 2, 2, 3);
    const result = filterBoundaryChainsWithJunctionProtection(
      [c, s],
      junctionOptions({ 1: 1, 2: 3, 3: 1 })
    );
    expect(result).toHaveLength(1);
    expect(result[0].closed).toBe(false);
    expect(result[0].clusterIdx).toBe(0);
    expect(result[0].startVertex).toBe(1);
    expect(result[0].endVertex).toBe(3);
    expect(result[0].points).toEqual(
      [[0, 0], [10, 0], [20, 0], [21, 0], [26, 0]].map(([x, y]) => ({ x, y }))
    );
    // Узел (20,0) не продублирован.
    expect(new Set(result[0].points.map((p) => `${p.x},${p.y}`)).size).toBe(5);
    // Исходные цепочки не мутированы.
    expect(c.points).toEqual([[0, 0], [10, 0], [20, 0]].map(([x, y]) => ({ x, y })));
    expect(s.points).toEqual([[20, 0], [21, 0], [26, 0]].map(([x, y]) => ({ x, y })));
    expect(result[0]).not.toBe(c);
  });

  it('2. Короткий фрагмент-мост соединяет две длинные цепи в одну (без роста subpaths)', () => {
    const c1 = jchain('C1', [[0, 0], [10, 0], [20, 0]], false, 0, 0, 1, 1, 2);
    const s = jchain('S', [[20, 0], [21, 0], [26, 0]], false, 0, 0, 2, 2, 3);
    const c2 = jchain('C2', [[26, 0], [27, 0], [40, 0]], false, 0, 0, 1, 3, 4);
    const result = filterBoundaryChainsWithJunctionProtection(
      [s, c1, c2],
      junctionOptions({ 1: 1, 2: 3, 3: 3, 4: 1 })
    );
    expect(result).toHaveLength(1);
    expect(result[0].points).toEqual(
      [[0, 0], [10, 0], [20, 0], [21, 0], [26, 0], [27, 0], [40, 0]].map(([x, y]) => ({ x, y }))
    );
    expect(result[0].startVertex).toBe(1);
    expect(result[0].endVertex).toBe(4);
    expect(result[0].clusterIdx).toBe(0);
  });

  it('3. Угол на узле степени 4: короткая цепочка сохраняется отдельно и не объединяется', () => {
    const c = jchain('C', [[0, 0], [0, 20]], false, 0, 0, 1, 1, 2);
    const s = jchain('S', [[0, 20], [-6, 20]], false, 0, 0, 2, 2, 3);
    const result = filterBoundaryChainsWithJunctionProtection(
      [c, s],
      junctionOptions({ 1: 1, 2: 4, 3: 1 })
    );
    expect(result).toHaveLength(2);
    expect(result[0]).toBe(c);
    expect(result[1]).toBe(s);
    expect(s.points).toEqual([[0, 20], [-6, 20]].map(([x, y]) => ({ x, y })));
  });

  it('4. Шумовое перпендикулярное ответвление на узле степени 3 отбрасывается', () => {
    const c = jchain('C', [[0, 0], [20, 0]], false, 0, 0, 1, 1, 2);
    const noise = jchain('N', [[20, 0], [20, 6]], false, 1, 1, 2, 2, 3);
    const result = filterBoundaryChainsWithJunctionProtection(
      [c, noise],
      junctionOptions({ 1: 1, 2: 3, 3: 1 })
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toBe(c);
  });

  it('5. Геометрически несовместимые цепочки в одном узле не объединяются', () => {
    // Коллинеарные, но без общего цвета (4-цветный перекрёсток, deg-4).
    const c = jchain('C', [[0, 0], [20, 0]], false, 0, 0, 1, 1, 2);
    const otherColors = jchain('X', [[20, 0], [26, 0]], false, 2, 2, 3, 2, 3);
    let result = filterBoundaryChainsWithJunctionProtection(
      [c, otherColors],
      junctionOptions({ 1: 1, 2: 4, 3: 1 })
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toBe(c);

    // Две длинные перпендикулярные цепи с общим цветом — не объединяются.
    const longPerp = jchain('L', [[20, 0], [20, 30]], false, 0, 0, 2, 2, 4);
    result = filterBoundaryChainsWithJunctionProtection(
      [c, longPerp],
      junctionOptions({ 1: 1, 2: 3, 3: 1, 4: 1 })
    );
    expect(result).toHaveLength(2);
    expect(result[0]).toBe(c);
    expect(result[1]).toBe(longPerp);
  });

  it('6. Цепочки разных кластеров не объединяются (сохраняются отдельно при опоре с обеих сторон)', () => {
    const cLeft = jchain('CL', [[0, 0], [20, 0]], false, 0, 0, 1, 1, 2);
    const s = jchain('S', [[20, 0], [26, 0]], false, 1, 1, 2, 2, 3);
    const cRight = jchain('CR', [[26, 0], [40, 0]], false, 0, 0, 1, 3, 4);
    const result = filterBoundaryChainsWithJunctionProtection(
      [cLeft, s, cRight],
      junctionOptions({ 1: 1, 2: 3, 3: 3, 4: 1 })
    );
    expect(result).toHaveLength(3);
    expect(result[0]).toBe(cLeft);
    expect(result[1]).toBe(s);
    expect(result[2]).toBe(cRight);
    // Не объединено: разные clusterIdx и разные объекты цепочек.
    expect(result[0].clusterIdx).toBe(0);
    expect(result[1].clusterIdx).toBe(1);
    expect(result[2].clusterIdx).toBe(0);
  });

  it('6b. Кросс-кластерный прямой фрагмент без опоры на другом конце — шум, отбрасывается', () => {
    const c = jchain('C', [[0, 0], [20, 0]], false, 0, 0, 1, 1, 2);
    const dangling = jchain('D', [[20, 0], [26, 0]], false, 1, 1, 2, 2, 3);
    const result = filterBoundaryChainsWithJunctionProtection(
      [c, dangling],
      junctionOptions({ 1: 1, 2: 3, 3: 3 })
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toBe(c);

    // Если другой конец упирается в границу растра (deg 1) — сохраняется.
    const borderAnchored = filterBoundaryChainsWithJunctionProtection(
      [c, dangling],
      junctionOptions({ 1: 1, 2: 3, 3: 1 })
    );
    expect(borderAnchored).toHaveLength(2);
    expect(borderAnchored[1]).toBe(dangling);
  });

  it('7. Замкнутые петли и защита площади/периметра не регрессируют', () => {
    const bigClosed = jchain('BC', [[0, 0], [20, 0], [20, 20], [0, 20]], true, 0, 0, 1, 5, 5);
    const areaProtected = jchain('SA', [[40, 40], [42, 40], [42, 42], [40, 42]], true, 0, 0, 2, 9, 9);
    const tinyClosed = jchain('TC', [[30, 30], [31, 30], [31, 31], [30, 31]], true, 0, 0, 2, 6, 6);
    const isolatedShort = jchain('O', [[50, 0], [56, 0]], false, 0, 0, 1, 7, 8);
    const result = filterBoundaryChainsWithJunctionProtection(
      [bigClosed, tinyClosed, isolatedShort, areaProtected],
      junctionOptions()
    );
    expect(result).toHaveLength(2);
    expect(result[0]).toBe(bigClosed);
    expect(result[1]).toBe(areaProtected);
  });

  it('8. Объединение отклоняется при риске самопересечения/повтора вершин (fallback — сохранить отдельно)', () => {
    // Обе цепи делят оба конца (замкнутый через них контур) — не объединяем.
    const c = jchain('C', [[0, 0], [0, 10], [3, 10], [3, 0]], false, 0, 0, 1, 1, 2);
    const s = jchain('S', [[3, 0], [3, -1], [0, -1], [0, 0]], false, 0, 0, 2, 2, 1);
    let result = filterBoundaryChainsWithJunctionProtection(
      [c, s],
      junctionOptions({ 1: 3, 2: 3 })
    );
    expect(result).toHaveLength(2);
    expect(result[0]).toBe(c);
    expect(result[1]).toBe(s);

    // Объединённая полилиния повторяет вершину (19,0) — fallback, без дубликатов.
    const c2 = jchain('C2', [[0, 0], [19, 0], [20, 0]], false, 0, 0, 1, 1, 2);
    const s2 = jchain('S2', [[20, 0], [21, 0], [21, 1], [19, 1], [19, 0]], false, 0, 0, 2, 2, 3);
    result = filterBoundaryChainsWithJunctionProtection(
      [c2, s2],
      junctionOptions({ 1: 1, 2: 3, 3: 1 })
    );
    expect(result).toHaveLength(2);
    expect(result[0]).toBe(c2);
    expect(result[1]).toBe(s2);
    for (const chain of result) {
      const keys = chain.points.map((p) => `${p.x},${p.y}`);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it('9. Детерминированность, порядок и неизменность исходных цепочек', () => {
    const noise = jchain('N', [[100, 0], [105, 0]], false, 0, 0, 1, 30, 31);
    const c = jchain('C', [[0, 0], [20, 0]], false, 0, 0, 1, 1, 2);
    const s = jchain('S', [[20, 0], [26, 0]], false, 0, 0, 2, 2, 3);
    const input = [noise, c, s];
    const snapshot = JSON.parse(JSON.stringify(input)) as unknown;
    const opts = junctionOptions({ 1: 1, 2: 3, 3: 1 });

    const first = filterBoundaryChainsWithJunctionProtection(input, opts);
    const second = filterBoundaryChainsWithJunctionProtection(input, opts);
    expect(second).toEqual(first);
    expect(first).toHaveLength(1);
    expect(first[0].points).toEqual(
      [[0, 0], [20, 0], [26, 0]].map(([x, y]) => ({ x, y }))
    );
    expect(JSON.parse(JSON.stringify(input)) as unknown).toEqual(snapshot);

    // Пустой набор.
    expect(filterBoundaryChainsWithJunctionProtection([], opts)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 011.2: sentinel -1 (фон) не считается общим цветом             */
/* ------------------------------------------------------------------ */

describe('filterBoundaryChainsWithJunctionProtection: sentinel -1 (TASK 011.2)', () => {
  it('1. Пары [-1, A] и [-1, B] (A != B) не имеют общего цвета', () => {
    const cLeft = jchain('CL', [[0, 0], [20, 0]], false, 2, -1, 2, 1, 2);
    const s = jchain('S', [[20, 0], [26, 0]], false, 3, -1, 3, 2, 3);
    const cRight = jchain('CR', [[26, 0], [40, 0]], false, 2, -1, 2, 3, 4);
    // Прямое продолжение, но общий только sentinel -1 → S не защищается и удаляется.
    const result = filterBoundaryChainsWithJunctionProtection(
      [cLeft, s, cRight],
      junctionOptions({ 1: 1, 2: 3, 3: 3, 4: 1 })
    );
    expect(result).toHaveLength(2);
    expect(result[0]).toBe(cLeft);
    expect(result[1]).toBe(cRight);
  });

  it('2. Пары [-1, A] и [A, B] имеют общий реальный цвет A', () => {
    // (-1, 2) и (2, 5): общий A=2, clusterIdx=2 → same-cluster merge.
    const c1 = jchain('C1', [[0, 0], [20, 0]], false, 2, -1, 2, 1, 2);
    const s1 = jchain('S1', [[20, 0], [26, 0]], false, 2, 2, 5, 2, 3);
    const merged = filterBoundaryChainsWithJunctionProtection(
      [c1, s1],
      junctionOptions({ 1: 1, 2: 3, 3: 1 })
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].points).toEqual(
      [[0, 0], [20, 0], [26, 0]].map(([x, y]) => ({ x, y }))
    );

    // Обратный порядок: (2, 5) и (-1, 2).
    const c2 = jchain('C2', [[0, 0], [20, 0]], false, 2, 2, 5, 1, 2);
    const s2 = jchain('S2', [[20, 0], [26, 0]], false, 2, -1, 2, 2, 3);
    const merged2 = filterBoundaryChainsWithJunctionProtection(
      [c2, s2],
      junctionOptions({ 1: 1, 2: 3, 3: 1 })
    );
    expect(merged2).toHaveLength(1);
    expect(merged2[0].points).toEqual(
      [[0, 0], [20, 0], [26, 0]].map(([x, y]) => ({ x, y }))
    );
  });

  it('3. Пары [A, B] и [B, C] имеют общий цвет B (фрагмент сохраняется отдельно)', () => {
    const cLeft = jchain('CL', [[0, 0], [20, 0]], false, 2, 2, 7, 1, 2);
    const s = jchain('S', [[20, 0], [26, 0]], false, 7, 7, 9, 2, 3);
    const cRight = jchain('CR', [[26, 0], [40, 0]], false, 2, 2, 7, 3, 4);
    const result = filterBoundaryChainsWithJunctionProtection(
      [cLeft, s, cRight],
      junctionOptions({ 1: 1, 2: 3, 3: 3, 4: 1 })
    );
    expect(result).toHaveLength(3);
    expect(result[0]).toBe(cLeft);
    expect(result[1]).toBe(s);
    expect(result[2]).toBe(cRight);
  });

  it('4. Одинаковые пары с реальным цветом сохраняют прежнее поведение', () => {
    // Одинаковые валидные пары (2, 7): same clusterIdx → merge.
    const c1 = jchain('C1', [[0, 0], [20, 0]], false, 2, 2, 7, 1, 2);
    const s1 = jchain('S1', [[20, 0], [26, 0]], false, 2, 2, 7, 2, 3);
    const res1 = filterBoundaryChainsWithJunctionProtection(
      [c1, s1],
      junctionOptions({ 1: 1, 2: 3, 3: 1 })
    );
    expect(res1).toHaveLength(1);
    expect(res1[0].points).toEqual(
      [[0, 0], [20, 0], [26, 0]].map(([x, y]) => ({ x, y }))
    );

    // Одинаковые пары с фоном (-1, 2): общий реальный цвет 2 → merge.
    const c2 = jchain('C2', [[0, 0], [20, 0]], false, 2, -1, 2, 1, 2);
    const s2 = jchain('S2', [[20, 0], [26, 0]], false, 2, -1, 2, 2, 3);
    const res2 = filterBoundaryChainsWithJunctionProtection(
      [c2, s2],
      junctionOptions({ 1: 1, 2: 3, 3: 1 })
    );
    expect(res2).toHaveLength(1);
    expect(res2[0].points).toEqual(
      [[0, 0], [20, 0], [26, 0]].map(([x, y]) => ({ x, y }))
    );
  });

  it('5. Угол на узле deg-4, где единственное совпадение — -1, не защищается', () => {
    const c = jchain('C', [[0, 0], [0, 20]], false, 2, -1, 2, 1, 2);
    const s = jchain('S', [[0, 20], [-6, 20]], false, 3, -1, 3, 2, 3);
    // Перпендикуляр, степень 4, но пары (-1,2) и (-1,3) не имеют общего цвета.
    const result = filterBoundaryChainsWithJunctionProtection(
      [c, s],
      junctionOptions({ 1: 1, 2: 4, 3: 1 })
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toBe(c);
  });

  it('6. Прямое продолжение разных цветовых областей через общий -1 не объединяется и не защищается', () => {
    // Даже при совпадающем clusterIdx пара (-1,2) и (-1,3) не даёт общего цвета.
    const c = jchain('C', [[0, 0], [20, 0]], false, 2, -1, 2, 1, 2);
    const sSameCluster = jchain('S', [[20, 0], [26, 0]], false, 2, -1, 3, 2, 3);
    const resSame = filterBoundaryChainsWithJunctionProtection(
      [c, sSameCluster],
      junctionOptions({ 1: 1, 2: 3, 3: 1 })
    );
    expect(resSame).toHaveLength(1);
    expect(resSame[0]).toBe(c);
    expect(resSame[0].points).toHaveLength(2);

    // Реальный случай: разные clusterIdx, опора с двух концов — всё равно не защищается.
    const cLeft = jchain('CL', [[0, 0], [20, 0]], false, 2, -1, 2, 1, 2);
    const sCross = jchain('SX', [[20, 0], [26, 0]], false, 3, -1, 3, 2, 3);
    const cRight = jchain('CR', [[26, 0], [40, 0]], false, 2, -1, 2, 3, 4);
    const resCross = filterBoundaryChainsWithJunctionProtection(
      [cLeft, sCross, cRight],
      junctionOptions({ 1: 1, 2: 3, 3: 3, 4: 1 })
    );
    expect(resCross).toHaveLength(2);
    expect(resCross[0]).toBe(cLeft);
    expect(resCross[1]).toBe(cRight);
  });
});
