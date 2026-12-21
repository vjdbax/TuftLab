/**
 * Фильтрация коротких граничных цепочек contourDoc (TASK 011).
 *
 * Чистый модуль без зависимостей от пайплайна: работает только с геометрией
 * цепочек и не меняет их координаты/порядок. Применяется до Bezier fitting,
 * чтобы не тратить время на подгонку шумовых микро-цепочек.
 *
 * Единицы измерения:
 *  - `points` цепочек заданы в prep-пикселях растра (gridW × gridH =
 *    traceWidth × scaleFactor × traceHeight × scaleFactor);
 *  - пороги (`minOpenLengthWorkingPx`, `minClosedPerimeterWorkingPx`,
 *    `minClosedAreaWorkingPx2`) заданы в пикселях (и квадратных пикселях)
 *    рабочего (source) растра — той же системы, в которой диагностика
 *    измеряет `contourLengthPx` и `shortContourCount`;
 *  - перевод координат: длина в рабочих px = prep-длина × `workingPxPerCoordX`
 *    (по X) и × `workingPxPerCoordY` (по Y), где
 *    `workingPxPerCoordX = sourceWidth / gridW = (sourceWidth / traceWidth) / scaleFactor`
 *    (и аналогично по Y). Таким образом, и downsample, и supersampling
 *    (scaleFactor) учтены в множителе.
 *
 * Правила (данные обоснования — docs/vectorization-contour-filter.md):
 *  - открытая цепочка сохраняется, если её длина ≥ `minOpenLengthWorkingPx`;
 *  - замкнутая петля сохраняется, если её периметр ≥
 *    `minClosedPerimeterWorkingPx` ИЛИ площадь ≥ `minClosedAreaWorkingPx2`
 *    (защита компактных маленьких объектов, у которых мал периметр);
 *  - цепочки с не-числовыми координатами или не-числовой длиной сохраняются
 *    (консервативно: фильтр не должен молча терять геометрию при повреждённых
 *    данных);
 *  - нечисловые/неположительные опции трактуются как «без фильтра»
 *    (порог 0) либо как единичный масштаб — без NaN в сравнениях.
 */
import type { Point2D } from './types';

/** Минимальная форма цепочки, достаточная для фильтрации. */
export interface BoundaryChainLike {
  points: readonly Point2D[];
  closed: boolean;
}

export interface BoundaryChainFilterOptions {
  /** Минимальная длина открытой цепочки, рабочие px. */
  minOpenLengthWorkingPx: number;
  /** Минимальный периметр замкнутой петли, рабочие px. */
  minClosedPerimeterWorkingPx: number;
  /** Минимальная площадь замкнутой петли, рабочие px² (защита малых объектов). */
  minClosedAreaWorkingPx2: number;
  /** Множитель перевода координат точки (prep-px) в рабочие px по X. */
  workingPxPerCoordX: number;
  /** Множитель перевода координат точки (prep-px) в рабочие px по Y. */
  workingPxPerCoordY: number;
}

/**
 * Порог открытых цепочек: 14 рабочих px (source px).
 * Минимальный целый порог, при котором на реальных PNG из TASK 009
 * число subpaths contourDoc укладывается в цели (rug ≤ 2000, faces ≤ 1500,
 * smile ≤ 400) при сохранении замкнутых петель по правилу ниже.
 */
export const CONTOUR_MIN_OPEN_LENGTH_WORKING_PX = 14;

/**
 * Порог периметра замкнутых петель: 8 рабочих px.
 * Пропускает объекты от ~2×2 рабочих px; более мелкие петли — шум/антиалиасинг.
 */
export const CONTOUR_MIN_CLOSED_PERIMETER_WORKING_PX = 8;

/**
 * Защита компактных маленьких петель: площадь ≥ 4 рабочих px² (~2×2 px).
 * Петля с периметром меньше порога, но достаточной площадью сохраняется.
 */
export const CONTOUR_MIN_CLOSED_AREA_WORKING_PX2 = 4;

/**
 * Минимальная сторона рабочего растра, при которой фильтр вообще применяется.
 * На миниатюрах (< 64 px) порог 14 px сопоставим с размером изображения и мог бы
 * удалить все контуры целиком, поэтому contourDoc миниатюр не фильтруется.
 */
export const CONTOUR_FILTER_MIN_WORKING_DIM = 64;

