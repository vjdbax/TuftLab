/**
 * Юнит-тесты BUG-19: геометрия дисплеев и окна проектора, HiDPI canvas,
 * синхронизация и отрисовка разметки на выходном полотне.
 */
import { describe, expect, it } from 'vitest';
import {
  computeCanvasSizes,
  computeProjectorWindowGeometry,
  formatAspectRatio,
  getDisplayAspectRatio,
  isRectVisibleOnAnyDisplay,
  normalizeProjectorDisplayInfo,
  readProjectorViewport,
  resolveProjectorDisplay,
  sameProjectorViewport,
} from './projectorDisplay';
import {
  computeProjectorHomography,
  projectorWarpCssTransform,
  projectSourcePointToScreen,
  screenPointToSourcePoint,
  setProjectorCalibrationGrid,
  setProjectorCalibrationEnabled,
} from './projectorCalibration';
import { createDefaultGuideSettings } from './guideOverlay';
import {
  createEmptyProjectorScene,
  createProjectorLayer,
  drawProjectorScene,
  hitTestProjectorLayer,
  normalizeProjectorScene,
  updateProjectorLayer,
} from './projectorScene';
import type { ProjectorDisplayInfo, ProjectorSceneState } from '../types';

function makeDisplay(overrides: Partial<ProjectorDisplayInfo> = {}): ProjectorDisplayInfo {
  const bounds = overrides.bounds ?? { x: 0, y: 0, width: 1920, height: 1080 };
  const size = overrides.size ?? { width: bounds.width, height: bounds.height };
  return {
    id: 'display-1',
    label: 'Основной экран',
    bounds,
    size,
    workArea: overrides.workArea ?? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height - 40 },
    scaleFactor: 1,
    isPrimary: true,
    ...overrides,
  };
}

