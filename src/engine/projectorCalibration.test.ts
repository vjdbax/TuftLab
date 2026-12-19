/**
 * Юнит-тесты калибровки проектора (BUG-15):
 * четырёхточечная гомография, валидация четырёхугольника, границы,
 * нормализация сохранённого состояния и совместимость со старыми сценами.
 */
import { describe, expect, it } from 'vitest';
import {
  applyHomography,
  computeHomography,
  computeProjectorHomography,
  createDefaultProjectorCalibration,
  createDefaultProjectorCorners,
  invertHomography,
  isIdentityProjectorCorners,
  isValidProjectorQuad,
  moveProjectorCorner,
  normalizeProjectorCalibration,
  projectSourcePointToScreen,
  projectorCalibrationMatrix,
  projectorWarpCssTransform,
  resetProjectorCalibration,
  sameProjectorCalibration,
  screenPointToSourcePoint,
  setProjectorCalibrationEnabled,
  setProjectorCalibrationGrid,
} from './projectorCalibration';
import {
  createEmptyProjectorScene,
  createProjectorLayer,
  drawProjectorScene,
  normalizeProjectorScene,
  setProjectorBackground,
  toggleProjectorOverlayUi,
  updateProjectorLayer,
} from './projectorScene';
import type {
  ProjectorCalibrationCorners,
  ProjectorCalibrationPoint,
  ProjectorCalibrationState,
} from '../types';

function makeCorners(
  points: readonly [number, number][],
): ProjectorCalibrationCorners {
  return points.map(([x, y]) => ({ x, y })) as ProjectorCalibrationCorners;
}

function makeCalibration(
  corners: ProjectorCalibrationCorners,
  enabled = true,
  showGrid = false,
): ProjectorCalibrationState {
  return { enabled, showGrid, corners };
}

function lineIntersection(
  a: ProjectorCalibrationPoint,
  b: ProjectorCalibrationPoint,
  c: ProjectorCalibrationPoint,
  d: ProjectorCalibrationPoint,
): ProjectorCalibrationPoint {
  const r = { x: b.x - a.x, y: b.y - a.y };
  const s = { x: d.x - c.x, y: d.y - c.y };
  const denominator = r.x * s.y - r.y * s.x;
  const t = ((c.x - a.x) * s.y - (c.y - a.y) * s.x) / denominator;
  return { x: a.x + t * r.x, y: a.y + t * r.y };
}

