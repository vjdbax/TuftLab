/**
 * Юнит-тесты единой геометрии Preview / Stage (BUG-23-A):
 * логическая сцена, центр, aspect ratio, Keystone, DPR и round-trip указателя.
 */
import { describe, expect, it } from 'vitest';
import {
  computeCanvasSizes,
  normalizeProjectorDisplayInfo,
} from './projectorDisplay';
import {
  createDefaultProjectorCalibration,
  setProjectorCalibrationEnabled,
} from './projectorCalibration';
import type { ProjectorCalibrationState } from '../types';
import {
  computeProjectorFitZoom,
  createProjectorViewportGeometry,
  normalizeProjectorStageSize,
  projectorPointerToScenePoint,
  projectorPointerToSourcePoint,
  projectorScenePointToPointerPoint,
  projectorScenePointToViewportPoint,
  projectorViewportCenter,
  projectorViewportPointToScenePoint,
  resolveProjectorScreenStageSize,
  resolveProjectorStageSize,
} from './projectorGeometry';

const keystoneCalibration = (): ProjectorCalibrationState => ({
  enabled: true,
  showGrid: false,
  corners: [
    { x: 0.06, y: 0.04 },
    { x: 0.95, y: 0.03 },
    { x: 0.92, y: 0.97 },
    { x: 0.05, y: 0.92 },
  ],
});

const expectPointClose = (actual: { x: number; y: number } | null, expected: { x: number; y: number }, digits = 6): void => {
  expect(actual).not.toBeNull();
  expect(actual?.x).toBeCloseTo(expected.x, digits);
  expect(actual?.y).toBeCloseTo(expected.y, digits);
};