describe('BUG-19: геометрия дисплеев', () => {
  it('получает размеры выбранного дисплея и нормализует старые данные IPC', () => {
    const first = makeDisplay({ id: '1', label: 'Экран 1' });
    const second = makeDisplay({
      id: '2',
      label: 'Проектор',
      bounds: { x: 1920, y: 0, width: 1600, height: 1200 },
      size: { width: 1600, height: 1200 },
      workArea: { x: 1920, y: 0, width: 1600, height: 1160 },
      scaleFactor: 1.25,
      isPrimary: false,
    });
    expect(resolveProjectorDisplay([first, second], '2')?.size).toEqual({
      width: 1600,
      height: 1200,
    });
    expect(resolveProjectorDisplay([first, second], '2')?.scaleFactor).toBe(1.25);
    expect(resolveProjectorDisplay([first, second], '2')?.workArea.height).toBe(1160);

    // Старый ответ без size/workArea/scaleFactor выводит их из bounds.
    const legacy = normalizeProjectorDisplayInfo({
      id: 'legacy',
      label: 'Старый экран',
      bounds: { x: 0, y: 0, width: 1366, height: 768 },
      isPrimary: true,
    });
    expect(legacy).not.toBeNull();
    expect(legacy?.size).toEqual({ width: 1366, height: 768 });
    expect(legacy?.workArea).toEqual({ x: 0, y: 0, width: 1366, height: 768 });
    expect(legacy?.scaleFactor).toBe(1);
    expect(normalizeProjectorDisplayInfo({ id: '', bounds: {} })).toBeNull();
    expect(normalizeProjectorDisplayInfo(null)).toBeNull();
  });

  it('правильно определяет соотношение сторон и формат (16:9, 4:3, 21:9)', () => {
    expect(getDisplayAspectRatio(makeDisplay())).toBeCloseTo(16 / 9, 8);
    expect(formatAspectRatio(makeDisplay())).toBe('16:9');

    const fourThree = makeDisplay({
      bounds: { x: 0, y: 0, width: 1600, height: 1200 },
      size: { width: 1600, height: 1200 },
    });
    expect(getDisplayAspectRatio(fourThree)).toBeCloseTo(4 / 3, 8);
    expect(formatAspectRatio(fourThree)).toBe('4:3');

    const ultrawide = makeDisplay({
      bounds: { x: 0, y: 0, width: 3440, height: 1440 },
      size: { width: 3440, height: 1440 },
    });
    expect(getDisplayAspectRatio(ultrawide)).toBeCloseTo(3440 / 1440, 8);
    expect(formatAspectRatio(ultrawide)).toBe('21:9');
  });

  it('переключение между двумя дисплеями меняет геометрию окна и полотна', () => {
    const first = makeDisplay({
      id: '1',
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    });
    const second = makeDisplay({
      id: '2',
      isPrimary: false,
      bounds: { x: 1920, y: 0, width: 1600, height: 1200 },
      size: { width: 1600, height: 1200 },
      workArea: { x: 1920, y: 0, width: 1600, height: 1160 },
    });
    const g1 = computeProjectorWindowGeometry(first, 'windowed');
    const g2 = computeProjectorWindowGeometry(second, 'windowed');
    expect(g1.x).not.toBe(g2.x);
    expect(g1.contentWidth).not.toBe(g2.contentWidth);
    expect(g1.contentWidth / g1.contentHeight).toBeCloseTo(16 / 9, 2);
    expect(g2.contentWidth / g2.contentHeight).toBeCloseTo(4 / 3, 2);

    // Borderless/fullscreen занимают bounds выбранного дисплея.
    const b2 = computeProjectorWindowGeometry(second, 'borderless');
    expect({ x: b2.x, y: b2.y, width: b2.width, height: b2.height }).toEqual({
      x: 1920,
      y: 0,
      width: 1600,
      height: 1200,
    });
    expect(b2.fullscreen).toBe(false);
    const f2 = computeProjectorWindowGeometry(second, 'fullscreen');
    expect(f2).toEqual({ ...b2, fullscreen: true });
    expect(f2.width).toBe(1600);
    expect(f2.height).toBe(1200);
  });

  it('windowed-геометрия сохраняет пропорции, центрируется в workArea и не выходит за экран', () => {
    const display = makeDisplay({
      bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
      workArea: { x: 1920, y: 0, width: 1920, height: 1040 },
    });
    const geometry = computeProjectorWindowGeometry(display, 'windowed');
    const aspect = geometry.contentWidth / geometry.contentHeight;
    expect(aspect).toBeCloseTo(16 / 9, 2);
    expect(geometry.x).toBeGreaterThanOrEqual(display.workArea.x);
    expect(geometry.y).toBeGreaterThanOrEqual(display.workArea.y);
    expect(geometry.x + geometry.contentWidth).toBeLessThanOrEqual(
      display.workArea.x + display.workArea.width + 1,
    );
    expect(geometry.y + geometry.contentHeight).toBeLessThanOrEqual(
      display.workArea.y + display.workArea.height + 1,
    );
    expect(geometry.x + geometry.contentWidth / 2).toBeCloseTo(
      display.workArea.x + display.workArea.width / 2,
      -1,
    );
    expect(geometry.y + geometry.contentHeight / 2).toBeCloseTo(
      display.workArea.y + display.workArea.height / 2,
      -1,
    );
  });

  it('разные scaleFactor (100/125/150%) дают корректное внутреннее разрешение canvas', () => {
    expect(normalizeProjectorDisplayInfo({ ...makeDisplay(), scaleFactor: 1.25 })?.scaleFactor).toBe(
      1.25,
    );
    expect(normalizeProjectorDisplayInfo({ ...makeDisplay(), scaleFactor: 1.5 })?.scaleFactor).toBe(
      1.5,
    );
    const at100 = computeCanvasSizes(1920, 1080, 1);
    expect(at100).toEqual({
      cssWidth: 1920,
      cssHeight: 1080,
      pixelWidth: 1920,
      pixelHeight: 1080,
      dpr: 1,
    });
    const at125 = computeCanvasSizes(1536, 864, 1.25);
    expect(at125.pixelWidth).toBe(1920);
    expect(at125.pixelHeight).toBe(1080);
    const at150 = computeCanvasSizes(1280, 720, 1.5);
    expect(at150.pixelWidth).toBe(1920);
    expect(at150.pixelHeight).toBe(1080);
    expect(at150.pixelWidth / at150.pixelHeight).toBeCloseTo(16 / 9, 6);
    expect(computeCanvasSizes(0, -10, NaN)).toEqual({
      cssWidth: 1,
      cssHeight: 1,
      pixelWidth: 1,
      pixelHeight: 1,
      dpr: 1,
    });
  });

  it('событие смены дисплея обновляет CSS-размер, DPR и внутренний буфер canvas', () => {
    const onFullHd = readProjectorViewport(1920, 1080, 1);
    // Перенос на 2560×1440 при Windows scaling 125%: CSS-размер 2048×1152, DPR 1.25.
    const onQhd125 = readProjectorViewport(2048, 1152, 1.25);
    expect(onFullHd).toEqual({
      width: 1920,
      height: 1080,
      dpr: 1,
      pixelWidth: 1920,
      pixelHeight: 1080,
    });
    expect(onQhd125).toEqual({
      width: 2048,
      height: 1152,
      dpr: 1.25,
      pixelWidth: 2560,
      pixelHeight: 1440,
    });
    expect(sameProjectorViewport(onFullHd, onQhd125)).toBe(false);

    // Повторное событие с теми же метриками не должно создавать новый снимок.
    const repeated = readProjectorViewport(1920, 1080, 1);
    expect(sameProjectorViewport(onFullHd, repeated)).toBe(true);
    expect(
      sameProjectorViewport(readProjectorViewport(2048, 1152, 1.25), onQhd125),
    ).toBe(true);
  });

  it('resize окна обновляет размеры canvas без изменения пропорций', () => {
    const wide = computeCanvasSizes(1920, 1080, 1.25);
    const resized = computeCanvasSizes(960, 540, 1.25);
    expect(resized.pixelWidth).toBe(1200);
    expect(resized.pixelHeight).toBe(675);
    expect(resized.pixelWidth / resized.pixelHeight).toBeCloseTo(
      wide.pixelWidth / wide.pixelHeight,
      6,
    );
    const hd = computeCanvasSizes(1280, 720, 2);
    expect(hd.pixelWidth).toBe(2560);
    expect(hd.pixelHeight).toBe(1440);
  });

  it('при отключении выбранного дисплея выбирается первичный или первый доступный экран', () => {
    const primary = makeDisplay({ id: 'primary', isPrimary: true });
    const secondary = makeDisplay({
      id: 'secondary',
      isPrimary: false,
      bounds: { x: 1920, y: 0, width: 1280, height: 1024 },
      size: { width: 1280, height: 1024 },
      workArea: { x: 1920, y: 0, width: 1280, height: 984 },
    });
    const remaining = [secondary, primary];
    expect(resolveProjectorDisplay(remaining, 'removed')?.id).toBe('primary');
    expect(resolveProjectorDisplay(remaining, null)?.id).toBe('primary');
    expect(resolveProjectorDisplay([secondary], 'removed')?.id).toBe('secondary');
    expect(resolveProjectorDisplay([], 'primary')).toBeNull();

    const staleRect = { x: 5000, y: 5000, width: 1400, height: 900 };
    expect(isRectVisibleOnAnyDisplay(staleRect, remaining)).toBe(false);
    expect(isRectVisibleOnAnyDisplay({ x: 1930, y: 10, width: 800, height: 600 }, remaining)).toBe(
      true,
    );
    expect(isRectVisibleOnAnyDisplay({ x: 0, y: 0, width: 0, height: 0 }, remaining)).toBe(false);
  });
});