function hasFiniteCoordinates(points: readonly { x: number; y: number }[]): boolean {
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  }
  return true;
}

/** Длина цепочки в рабочих px; для замкнутой включает замыкающее ребро. */
function workingPerimeter(
  points: readonly { x: number; y: number }[],
  closed: boolean,
  sx: number,
  sy: number
): number {
  const n = points.length;
  if (n < 2) return 0;
  let len = 0;
  for (let i = 1; i < n; i++) {
    len += Math.hypot((points[i].x - points[i - 1].x) * sx, (points[i].y - points[i - 1].y) * sy);
  }
  if (closed) {
    len += Math.hypot(
      (points[0].x - points[n - 1].x) * sx,
      (points[0].y - points[n - 1].y) * sy
    );
  }
  return len;
}

/** Площадь замкнутой петли в рабочих px² (формула шнурования); 0 при < 3 точек. */
function workingArea(
  points: readonly { x: number; y: number }[],
  sx: number,
  sy: number
): number {
  const n = points.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    sum += a.x * sx * (b.y * sy) - b.x * sx * (a.y * sy);
  }
  return Math.abs(sum) * 0.5;
}

function positiveOr(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function thresholdOrZero(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** Базовое правило TASK 011 для одной цепочки (по длине/периметру/площади). */
function keepChainByLength(
  chain: BoundaryChainLike,
  sx: number,
  sy: number,
  minOpen: number,
  minClosedPerimeter: number,
  minClosedArea: number
): boolean {
  if (!hasFiniteCoordinates(chain.points)) {
    /* Повреждённые координаты не удаляем — сохраняем как есть. */
    return true;
  }
  const perimeter = workingPerimeter(chain.points, chain.closed, sx, sy);
  if (!Number.isFinite(perimeter)) return true;
  if (chain.closed) {
    const area = workingArea(chain.points, sx, sy);
    return perimeter >= minClosedPerimeter || (Number.isFinite(area) && area >= minClosedArea);
  }
  return perimeter >= minOpen;
}

/**
 * Отфильтровывает короткие граничные цепочки до Bezier fitting.
 *
 * Возвращает новый массив с теми же объектами цепочек (координаты и порядок
 * не меняются), детерминирован.
 */
export function filterShortBoundaryChains<T extends BoundaryChainLike>(
  chains: readonly T[],
  options: BoundaryChainFilterOptions
): T[] {
  if (chains.length === 0) return [];

  const sx = positiveOr(options.workingPxPerCoordX, 1);
  const sy = positiveOr(options.workingPxPerCoordY, 1);
  const minOpen = thresholdOrZero(options.minOpenLengthWorkingPx);
  const minClosedPerimeter = thresholdOrZero(options.minClosedPerimeterWorkingPx);
  const minClosedArea = thresholdOrZero(options.minClosedAreaWorkingPx2);

  const kept: T[] = [];
  for (const chain of chains) {
    if (keepChainByLength(chain, sx, sy, minOpen, minClosedPerimeter, minClosedArea)) {
      kept.push(chain);
    }
  }
  return kept;
}

/* ------------------------------------------------------------------ */
/*  TASK 011.1: защита значимых коротких фрагментов в узлах графа      */
/* ------------------------------------------------------------------ */

/**
 * Цепочка границы с метаданными графа (используется для анализа узлов).
 * `points` — в prep-пикселях; `pairLo`/`pairHi` — каноническая пара цветовых
 * кластеров по обе стороны границы; `clusterIdx` — слой contourDoc
 * (`resolveCluster`); `startVertex`/`endVertex` — вершины графа на концах
 * open-цепи (для closed-петли обе равны узлу старта, если он есть).
 */
export interface JunctionBoundaryChain {
  points: Point2D[];
  closed: boolean;
  clusterIdx: number;
  pairLo: number;
  pairHi: number;
  startVertex: number;
  endVertex: number;
}

export interface JunctionFilterOptions extends BoundaryChainFilterOptions {
  /** Степень вершины графа (0..4); нужна для правила прямого угла на deg-4. */
  vertexDegree: (vertex: number) => number;
}

/** Косинус между встречными направлениями для «прямого» продолжения (~180°). */
const STRAIGHT_DOT_MAX = -0.99;
/** |косинус| для перпендикулярного продолжения (~90°) на узле степени 4. */
const CORNER_ABS_DOT_MAX = 0.01;

/** Направление ухода из вершины в цепочку (в рабочих единицах). */
function leaveDirection(
  points: readonly Point2D[],
  atEnd: boolean,
  sx: number,
  sy: number
): { x: number; y: number } {
  const n = points.length;
  if (n < 2) return { x: 0, y: 0 };
  let dx: number;
  let dy: number;
  if (atEnd) {
    dx = points[n - 2].x - points[n - 1].x;
    dy = points[n - 2].y - points[n - 1].y;
  } else {
    dx = points[1].x - points[0].x;
    dy = points[1].y - points[0].y;
  }
  const wx = dx * sx;
  const wy = dy * sy;
  const len = Math.hypot(wx, wy) || 1;
  return { x: wx / len, y: wy / len };
}

/**
 * Фильтрация + консервативная защита значимых коротких open-цепочек,
 * разорванных узлами графа (TASK 011.1).
 *
 * Базово применяется правило TASK 011 (`keepChainByLength`). Для короткой
 * open-цепи S, которая базово была бы удалена, анализируются её концы-узлы:
 *
 *  1. **Прямое продолжение (180°) с сохранённой open-цепью C**, имеющей конец
 *     в том же узле, при общем цветовом кластере (общий `pairLo/pairHi`):
 *     - если `S.clusterIdx === C.clusterIdx` — S корректно объединяется с C
 *       (и, если таких C две, обе соединяются через S) в одну полилинию;
 *       число subpaths не растёт (обычно уменьшается на число «мостиков»),
 *       рёбра не дублируются, порядок точек/вершин проверяется;
 *     - если `clusterIdx` разный (общий цвет есть, но слой contourDoc иной) —
 *       объединение небезопасно: S сохраняется отдельной цепью (без разрыва
 *       геометрии и без смены слоя);
 *  2. **Прямой угол на узле степени 4** с сохранённой open-цепью C при общем
 *     цвете — S сохраняется отдельной цепью (не объединяется, чтобы не
 *     скруглять угол при Bezier fitting);
 *  3. **Перпендикулярное ответвление на узле степени 3**, цепочки без общего
 *     цвета (4-цветный перекрёсток) и прочие короткие фрагменты — удаляются
 *     как раньше (шум).
 *
 * Замкнутые петли обрабатываются только базовым правилом TASK 011 и в
 * объединении не участвуют. Если безопасное объединение невозможно
 * (цикл, повтор вершин/самопересечение, несогласованные кластеры), короткая
 * цепь консервативно сохраняется отдельно. Порядок оставшихся цепочек и
 * координаты неизменённых цепочек сохраняются; объединённая цепь занимает
 * позицию первой (по индексу) сохранённой цепи компоненты.
 */
export function filterBoundaryChainsWithJunctionProtection(
  chains: readonly JunctionBoundaryChain[],
  options: JunctionFilterOptions
): JunctionBoundaryChain[] {
  if (chains.length === 0) return [];

  const sx = positiveOr(options.workingPxPerCoordX, 1);
  const sy = positiveOr(options.workingPxPerCoordY, 1);
  const minOpen = thresholdOrZero(options.minOpenLengthWorkingPx);
  const minClosedPerimeter = thresholdOrZero(options.minClosedPerimeterWorkingPx);
  const minClosedArea = thresholdOrZero(options.minClosedAreaWorkingPx2);

  const count = chains.length;
  const baseKept: boolean[] = new Array<boolean>(count).fill(false);
  for (let i = 0; i < count; i++) {
    baseKept[i] = keepChainByLength(
      chains[i],
      sx,
      sy,
      minOpen,
      minClosedPerimeter,
      minClosedArea
    );
  }

  /* Контакты базово сохранённых open-цепей в узлах графа. */
  interface EndpointContact {
    chain: number;
    role: 'start' | 'end';
    dir: { x: number; y: number };
  }
  const contactsByVertex = new Map<number, EndpointContact[]>();
  const addContact = (vertex: number, contact: EndpointContact): void => {
    let list = contactsByVertex.get(vertex);
    if (!list) {
      list = [];
      contactsByVertex.set(vertex, list);
    }
    list.push(contact);
  };
  for (let i = 0; i < count; i++) {
    const chain = chains[i];
    if (!baseKept[i] || chain.closed) continue;
    addContact(chain.startVertex, {
      chain: i,
      role: 'start',
      dir: leaveDirection(chain.points, false, sx, sy),
    });
    addContact(chain.endVertex, {
      chain: i,
      role: 'end',
      dir: leaveDirection(chain.points, true, sx, sy),
    });
  }

  /* Общий цветовой кластер — только реальные неотрицательные идентификаторы.
     `-1` — sentinel фоновой области, а не цвет: пары (-1, A) и (-1, B) при
     A ≠ B общего цвета НЕ имеют; (-1, A) и (A, B) имеют общий цвет A. */
  const sharesColor = (a: JunctionBoundaryChain, b: JunctionBoundaryChain): boolean => {
    if (a.pairLo >= 0 && (a.pairLo === b.pairLo || a.pairLo === b.pairHi)) return true;
    if (a.pairHi >= 0 && (a.pairHi === b.pairLo || a.pairHi === b.pairHi)) return true;
    return false;
  };

  interface ProtectionDecision {
    /** Сохранённые open-цепи того же clusterIdx для объединения. */
    partners: number[];
    /** Есть основания сохранить короткую цепь отдельно (без объединения). */
    keepSeparate: boolean;
  }
  const decisions = new Map<number, ProtectionDecision>();

  for (let i = 0; i < count; i++) {
    const s = chains[i];
    if (baseKept[i] || s.closed) continue;

    interface EndpointContactInfo {
      chain: number;
      sharedColor: boolean;
      dot: number;
    }
    const endpointVertices: [number, number] = [s.startVertex, s.endVertex];
    const endpointDirections: [{ x: number; y: number }, { x: number; y: number }] = [
      leaveDirection(s.points, false, sx, sy),
      leaveDirection(s.points, true, sx, sy),
    ];
    const endpointContacts: [EndpointContactInfo[], EndpointContactInfo[]] = [[], []];

    const partners = new Set<number>();
    let keepSeparate = false;
    const crossStraightCandidates: Array<{ chain: number; endpoint: 0 | 1 }> = [];

    for (let ei = 0; ei < 2; ei++) {
      const epVertex = endpointVertices[ei];
      const epDir = endpointDirections[ei];
      const list = contactsByVertex.get(epVertex);
      if (!list) continue;
      for (const contact of list) {
        if (contact.chain === i) continue;
        const other = chains[contact.chain];
        const shared = sharesColor(s, other);
        const dot = epDir.x * contact.dir.x + epDir.y * contact.dir.y;
        endpointContacts[ei].push({ chain: contact.chain, sharedColor: shared, dot });
        if (!shared) continue;
        if (dot <= STRAIGHT_DOT_MAX) {
          /* Прямое продолжение границы через узел. */
          if (other.clusterIdx === s.clusterIdx) partners.add(contact.chain);
          else crossStraightCandidates.push({ chain: contact.chain, endpoint: ei as 0 | 1 });
        } else if (
          Math.abs(dot) <= CORNER_ABS_DOT_MAX &&
          options.vertexDegree(epVertex) === 4
        ) {
          /* Угол на 4-узле: часть контура общего цвета, но объединять
             (скруглять угол) нельзя — сохраняем отдельно. */
          keepSeparate = true;
        }
      }
    }

    /* Кросс-кластерный прямой фрагмент (clusterIdx иной, но цвет общий)
       объединять нельзя; сохраняем его отдельно только при доказательствах
       принадлежности значимому контуру: другой конец тоже примыкает к
       сохранённой границе общего цвета, либо фрагмент замыкает петлю через
       ту же сохранённую цепь, либо упирается в границу растра. Иначе —
       шумовой хвост, удаляется. */
    if (partners.size === 0 && !keepSeparate) {
      for (const cand of crossStraightCandidates) {
        const partnerChain = chains[cand.chain];
        const otherEpVertex = endpointVertices[1 - cand.endpoint];
        const loopClosure =
          (partnerChain.startVertex === s.startVertex &&
            partnerChain.endVertex === s.endVertex) ||
          (partnerChain.startVertex === s.endVertex &&
            partnerChain.endVertex === s.startVertex);
        const borderEnd = options.vertexDegree(otherEpVertex) === 1;
        const anchoredOtherEnd = endpointContacts[1 - cand.endpoint].some((c) => c.sharedColor);
        if (loopClosure || borderEnd || anchoredOtherEnd) {
          keepSeparate = true;
          break;
        }
      }
    }

    if (partners.size > 0 || keepSeparate) {
      decisions.set(i, {
        partners: [...partners].sort((a, b) => a - b),
        keepSeparate,
      });
    }
  }

  /* Граф объединений: рёбра только short → сохранённая open-цепь. */
  const mergeAdjacency = new Map<number, Set<number>>();
  const linkMerge = (a: number, b: number): void => {
    let sa = mergeAdjacency.get(a);
    if (!sa) {
      sa = new Set<number>();
      mergeAdjacency.set(a, sa);
    }
    sa.add(b);
    let sb = mergeAdjacency.get(b);
    if (!sb) {
      sb = new Set<number>();
      mergeAdjacency.set(b, sb);
    }
    sb.add(a);
  };
  for (const [shortIdx, decision] of decisions) {
    for (const partner of decision.partners) linkMerge(shortIdx, partner);
  }

  const mergedAt = new Map<number, JunctionBoundaryChain>();
  const removed = new Set<number>();
  const protectedSeparate = new Set<number>();
  for (const [shortIdx, decision] of decisions) {
    if (decision.partners.length === 0 && decision.keepSeparate) {
      protectedSeparate.add(shortIdx);
    }
  }

  /** Единственная общая вершина двух open-цепей (или null, если их 0/2/вырождено). */
  const sharedVertex = (a: JunctionBoundaryChain, b: JunctionBoundaryChain): number | null => {
    if (a.closed || b.closed) return null;
    if (a.startVertex === a.endVertex || b.startVertex === b.endVertex) return null;
    const common: number[] = [];
    if (b.startVertex === a.startVertex || b.endVertex === a.startVertex) {
      common.push(a.startVertex);
    }
    if (b.startVertex === a.endVertex || b.endVertex === a.endVertex) {
      if (!common.includes(a.endVertex)) common.push(a.endVertex);
    }
    return common.length === 1 ? common[0] : null;
  };

  const processedNodes = new Set<number>();
  const nodeIndices = [...mergeAdjacency.keys()].sort((a, b) => a - b);

  for (const startNode of nodeIndices) {
    if (processedNodes.has(startNode)) continue;

    /* Компонента связности по рёбрам объединения. */
    const component: number[] = [];
    const queue: number[] = [startNode];
    processedNodes.add(startNode);
    for (let qi = 0; qi < queue.length; qi++) {
      const cur = queue[qi];
      component.push(cur);
      for (const nb of mergeAdjacency.get(cur) ?? []) {
        if (!processedNodes.has(nb)) {
          processedNodes.add(nb);
          queue.push(nb);
        }
      }
    }
    component.sort((a, b) => a - b);

    const fallbackSeparate = (): void => {
      for (const idx of component) {
        if (decisions.has(idx)) protectedSeparate.add(idx);
      }
    };

    let validComponent = true;
    const degreeInComponent = new Map<number, number>();
    for (const idx of component) {
      const deg = (mergeAdjacency.get(idx) ?? new Set<number>()).size;
      degreeInComponent.set(idx, deg);
      const isShort = decisions.has(idx);
      const isKeptOpen = baseKept[idx] && !chains[idx].closed;
      if (isShort === isKeptOpen) {
        validComponent = false;
        break;
      }
    }
    if (!validComponent) {
      fallbackSeparate();
      continue;
    }

    /* Цикл (все степени 2) не объединяем — консервативно сохраняем отдельно. */
    if (component.every((idx) => degreeInComponent.get(idx) === 2)) {
      fallbackSeparate();
      continue;
    }

    const pathEnds = component.filter((idx) => degreeInComponent.get(idx) === 1);
    if (pathEnds.length !== 2) {
      fallbackSeparate();
      continue;
    }

    /* Детерминированный обход пути от меньшего endpoint-индекса. */
    const path: number[] = [];
    let prev = -1;
    let cur = Math.min(pathEnds[0], pathEnds[1]);
    let walkGuard = component.length + 2;
    while (walkGuard-- > 0) {
      path.push(cur);
      const nexts = [...(mergeAdjacency.get(cur) ?? [])].filter(
        (x) => x !== prev && !path.includes(x)
      );
      if (nexts.length === 0) break;
      if (nexts.length > 1) {
        validComponent = false;
        break;
      }
      prev = cur;
      cur = nexts[0];
    }
    if (!validComponent || path.length !== component.length) {
      fallbackSeparate();
      continue;
    }

    /* Все цепи компоненты должны быть одного clusterIdx (иначе merge небезопасен). */
    const cluster0 = chains[path[0]].clusterIdx;
    if (path.some((idx) => chains[idx].clusterIdx !== cluster0)) {
      fallbackSeparate();
      continue;
    }

    /* Ориентация цепей вдоль пути: каждая следующая начинается в конце предыдущей. */
    interface OrientedPiece {
      points: Point2D[];
      startVertex: number;
      endVertex: number;
    }
    const oriented: OrientedPiece[] = [];
    let ok = path.length >= 2;
    for (let k = 0; ok && k < path.length; k++) {
      const chain = chains[path[k]];
      if (k === 0) {
        const junction = sharedVertex(chain, chains[path[1]]);
        if (junction === null) {
          ok = false;
          break;
        }
        if (chain.endVertex === junction) {
          oriented.push({
            points: chain.points,
            startVertex: chain.startVertex,
            endVertex: chain.endVertex,
          });
        } else if (chain.startVertex === junction) {
          oriented.push({
            points: [...chain.points].reverse(),
            startVertex: chain.endVertex,
            endVertex: chain.startVertex,
          });
        } else {
          ok = false;
        }
      } else {
        const junction = sharedVertex(chains[path[k - 1]], chain);
        const prevPiece = oriented[k - 1];
        if (junction === null || prevPiece.endVertex !== junction) {
          ok = false;
          break;
        }
        if (chain.startVertex === junction) {
          oriented.push({
            points: chain.points,
            startVertex: chain.startVertex,
            endVertex: chain.endVertex,
          });
        } else if (chain.endVertex === junction) {
          oriented.push({
            points: [...chain.points].reverse(),
            startVertex: chain.endVertex,
            endVertex: chain.startVertex,
          });
        } else {
          ok = false;
        }
      }
    }

    let mergedPoints: Point2D[] = [];
    if (ok) {
      for (let k = 0; k < oriented.length && ok; k++) {
        const pts = oriented[k].points;
        if (k === 0) {
          mergedPoints = pts.slice();
        } else {
          const prevLast = mergedPoints[mergedPoints.length - 1];
          if (pts.length === 0 || pts[0].x !== prevLast.x || pts[0].y !== prevLast.y) {
            ok = false;
            break;
          }
          for (let pi = 1; pi < pts.length; pi++) mergedPoints.push(pts[pi]);
        }
      }
      if (ok) {
        if (mergedPoints.length < 2) ok = false;
        const seenVertices = new Set<string>();
        for (const p of mergedPoints) {
          const key = `${p.x},${p.y}`;
          if (seenVertices.has(key)) {
            /* Повтор вершины (самопересечение) — объединение небезопасно. */
            ok = false;
            break;
          }
          seenVertices.add(key);
        }
      }
    }

    if (!ok) {
      fallbackSeparate();
      continue;
    }

    const keptIndices = path.filter((idx) => baseKept[idx]);
    if (keptIndices.length === 0) {
      fallbackSeparate();
      continue;
    }
    const anchorIdx = Math.min(...keptIndices);
    const anchor = chains[anchorIdx];
    const mergedChain: JunctionBoundaryChain = {
      points: mergedPoints,
      closed: false,
      clusterIdx: anchor.clusterIdx,
      pairLo: anchor.pairLo,
      pairHi: anchor.pairHi,
      startVertex: oriented[0].startVertex,
      endVertex: oriented[oriented.length - 1].endVertex,
    };
    mergedAt.set(anchorIdx, mergedChain);
    for (const idx of component) {
      if (idx !== anchorIdx) removed.add(idx);
    }
  }

  const result: JunctionBoundaryChain[] = [];
  for (let i = 0; i < count; i++) {
    const merged = mergedAt.get(i);
    if (merged) {
      result.push(merged);
      continue;
    }
    if (removed.has(i)) continue;
    if (protectedSeparate.has(i)) {
      result.push(chains[i]);
      continue;
    }
    if (baseKept[i]) result.push(chains[i]);
  }
  return result;
}
