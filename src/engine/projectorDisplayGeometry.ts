/**
 * Чистая логика отслеживания фактического дисплея Stage Window (BUG-23).
 *
 * Main определяет дисплей под окном проекции (screen.getDisplayMatching),
 * передаёт в Stage bounds DIP + scaleFactor и дедуплицирует уведомления:
 * - перемещение внутри того же дисплея не вызывает обновлений;
 * - смена дисплея/разрешения/масштаба или bounds текущего дисплея — вызывает;
 * - повторные одинаковые уведомления отбрасываются (нет IPC-эха и лишних
 *   перерисовок).
 *
 * Модуль не зависит от Electron/React и покрывается unit-тестами.
 */
import type { ProjectorRectLike, ProjectorStageDisplayGeometry } from '../types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Создаёт нормализованную геометрию дисплея Stage.
 * Некорректные id/bounds возвращают null; scaleFactor < 0/NaN → 1.
 */
export function createProjectorStageDisplayGeometry(
  displayId: unknown,
  bounds: unknown,
  scaleFactor: unknown,
): ProjectorStageDisplayGeometry | null {
  if (typeof displayId !== 'string' || displayId.length === 0) return null;
  if (!isRecord(bounds)) return null;
  const x = finiteNumber(bounds.x);
  const y = finiteNumber(bounds.y);
  const width = finiteNumber(bounds.width);
  const height = finiteNumber(bounds.height);
  if (x === null || y === null || width === null || height === null) return null;
  if (!(width > 0) || !(height > 0)) return null;
  const rawScale = finiteNumber(scaleFactor);
  const safeScale = rawScale !== null && rawScale > 0 ? rawScale : 1;
  const normalizedBounds: ProjectorRectLike = { x, y, width, height };
  return { displayId, bounds: normalizedBounds, scaleFactor: safeScale };
}

/** Безопасно нормализует геометрию из IPC/события. */
export function normalizeProjectorStageDisplayGeometry(
  raw: unknown,
): ProjectorStageDisplayGeometry | null {
  if (!isRecord(raw)) return null;
  return createProjectorStageDisplayGeometry(raw.displayId, raw.bounds, raw.scaleFactor);
}

/**
 * Семантическое равенство геометрии: displayId, bounds (x/y/width/height)
 * и scaleFactor. Разные позиции окна внутри одного дисплея в payload не
 * входят, поэтому не считаются изменением.
 */
export function sameProjectorStageDisplayGeometry(
  a: ProjectorStageDisplayGeometry | null | undefined,
  b: ProjectorStageDisplayGeometry | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.displayId === b.displayId &&
    a.bounds.x === b.bounds.x &&
    a.bounds.y === b.bounds.y &&
    a.bounds.width === b.bounds.width &&
    a.bounds.height === b.bounds.height &&
    a.scaleFactor === b.scaleFactor
  );
}

/** Решение об обновлении геометрии Stage. */
export interface ProjectorStageGeometryUpdateDecision {
  /** Нужно ли отправить/применить новое значение (false — дубликат). */
  changed: boolean;
  /** Актуальная геометрия (прежняя при дубликате/ошибке). */
  geometry: ProjectorStageDisplayGeometry | null;
}

/**
 * Решает, изменилась ли фактическая геометрия дисплея Stage.
 * Повторные одинаковые значения (или некорректный payload) не вызывают
 * обновлений; первое валидное значение всегда считается изменением.
 */
export function decideProjectorStageGeometryUpdate(
  previous: ProjectorStageDisplayGeometry | null,
  incoming: unknown,
): ProjectorStageGeometryUpdateDecision {
  const next = normalizeProjectorStageDisplayGeometry(incoming);
  if (!next) return { changed: false, geometry: previous };
  if (previous && sameProjectorStageDisplayGeometry(previous, next)) {
    return { changed: false, geometry: previous };
  }
  return { changed: true, geometry: next };
}