describe('BUG-23-A: логическая сцена и viewport', () => {
  it('resolveProjectorStageSize: bounds дисплея в DIP, fallback 1920×1080', () => {
    const display = normalizeProjectorDisplayInfo({
      id: 'd1',
      label: 'Экран 1',
      bounds: { x: 0, y: 0, width: 2560, height: 1440 },
      size: { width: 2560, height: 1440 },
      workArea: { x: 0, y: 0, width: 2560, height: 1400 },
      scaleFactor: 1.25,
      isPrimary: true,
    });
    expect(resolveProjectorStageSize(display)).toEqual({ width: 2560, height: 1440 });
    expect(resolveProjectorStageSize(null)).toEqual({ width: 1920, height: 1080 });
    expect(normalizeProjectorStageSize(-5, Number.NaN)).toEqual({ width: 1920, height: 1080 });
    expect(normalizeProjectorStageSize(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it('resolveProjectorScreenStageSize: экран Stage или viewport в fallback (jsdom)', () => {
    expect(resolveProjectorScreenStageSize(2048, 1280, { width: 1400, height: 878 })).toEqual({
      width: 2048,
      height: 1280,
    });
    expect(resolveProjectorScreenStageSize(0, 0, { width: 1024, height: 768 })).toEqual({
      width: 1024,
      height: 768,
    });
  });

  it('одинаковые logical coordinates для Preview и Stage', () => {
    const stage = { width: 1920, height: 1080 };
    const preview = createProjectorViewportGeometry(stage, { width: 600, height: 337.5 });
    const stageGeometry = createProjectorViewportGeometry(stage, stage);

    expect(preview.view.zoom).toBeCloseTo(0.3125);
    expect(stageGeometry.view.zoom).toBeCloseTo(1);

    const scenePoint = { x: 120, y: -80 };
    const previewViewportPoint = projectorScenePointToViewportPoint(preview, scenePoint);
    const stageViewportPoint = projectorScenePointToViewportPoint(stageGeometry, scenePoint);

    /* Одна и та же нормированная точка кадра в обоих viewport. */
    expect(previewViewportPoint.x / preview.viewportSize.width).toBeCloseTo(
      stageViewportPoint.x / stageGeometry.viewportSize.width,
    );
    expect(previewViewportPoint.y / preview.viewportSize.height).toBeCloseTo(
      stageViewportPoint.y / stageGeometry.viewportSize.height,
    );

    const calibration = createDefaultProjectorCalibration();
    const fromPreview = projectorPointerToScenePoint(
      calibration,
      preview,
      previewViewportPoint,
    );
    const fromStage = projectorPointerToScenePoint(
      calibration,
      stageGeometry,
      stageViewportPoint,
    );
    expectPointClose(fromPreview, scenePoint);
    expectPointClose(fromStage, scenePoint);
    expectPointClose(fromPreview, fromStage as { x: number; y: number });
  });

  it('совпадение центра сцены в Preview и Stage', () => {
    for (const viewport of [
      { width: 600, height: 400 },
      { width: 1200, height: 675 },
      { width: 1920, height: 1080 },
    ]) {
      const geometry = createProjectorViewportGeometry({ width: 1920, height: 1080 }, viewport);
      const center = projectorViewportCenter(geometry);
      expect(center).toEqual({ x: viewport.width / 2, y: viewport.height / 2 });
      expectPointClose(
        projectorPointerToScenePoint(createDefaultProjectorCalibration(), geometry, center),
        { x: 0, y: 0 },
      );
      expectPointClose(projectorScenePointToViewportPoint(geometry, { x: 0, y: 0 }), center);
    }
  });

  it('aspect ratio 16:9, 16:10 и квадратный экран: одинаковая нормированная картина', () => {
    const stageSizes = [
      { width: 1920, height: 1080 }, // 16:9
      { width: 1920, height: 1200 }, // 16:10
      { width: 1080, height: 1080 }, // 1:1
    ];
    const previewWidth = 640;
    const preview169 = createProjectorViewportGeometry(stageSizes[0], { width: 400, height: 225 });

    for (const stageSize of stageSizes) {
      const previewSize = {
        width: previewWidth,
        height: (previewWidth * stageSize.height) / stageSize.width,
      };
      const previewGeometry = createProjectorViewportGeometry(stageSize, previewSize);
      const stageGeometry = createProjectorViewportGeometry(stageSize, stageSize);
      expect(computeProjectorFitZoom(stageSize, previewSize)).toBeCloseTo(
        Math.min(previewSize.width / stageSize.width, previewSize.height / stageSize.height),
      );
      const pointer = { x: previewSize.width * 0.3, y: previewSize.height * 0.7 };
      const fromDisplay = projectorPointerToScenePoint(
        createDefaultProjectorCalibration(),
        previewGeometry,
        pointer,
      );
      const stagePointer = {
        x: stageSize.width * 0.3,
        y: stageSize.height * 0.7,
      };
      const fromStage = projectorPointerToScenePoint(
        createDefaultProjectorCalibration(),
        stageGeometry,
        stagePointer,
      );
      expectPointClose(fromDisplay, fromStage as { x: number; y: number });
    }
    /* Базовое 16:9 превью остаётся валидным. */
    expect(preview169.view.zoom).toBeCloseTo(400 / 1920);
  });

  it('разные размеры Preview дают одинаковые логические координаты', () => {
    const stage = { width: 1920, height: 1080 };
    const calibration = createDefaultProjectorCalibration();
    const reference = (() => {
      const geometry = createProjectorViewportGeometry(stage, { width: 320, height: 180 });
      return projectorPointerToScenePoint(calibration, geometry, {
        x: 320 * 0.25,
        y: 180 * 0.75,
      });
    })();
    for (const preview of [
      { width: 320, height: 180 },
      { width: 800, height: 450 },
      { width: 1280, height: 720 },
    ]) {
      const geometry = createProjectorViewportGeometry(stage, preview);
      expect(geometry.view.zoom).toBeCloseTo(preview.width / 1920);
      const point = projectorPointerToScenePoint(calibration, geometry, {
        x: preview.width * 0.25,
        y: preview.height * 0.75,
      });
      expectPointClose(point, reference as { x: number; y: number });
      /* И обратно: логическая точка → та же нормированная точка превью. */
      const viewportPoint = projectorScenePointToViewportPoint(
        geometry,
        reference as { x: number; y: number },
      );
      expect(viewportPoint.x / preview.width).toBeCloseTo(0.25);
      expect(viewportPoint.y / preview.height).toBeCloseTo(0.75);
    }
  });

  it('разные DPR не меняют логические координаты и визуальный масштаб', () => {
    const stage = { width: 1920, height: 1080 };
    const cssViewport = { width: 640, height: 360 };
    const geometry = createProjectorViewportGeometry(stage, cssViewport);
    const calibration = createDefaultProjectorCalibration();
    const point = { x: 200, y: 100 };
    const scenePoint = projectorPointerToScenePoint(calibration, geometry, point);
    expectPointClose(scenePoint, {
      x: (point.x - cssViewport.width / 2) * 3,
      y: (point.y - cssViewport.height / 2) * 3,
    });

    for (const dpr of [1, 1.25, 1.5, 2]) {
      const sizes = computeCanvasSizes(cssViewport.width, cssViewport.height, dpr);
      expect(sizes.cssWidth).toBe(cssViewport.width);
      expect(sizes.cssHeight).toBe(cssViewport.height);
      expect(sizes.pixelWidth / sizes.dpr).toBeCloseTo(cssViewport.width, 5);
      expect(sizes.pixelHeight / sizes.dpr).toBeCloseTo(cssViewport.height, 5);
      /* Геометрия оперирует CSS px: DPR не влияет на результат. */
      const viewportPoint = projectorScenePointToViewportPoint(
        geometry,
        scenePoint as { x: number; y: number },
      );
      expectPointClose(viewportPoint, point);
      expect(viewportPoint.x / sizes.cssWidth).toBeCloseTo(point.x / cssViewport.width);
    }
  });

  it('Keystone выключен и включён: round-trip pointer → scene → pointer', () => {
    const stage = { width: 1920, height: 1080 };
    const geometries = [
      createProjectorViewportGeometry(stage, { width: 640, height: 360 }), // Preview
      createProjectorViewportGeometry(stage, stage), // Stage borderless
      createProjectorViewportGeometry(stage, { width: 1200, height: 675 }), // Preview large
    ];
    const calibrations = [
      createDefaultProjectorCalibration(),
      setProjectorCalibrationEnabled(createDefaultProjectorCalibration(), true),
      keystoneCalibration(),
    ];
    for (const calibration of calibrations) {
      for (const geometry of geometries) {
        for (const fraction of [
          { x: 0.5, y: 0.5 },
          { x: 0.25, y: 0.3 },
          { x: 0.72, y: 0.64 },
          { x: 0.4, y: 0.8 },
        ]) {
          const pointer = {
            x: geometry.viewportSize.width * fraction.x,
            y: geometry.viewportSize.height * fraction.y,
          };
          const source = projectorPointerToSourcePoint(calibration, geometry, pointer);
          expect(source).not.toBeNull();
          const scenePoint = projectorPointerToScenePoint(calibration, geometry, pointer);
          expect(scenePoint).not.toBeNull();
          const back = projectorScenePointToPointerPoint(
            calibration,
            geometry,
            scenePoint as { x: number; y: number },
          );
          expectPointClose(back, pointer, 4);
        }
      }
    }
  });

  it('Keystone включён: Preview и Stage дают одинаковые логические координаты', () => {
    const calibration = keystoneCalibration();
    const stageSize = { width: 1920, height: 1080 };
    const preview = createProjectorViewportGeometry(stageSize, { width: 600, height: 337.5 });
    const stage = createProjectorViewportGeometry(stageSize, stageSize);
    for (const fraction of [
      { x: 0.5, y: 0.5 },
      { x: 0.3, y: 0.4 },
      { x: 0.75, y: 0.6 },
    ]) {
      const fromPreview = projectorPointerToScenePoint(calibration, preview, {
        x: preview.viewportSize.width * fraction.x,
        y: preview.viewportSize.height * fraction.y,
      });
      const fromStage = projectorPointerToScenePoint(calibration, stage, {
        x: stage.viewportSize.width * fraction.x,
        y: stage.viewportSize.height * fraction.y,
      });
      expectPointClose(fromPreview, fromStage as { x: number; y: number }, 4);
    }
  });

  it('resize viewport не меняет логические координаты и геометрию слоя', () => {
    const stage = { width: 1920, height: 1080 };
    const layer = { id: 'layer-1', x: 140, y: -60, scale: 0.8, rotationDeg: 15, isMirrored: true };
    const frozen = JSON.stringify(layer);
    const calibration = createDefaultProjectorCalibration();

    const small = createProjectorViewportGeometry(stage, { width: 400, height: 225 });
    const large = createProjectorViewportGeometry(stage, { width: 1000, height: 562.5 });
    const smallScene = projectorPointerToScenePoint(calibration, small, {
      x: 400 * 0.25,
      y: 225 * 0.75,
    });
    const largeScene = projectorPointerToScenePoint(calibration, large, {
      x: 1000 * 0.25,
      y: 562.5 * 0.75,
    });
    expectPointClose(smallScene, largeScene as { x: number; y: number });
    expectPointClose(smallScene, { x: (0.25 - 0.5) * 1920, y: (0.75 - 0.5) * 1080 });
    expect(JSON.stringify(layer)).toBe(frozen);
  });

  it('viewport другого aspect ratio (окно Stage): вписывание с letterbox и центр сцены', () => {
    const stage = { width: 1920, height: 1080 };
    const square = createProjectorViewportGeometry(stage, { width: 1000, height: 1000 });
    expect(square.view.zoom).toBeCloseTo(1000 / 1920);
    expect(projectorViewportCenter(square)).toEqual({ x: 500, y: 500 });
    /* Левый/правый край логической сцены совпадает с краями окна по ширине. */
    expectPointClose(projectorScenePointToViewportPoint(square, { x: -960, y: 0 }), {
      x: 0,
      y: 500,
    });
    expectPointClose(projectorScenePointToViewportPoint(square, { x: 960, y: 0 }), {
      x: 1000,
      y: 500,
    });
    /* Верх/низ сцены — внутри окна (letterbox 218.75 px сверху и снизу). */
    expectPointClose(projectorScenePointToViewportPoint(square, { x: 0, y: -540 }), {
      x: 500,
      y: 218.75,
    });
    expectPointClose(
      projectorViewportPointToScenePoint(square, { x: 500, y: 500 }),
      { x: 0, y: 0 },
    );
  });
});