describe('projectorCalibration: исходное состояние и валидация', () => {
  it('начальные четыре угла образуют исходный прямоугольник', () => {
    const corners = createDefaultProjectorCorners();
    expect(corners).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ]);
    expect(isIdentityProjectorCorners(corners)).toBe(true);
    expect(isValidProjectorQuad(corners)).toBe(true);

    const calibration = createDefaultProjectorCalibration();
    expect(calibration.enabled).toBe(false);
    expect(calibration.showGrid).toBe(false);
    expect(calibration.corners).toEqual(corners);
  });

  it('прямоугольник без коррекции не меняет изображение', () => {
    const disabled = createDefaultProjectorCalibration();
    expect(projectorCalibrationMatrix(disabled)).toBeNull();
    expect(projectSourcePointToScreen(disabled, { x: 25, y: 75 }, 200, 100)).toEqual({
      x: 25,
      y: 75,
    });
    expect(screenPointToSourcePoint(disabled, { x: 123, y: 45 }, 200, 100)).toEqual({
      x: 123,
      y: 45,
    });
    expect(projectorWarpCssTransform(disabled, 200, 100)).toBeNull();

    const enabledIdentity = setProjectorCalibrationEnabled(disabled, true);
    expect(enabledIdentity.enabled).toBe(true);
    expect(isIdentityProjectorCorners(enabledIdentity.corners)).toBe(true);
    expect(projectorCalibrationMatrix(enabledIdentity)).toEqual([
      1, 0, 0, 0, 1, 0, 0, 0, 1,
    ]);
    expect(projectSourcePointToScreen(enabledIdentity, { x: 50, y: 25 }, 200, 100)).toEqual({
      x: 50,
      y: 25,
    });
    expect(projectorWarpCssTransform(enabledIdentity, 200, 100)).toBeNull();
  });

  it('все четыре угла можно смещать независимо', () => {
    const base = createDefaultProjectorCalibration();
    const targets: ProjectorCalibrationPoint[] = [
      { x: 0.1, y: 0.1 },
      { x: 0.9, y: 0.1 },
      { x: 0.9, y: 0.9 },
      { x: 0.1, y: 0.9 },
    ];
    for (let index = 0; index < 4; index++) {
      const moved = moveProjectorCorner(base, index, targets[index]);
      expect(moved).not.toBe(base);
      expect(moved.corners[index]).toEqual(targets[index]);
      for (let other = 0; other < 4; other++) {
        if (other !== index) {
          expect(moved.corners[other]).toEqual(base.corners[other]);
        }
      }
      expect(isValidProjectorQuad(moved.corners)).toBe(true);
    }
  });

  it('допустимые границы: координаты зажимаются в [0,1], невалидные углы не принимаются', () => {
    const base = createDefaultProjectorCalibration();
    const clamped = moveProjectorCorner(base, 0, { x: -5, y: 0.2 });
    expect(clamped.corners[0]).toEqual({ x: 0, y: 0.2 });
    expect(isValidProjectorQuad(clamped.corners)).toBe(true);

    expect(isValidProjectorQuad(makeCorners([[-0.01, 0], [1, 0], [1, 1], [0, 1]]))).toBe(false);
    expect(isValidProjectorQuad(makeCorners([[0, 0], [1.01, 0], [1, 1], [0, 1]]))).toBe(false);
    expect(isValidProjectorQuad(makeCorners([[0, 0], [1, 0], [1, 1], [0, 1.01]]))).toBe(false);

    // Точка вне области коррекции при включённой трапеции → null.
    const trapezoid = makeCalibration(makeCorners([[0.2, 0], [0.8, 0], [1, 1], [0, 1]]));
    expect(screenPointToSourcePoint(trapezoid, { x: 5, y: 50 }, 100, 100)).toBeNull();
    expect(screenPointToSourcePoint(trapezoid, { x: 50, y: 50 }, 100, 100)).not.toBeNull();
  });

  it('защита от вырожденных четырёхугольников', () => {
    const degenerate = makeCorners([[0, 0], [0.5, 0.5], [1, 1], [0, 1]]);
    expect(isValidProjectorQuad(degenerate)).toBe(false);
    expect(computeProjectorHomography(degenerate)).toBeNull();

    const duplicate = makeCorners([[0, 0], [0, 0], [1, 1], [0, 1]]);
    expect(isValidProjectorQuad(duplicate)).toBe(false);

    const base = createDefaultProjectorCalibration();
    const movedToDuplicate = moveProjectorCorner(base, 0, { x: 1, y: 0 });
    expect(movedToDuplicate).toBe(base);
    expect(movedToDuplicate.corners).toEqual(base.corners);
  });

  it('защита от самопересечения и инвертирования', () => {
    const bowtie = makeCorners([[0, 0], [1, 1], [1, 0], [0, 1]]);
    expect(isValidProjectorQuad(bowtie)).toBe(false);
    expect(computeProjectorHomography(bowtie)).toBeNull();

    // Перемещение верхнего правого угла за нижнюю сторону ломает порядок.
    const base = createDefaultProjectorCalibration();
    const crossed = moveProjectorCorner(base, 1, { x: 0.5, y: 1.0 });
    expect(crossed).toBe(base);
    expect(crossed.corners[1]).toEqual({ x: 1, y: 0 });
  });

  it('защита от NaN и Infinity', () => {
    const bad = makeCorners([[NaN, 0], [1, 0], [1, 1], [0, 1]]);
    expect(isValidProjectorQuad(bad)).toBe(false);
    const infinity = makeCorners([[0, 0], [Infinity, 0], [1, 1], [0, 1]]);
    expect(isValidProjectorQuad(infinity)).toBe(false);
    expect(computeProjectorHomography(bad)).toBeNull();
    const unitSquare: ProjectorCalibrationPoint[] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    expect(computeHomography(unitSquare, infinity)).toBeNull();

    const base = createDefaultProjectorCalibration();
    const movedNan = moveProjectorCorner(base, 0, { x: NaN, y: 0.2 });
    expect(movedNan).toBe(base);
    const movedInf = moveProjectorCorner(base, 0, { x: 0.2, y: Infinity });
    expect(movedInf).toBe(base);

    const normalized = normalizeProjectorCalibration({
      enabled: true,
      showGrid: false,
      corners: [
        { x: NaN, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
    });
    expect(normalized.corners.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(
      true,
    );
    expect(normalized.corners).toEqual(createDefaultProjectorCorners());
  });
});

describe('projectorCalibration: перспективная гомография', () => {
  const trapezoidCorners = makeCorners([[0.2, 0], [0.8, 0], [1, 1], [0, 1]]);

  it('проверка преобразования для симметричной трапеции (центр и внутренние точки)', () => {
    const matrix = computeProjectorHomography(trapezoidCorners);
    expect(matrix).not.toBeNull();
    if (!matrix) return;

    // Все четыре угла единичного квадрата переходят ровно в заданные углы.
    const sourceCorners: ProjectorCalibrationPoint[] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    for (let i = 0; i < 4; i++) {
      const mapped = applyHomography(matrix, sourceCorners[i]);
      expect(mapped).not.toBeNull();
      expect(mapped?.x).toBeCloseTo(trapezoidCorners[i].x, 9);
      expect(mapped?.y).toBeCloseTo(trapezoidCorners[i].y, 9);
    }

    // Аналитическая проверка: y' = 0.6v / (1 - 0.4v),
    // x' = (0.6u - 0.2v + 0.2) / (1 - 0.4v).
    const center = applyHomography(matrix, { x: 0.5, y: 0.5 });
    expect(center).not.toBeNull();
    expect(center?.x).toBeCloseTo(0.5, 9);
    expect(center?.y).toBeCloseTo(0.375, 9);

    const internal = applyHomography(matrix, { x: 0.25, y: 0.5 });
    expect(internal).not.toBeNull();
    expect(internal?.x).toBeCloseTo(0.3125, 9);
    expect(internal?.y).toBeCloseTo(0.375, 9);
    expect(isValidProjectorQuad(trapezoidCorners)).toBe(true);
  });

  it('несимметричный четырёхугольник: углы, центр и обратное преобразование', () => {
    const corners = makeCorners([[0.1, 0.1], [0.9, 0.05], [1, 0.9], [0.05, 1]]);
    expect(isValidProjectorQuad(corners)).toBe(true);
    const matrix = computeProjectorHomography(corners);
    expect(matrix).not.toBeNull();
    if (!matrix) return;

    const sourceCorners: ProjectorCalibrationPoint[] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    for (let i = 0; i < 4; i++) {
      const mapped = applyHomography(matrix, sourceCorners[i]);
      expect(mapped?.x).toBeCloseTo(corners[i].x, 9);
      expect(mapped?.y).toBeCloseTo(corners[i].y, 9);
    }

    // Центр квадрата — пересечение диагоналей; гомография сохраняет прямые
    // и точки пересечения, поэтому образ центра = пересечение диагоналей квада.
    const expectedCenter = lineIntersection(corners[0], corners[2], corners[1], corners[3]);
    const center = applyHomography(matrix, { x: 0.5, y: 0.5 });
    expect(center).not.toBeNull();
    expect(center?.x).toBeCloseTo(expectedCenter.x, 8);
    expect(center?.y).toBeCloseTo(expectedCenter.y, 8);

    // Внутренняя контрольная точка (0.25, 0.75) и обратное преобразование.
    const internal = { x: 0.25, y: 0.75 };
    const mappedInternal = applyHomography(matrix, internal);
    expect(mappedInternal).not.toBeNull();
    const inverse = invertHomography(matrix);
    expect(inverse).not.toBeNull();
    if (!inverse || !mappedInternal) return;
    const restored = applyHomography(inverse, mappedInternal);
    expect(restored?.x).toBeCloseTo(internal.x, 9);
    expect(restored?.y).toBeCloseTo(internal.y, 9);
  });

  it('projectSourcePointToScreen и screenPointToSourcePoint согласованы с гомографией', () => {
    const calibration = makeCalibration(trapezoidCorners);
    const width = 200;
    const height = 100;
    const mapped = projectSourcePointToScreen(calibration, { x: 100, y: 50 }, width, height);
    expect(mapped?.x).toBeCloseTo(100, 9);
    expect(mapped?.y).toBeCloseTo(37.5, 9);
    const restored = screenPointToSourcePoint(calibration, mapped!, width, height);
    expect(restored?.x).toBeCloseTo(100, 9);
    expect(restored?.y).toBeCloseTo(50, 9);

    const css = projectorWarpCssTransform(calibration, width, height);
    expect(css).not.toBeNull();
    expect(css?.startsWith('matrix3d(')).toBe(true);
    expect(css?.split(',').every((value) => Number.isFinite(Number(value.replace(/[^\d.eE+-]/g, ''))))).toBe(true);
  });
});

describe('projectorCalibration: нормализация и сохранение', () => {
  it('нормализация некорректного сохранённого состояния → безопасный прямоугольник', () => {
    const invalid = normalizeProjectorCalibration({
      enabled: true,
      showGrid: true,
      corners: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: 1, y: 0 },
        { x: 0, y: 1 },
      ],
    });
    expect(invalid.enabled).toBe(true);
    expect(invalid.showGrid).toBe(true);
    expect(invalid.corners).toEqual(createDefaultProjectorCorners());

    const missing = normalizeProjectorCalibration({ enabled: 'yes', showGrid: 1 });
    expect(missing).toEqual(createDefaultProjectorCalibration());
    expect(normalizeProjectorCalibration(undefined)).toEqual(createDefaultProjectorCalibration());
    expect(normalizeProjectorCalibration('garbage')).toEqual(createDefaultProjectorCalibration());

    const clamped = normalizeProjectorCalibration({
      enabled: false,
      corners: [
        { x: -2, y: -1 },
        { x: 2, y: 0 },
        { x: 1.5, y: 1.5 },
        { x: 0, y: 2 },
      ],
    });
    expect(clamped.corners).toEqual(createDefaultProjectorCorners());
  });

  it('восстановление настроек калибровки и независимые переключатели', () => {
    const corners = makeCorners([[0.1, 0.05], [0.9, 0.1], [0.95, 0.9], [0.05, 0.95]]);
    const saved: ProjectorCalibrationState = { enabled: true, showGrid: true, corners };
    const normalized = normalizeProjectorCalibration(
      JSON.parse(JSON.stringify(saved)) as unknown,
    );
    expect(normalized).toEqual(saved);
    expect(sameProjectorCalibration(saved, normalized)).toBe(true);
    expect(isValidProjectorQuad(normalized.corners)).toBe(true);

    const gridOff = setProjectorCalibrationGrid(normalized, false);
    expect(gridOff).toEqual({ enabled: true, showGrid: false, corners });
    const disabled = setProjectorCalibrationEnabled(gridOff, false);
    expect(disabled).toEqual({ enabled: false, showGrid: false, corners });
    expect(sameProjectorCalibration(disabled, gridOff)).toBe(false);

    const reset = resetProjectorCalibration(normalized);
    expect(reset.corners).toEqual(createDefaultProjectorCorners());
    expect(reset.enabled).toBe(true);
    expect(reset.showGrid).toBe(true);
    expect(sameProjectorCalibration(reset, normalized)).toBe(false);
  });

  it('калибровочная сетка рисуется только при включённом showGrid', () => {
    const makeCtx = (): {
      ctx: CanvasRenderingContext2D;
      counts: { stroke: number; strokeRect: number };
    } => {
      const counts = { stroke: 0, strokeRect: 0 };
      const target = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        save: () => undefined,
        restore: () => undefined,
        fillRect: () => undefined,
        translate: () => undefined,
        scale: () => undefined,
        beginPath: () => undefined,
        moveTo: () => undefined,
        lineTo: () => undefined,
        stroke: () => {
          counts.stroke++;
        },
        strokeRect: () => {
          counts.strokeRect++;
        },
      };
      return { ctx: target as unknown as CanvasRenderingContext2D, counts };
    };

    const baseScene = createEmptyProjectorScene();
    const off = makeCtx();
    drawProjectorScene({
      ctx: off.ctx,
      scene: baseScene,
      width: 400,
      height: 300,
      view: { zoom: 1, panX: 0, panY: 0 },
      imageFor: () => null,
    });
    expect(off.counts.stroke).toBe(0);
    expect(off.counts.strokeRect).toBe(0);

    const withGrid = makeCtx();
    drawProjectorScene({
      ctx: withGrid.ctx,
      scene: {
        ...baseScene,
        calibration: setProjectorCalibrationGrid(baseScene.calibration, true),
      },
      width: 400,
      height: 300,
      view: { zoom: 1, panX: 0, panY: 0 },
      imageFor: () => null,
    });
    expect(withGrid.counts.stroke).toBeGreaterThan(0);
    expect(withGrid.counts.strokeRect).toBe(1);
  });

  it('настройки калибровки не теряются при обычных обновлениях сцены', () => {
    const calibration = makeCalibration(
      makeCorners([[0.05, 0.05], [0.95, 0.05], [1, 1], [0, 1]]),
      true,
      true,
    );
    const layer = createProjectorLayer({
      id: 'layer-1',
      name: 'Слой',
      originalDataUrl: 'data:,x',
    });
    const scene = {
      ...createEmptyProjectorScene(),
      calibration,
      layers: [layer],
      activeLayerId: layer.id,
    };

    const moved = updateProjectorLayer(scene, 'layer-1', { x: 42, scale: 1.5 });
    expect(moved.calibration).toEqual(calibration);
    expect(setProjectorBackground(moved, 'white').calibration).toEqual(calibration);
    expect(toggleProjectorOverlayUi(moved).calibration).toEqual(calibration);
  });

  it('совместимость со старыми состояниями без полей калибровки', () => {
    const oldScene = normalizeProjectorScene({
      background: 'black',
      hideOverlayUi: false,
      layers: [],
      activeLayerId: null,
    });
    expect(oldScene).not.toBeNull();
    expect(oldScene?.calibration).toEqual(createDefaultProjectorCalibration());
    expect(createEmptyProjectorScene().calibration).toEqual(
      createDefaultProjectorCalibration(),
    );

    const invalidCalibrationScene = normalizeProjectorScene({
      background: 'black',
      layers: [],
      activeLayerId: null,
      calibration: {
        enabled: true,
        showGrid: true,
        corners: [{ x: NaN, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }],
      },
    });
    expect(invalidCalibrationScene?.calibration.enabled).toBe(true);
    expect(invalidCalibrationScene?.calibration.showGrid).toBe(true);
    expect(invalidCalibrationScene?.calibration.corners).toEqual(
      createDefaultProjectorCorners(),
    );

    const savedScene = normalizeProjectorScene({
      ...createEmptyProjectorScene(),
      calibration: {
        enabled: true,
        showGrid: false,
        corners: [[0.05, 0.05], [0.95, 0.05], [1, 1], [0, 1]].map(([x, y]) => ({ x, y })),
      },
    });
    expect(savedScene?.calibration.enabled).toBe(true);
    expect(savedScene?.calibration.showGrid).toBe(false);
    expect(savedScene?.calibration.corners[0]).toEqual({ x: 0.05, y: 0.05 });
  });
});
