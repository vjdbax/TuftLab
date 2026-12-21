/**
 * Тесты фильтрации коротких граничных цепочек contourDoc (TASK 011).
 * 12 обязательных сценариев + дополнительные граничные случаи.
 */
import { describe, expect, it } from 'vitest';
import {
  filterShortBoundaryChains,
  CONTOUR_MIN_OPEN_LENGTH_WORKING_PX,
  CONTOUR_MIN_CLOSED_PERIMETER_WORKING_PX,
  CONTOUR_MIN_CLOSED_AREA_WORKING_PX2,
  type BoundaryChainFilterOptions,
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