interface RecordedSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function createRecordingContext(): {
  ctx: CanvasRenderingContext2D;
  records: {
    lines: RecordedSegment[];
    ellipses: Array<{ cx: number; cy: number; rx: number; ry: number }>;
    fillRects: Array<{ x: number; y: number; w: number; h: number }>;
    images: number;
    fillText: number;
    strokes: number;
    strokeRects: number;
  };
} {
  const records = {
    lines: [] as RecordedSegment[],
    ellipses: [] as Array<{ cx: number; cy: number; rx: number; ry: number }>,
    fillRects: [] as Array<{ x: number; y: number; w: number; h: number }>,
    images: 0,
    fillText: 0,
    strokes: 0,
    strokeRects: 0,
  };
  let pending: RecordedSegment[] = [];
  let lastX = 0;
  let lastY = 0;
  const target = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: '',
    lineJoin: '',
    font: '',
    textBaseline: '',
    textAlign: '',
    save: () => undefined,
    restore: () => undefined,
    fillRect: (x: number, y: number, w: number, h: number) => {
      records.fillRects.push({ x, y, w, h });
    },
    translate: () => undefined,
    scale: () => undefined,
    rotate: () => undefined,
    setLineDash: () => undefined,
    beginPath: () => {
      pending = [];
    },
    moveTo: (x: number, y: number) => {
      lastX = x;
      lastY = y;
    },
    lineTo: (x: number, y: number) => {
      pending.push({ x1: lastX, y1: lastY, x2: x, y2: y });
      lastX = x;
      lastY = y;
    },
    stroke: () => {
      records.strokes++;
      records.lines.push(...pending);
      pending = [];
    },
    ellipse: (cx: number, cy: number, rx: number, ry: number) => {
      records.ellipses.push({ cx, cy, rx, ry });
    },
    strokeRect: () => {
      records.strokeRects++;
    },
    fillText: () => {
      records.fillText++;
    },
    drawImage: () => {
      records.images++;
    },
  };
  return { ctx: target as unknown as CanvasRenderingContext2D, records };
}

const guideImageFor = (): { source: CanvasImageSource; width: number; height: number } => ({
  source: {} as CanvasImageSource,
  width: 50,
  height: 40,
});

function makeGuidedScene(): ProjectorSceneState {
  const layer = createProjectorLayer({
    id: 'layer-1',
    name: 'Эскиз',
    originalDataUrl: 'data:,x',
    x: 100,
    y: 50,
    scale: 2,
  });
  return {
    ...createEmptyProjectorScene(),
    showGuides: true,
    guides: {
      ...createDefaultGuideSettings(),
      gridEnabled: true,
      gridStepCm: 25,
      crossEnabled: true,
      circlesEnabled: true,
      circleStepCm: 10,
    },
    guidesBoxCm: { widthCm: 100, heightCm: 80 },
    guidesRugNorm: { x: 0, y: 0, width: 1, height: 1 },
    layers: [layer],
    activeLayerId: 'layer-1',
  };
}

describe('BUG-19: разметка на выходном полотне', () => {
  it('разметка отображается при showGuides=true в координатах изображения', () => {
    const scene = makeGuidedScene();
    const { ctx, records } = createRecordingContext();
    drawProjectorScene({
      ctx,
      scene,
      width: 800,
      height: 600,
      view: { zoom: 1, panX: 0, panY: 0 },
      imageFor: guideImageFor,
    });
    // Окно ковра: центр слоя (100,50), картинка 50×40 при scale 2 → 100×80,
    // значит box = x:50..150, y:10..90 (1 px/см).
    expect(records.images).toBe(1);
    expect(records.lines.length).toBeGreaterThan(0);
    expect(records.ellipses).toHaveLength(4);
    expect(records.fillText).toBeGreaterThan(0);
    for (const line of records.lines) {
      expect(Math.min(line.x1, line.x2)).toBeGreaterThanOrEqual(50 - 0.01);
      expect(Math.max(line.x1, line.x2)).toBeLessThanOrEqual(150 + 0.01);
      expect(Math.min(line.y1, line.y2)).toBeGreaterThanOrEqual(10 - 0.01);
      expect(Math.max(line.y1, line.y2)).toBeLessThanOrEqual(90 + 0.01);
    }
    expect(records.lines.some((line) => Math.abs(line.x1 - 100) < 1e-6 && Math.abs(line.x2 - 100) < 1e-6)).toBe(
      true,
    );
    expect(records.lines.some((line) => Math.abs(line.y1 - 50) < 1e-6 && Math.abs(line.y2 - 50) < 1e-6)).toBe(
      true,
    );
    expect(records.ellipses[0]).toEqual({ cx: 100, cy: 50, rx: 10, ry: 10 });
  });

  it('разметка отсутствует при showGuides=false', () => {
    const scene = { ...makeGuidedScene(), showGuides: false };
    const { ctx, records } = createRecordingContext();
    drawProjectorScene({
      ctx,
      scene,
      width: 800,
      height: 600,
      view: { zoom: 1, panX: 0, panY: 0 },
      imageFor: guideImageFor,
    });
    expect(records.lines).toHaveLength(0);
    expect(records.ellipses).toHaveLength(0);
    expect(records.strokes).toBe(0);
    expect(records.fillText).toBe(0);
  });

  it('разметка и изображение используют общую геометрию и проходят через keystone', () => {
    const scene = makeGuidedScene();
    const calibrated: ProjectorSceneState = {
      ...scene,
      calibration: setProjectorCalibrationEnabled(
        {
          ...scene.calibration,
          corners: [
            { x: 0.15, y: 0.05 },
            { x: 0.85, y: 0.1 },
            { x: 0.95, y: 0.95 },
            { x: 0.05, y: 0.9 },
          ],
        },
        true,
      ),
    };
    const plainCtx = createRecordingContext();
    const calibratedCtx = createRecordingContext();
    drawProjectorScene({
      ctx: plainCtx.ctx,
      scene,
      width: 800,
      height: 600,
      view: { zoom: 1, panX: 0, panY: 0 },
      imageFor: guideImageFor,
    });
    drawProjectorScene({
      ctx: calibratedCtx.ctx,
      scene: calibrated,
      width: 800,
      height: 600,
      view: { zoom: 1, panX: 0, panY: 0 },
      imageFor: guideImageFor,
    });
    // Keystone применяется к общему canvas целиком, поэтому исходные координаты
    // разметки и изображения не меняются и не смещаются друг относительно друга.
    expect(calibratedCtx.records.lines).toEqual(plainCtx.records.lines);
    expect(calibratedCtx.records.ellipses).toEqual(plainCtx.records.ellipses);
    expect(calibratedCtx.records.images).toBe(1);
    expect(projectorWarpCssTransform(calibrated.calibration, 800, 600)).not.toBeNull();

    // Обратное преобразование указателя и hit-test слоя работают при keystone.
    const sourcePoint = projectSourcePointToScreen(
      calibrated.calibration,
      { x: 400, y: 300 },
      800,
      600,
    );
    expect(sourcePoint).not.toBeNull();
    const restored = screenPointToSourcePoint(
      calibrated.calibration,
      sourcePoint!,
      800,
      600,
    );
    expect(restored?.x).toBeCloseTo(400, 8);
    expect(restored?.y).toBeCloseTo(300, 8);
    expect(
      hitTestProjectorLayer({
        scene: calibrated,
        width: 800,
        height: 600,
        view: { zoom: 1, panX: 0, panY: 0 },
        imageFor: () => ({ source: {} as CanvasImageSource, width: 100, height: 100 }),
        px: restored!.x,
        py: restored!.y,
      })?.id,
    ).toBe('layer-1');
  });

  it('калибровочная сетка рисуется только при showGrid=true и не дублирует обычную разметку', () => {
    const scene = makeGuidedScene();
    const base = createRecordingContext();
    drawProjectorScene({
      ctx: base.ctx,
      scene: { ...scene, showGuides: false },
      width: 800,
      height: 600,
      view: { zoom: 1, panX: 0, panY: 0 },
      imageFor: guideImageFor,
    });
    expect(base.records.strokes).toBe(0);
    expect(base.records.strokeRects).toBe(0);

    const gridScene: ProjectorSceneState = {
      ...scene,
      showGuides: false,
      calibration: setProjectorCalibrationGrid(scene.calibration, true),
    };
    const withGrid = createRecordingContext();
    drawProjectorScene({
      ctx: withGrid.ctx,
      scene: gridScene,
      width: 800,
      height: 600,
      view: { zoom: 1, panX: 0, panY: 0 },
      imageFor: guideImageFor,
    });
    expect(withGrid.records.strokes).toBeGreaterThan(0);
    expect(withGrid.records.strokeRects).toBe(1);
    expect(withGrid.records.lines.length).toBeGreaterThan(0);
  });

  it('showGuides и настройки разметки переживают синхронизацию normalizeProjectorScene', () => {
    const scene = makeGuidedScene();
    const normalized = normalizeProjectorScene(JSON.parse(JSON.stringify(scene)) as unknown);
    expect(normalized).not.toBeNull();
    expect(normalized?.showGuides).toBe(true);
    expect(normalized?.guides.gridEnabled).toBe(true);
    expect(normalized?.guides.crossEnabled).toBe(true);
    expect(normalized?.guides.circlesEnabled).toBe(true);
    expect(normalized?.calibration).toEqual(scene.calibration);

    const moved = updateProjectorLayer(scene, 'layer-1', { x: 120 });
    expect(moved.showGuides).toBe(true);
    expect(moved.guides).toEqual(scene.guides);
    expect(moved.calibration).toEqual(scene.calibration);
  });

  it('keystone-калибровка сохраняет преобразование углов и центра', () => {
    const corners = [
      { x: 0.15, y: 0.05 },
      { x: 0.85, y: 0.1 },
      { x: 0.95, y: 0.95 },
      { x: 0.05, y: 0.9 },
    ] as const;
    const matrix = computeProjectorHomography(corners);
    expect(matrix).not.toBeNull();
    const calibration = {
      enabled: true,
      showGrid: false,
      corners: corners.map((point) => ({ ...point })) as [
        { x: number; y: number },
        { x: number; y: number },
        { x: number; y: number },
        { x: number; y: number },
      ],
    };
    expect(projectorWarpCssTransform(calibration, 1920, 1080)).not.toBeNull();
    expect(screenPointToSourcePoint(calibration, { x: 0, y: 0 }, 1920, 1080)).toBeNull();
  });
});
