/**
 * Юнит-тесты вспомогательных функций сцены Проектора 2.0:
 * слои-картинки, нормализация IPC-состояния, зум колеса и тест попадания.
 * Запуск: npm run test
 */
import { describe, it, expect } from 'vitest';
import {
  addProjectorLayer,
  createEmptyProjectorScene,
  createProjectorLayer,
  duplicateProjectorLayer,
  getProjectorLayerDataUrl,
  hitTestProjectorLayer,
  nextProjectorLayerId,
  nextZoomOnWheel,
  normalizeProjectorScene,
  projectorGuidesBox,
  PROJECTOR_MAX_ZOOM,
  PROJECTOR_MIN_ZOOM,
  removeProjectorLayer,
  setActiveProjectorLayer,
  setProjectorBackground,
  toggleProjectorLayerVisible,
  updateProjectorLayer,
} from './projectorScene';
import type { ProjectorImageEntry } from './projectorScene';
import { createDefaultGuideSettings } from './guideOverlay';
import { createDefaultProjectorCalibration } from './projectorCalibration';
import type { ProjectorLayer, ProjectorSceneState } from '../types';

/** Фиксированный резолвер изображений 100×100 px для hit-тестов. */
const imageFor = (): ProjectorImageEntry | null => ({
  source: {} as CanvasImageSource,
  width: 100,
  height: 100,
});

function makeLayer(overrides: Partial<ProjectorLayer> = {}): ProjectorLayer {
  return createProjectorLayer({
    id: 'layer-1',
    name: 'Эскиз',
    originalDataUrl: 'data:image/png;base64,AAA',
    ...overrides,
  });
}

/* ------------------------------------------------------------------ */
/*  Создание и изменение слоёв                                         */
/* ------------------------------------------------------------------ */

describe('createProjectorLayer / createEmptyProjectorScene', () => {
  it('слой получает значения по умолчанию', () => {
    const layer = createProjectorLayer({ name: 'Слой', originalDataUrl: 'data:,x' });
    expect(layer.id).toBe('layer-1');
    expect(layer.x).toBe(0);
    expect(layer.y).toBe(0);
    expect(layer.scale).toBe(1);
    expect(layer.rotationDeg).toBe(0);
    expect(layer.isMirrored).toBe(false);
    expect(layer.viewMode).toBe('original');
    expect(layer.invertContours).toBe(false);
    expect(layer.visible).toBe(true);
    expect(layer.yarnDataUrl).toBe('');
    expect(layer.contoursDarkDataUrl).toBe('');
    expect(layer.contoursLightDataUrl).toBe('');
  });

  it('пустая сцена: чёрный фон, без слоёв', () => {
    const scene = createEmptyProjectorScene();
    expect(scene.background).toBe('black');
    expect(scene.hideOverlayUi).toBe(false);
    expect(scene.layers).toEqual([]);
    expect(scene.activeLayerId).toBeNull();
  });
});

describe('nextProjectorLayerId', () => {
  it('начинает с layer-1', () => {
    expect(nextProjectorLayerId([])).toBe('layer-1');
  });

  it('берёт максимум существующего номера + 1', () => {
    const layers = [makeLayer({ id: 'layer-1' }), makeLayer({ id: 'layer-3' })];
    expect(nextProjectorLayerId(layers)).toBe('layer-4');
  });

  it('нестандартные id не мешают нумерации', () => {
    const layers = [makeLayer({ id: 'custom' }), makeLayer({ id: 'layer-2' })];
    expect(nextProjectorLayerId(layers)).toBe('layer-3');
  });
});

describe('add/remove/duplicate/update слоёв', () => {
  it('add добавляет слой верхним и выделяет его, исходная сцена неизменна', () => {
    const scene = createEmptyProjectorScene();
    const layer = makeLayer();
    const next = addProjectorLayer(scene, layer);

    expect(next.layers).toHaveLength(1);
    expect(next.activeLayerId).toBe('layer-1');
    expect(scene.layers).toHaveLength(0);
    expect(next).not.toBe(scene);
  });

  it('remove удаляет слой и переносит выделение на соседний', () => {
    const scene = addProjectorLayer(
      addProjectorLayer(createEmptyProjectorScene(), makeLayer({ id: 'layer-1' })),
      makeLayer({ id: 'layer-2' }),
    );
    const next = removeProjectorLayer(scene, 'layer-2');
    expect(next.layers.map((layer) => layer.id)).toEqual(['layer-1']);
    expect(next.activeLayerId).toBe('layer-1');
    expect(scene.layers).toHaveLength(2);

    const empty = removeProjectorLayer(next, 'layer-1');
    expect(empty.layers).toHaveLength(0);
    expect(empty.activeLayerId).toBeNull();
  });

  it('duplicate создаёт копию со сдвигом и новым id', () => {
    const scene = addProjectorLayer(
      createEmptyProjectorScene(),
      makeLayer({ id: 'layer-1', x: 10, y: 20, scale: 2 }),
    );
    const next = duplicateProjectorLayer(scene, 'layer-1');
    expect(next.layers).toHaveLength(2);

    const copy = next.layers[1];
    expect(copy.id).toBe('layer-2');
    expect(copy.name).toBe('Эскиз (копия)');
    expect(copy.x).toBe(50);
    expect(copy.y).toBe(60);
    expect(copy.scale).toBe(2);
    expect(next.activeLayerId).toBe('layer-2');
    // Исходный слой не тронут.
    expect(scene.layers[0].x).toBe(10);
  });

  it('update меняет только указанный слой, неизвестный id — no-op', () => {
    const scene = addProjectorLayer(
      createEmptyProjectorScene(),
      makeLayer({ id: 'layer-1' }),
    );
    const next = updateProjectorLayer(scene, 'layer-1', { rotationDeg: 45, visible: false });
    expect(next.layers[0].rotationDeg).toBe(45);
    expect(next.layers[0].visible).toBe(false);
    expect(next.layers[0].id).toBe('layer-1');

    expect(updateProjectorLayer(scene, 'нет-такого', { x: 100 })).toBe(scene);
  });

  it('setActive выделяет только существующий слой', () => {
    const scene = addProjectorLayer(createEmptyProjectorScene(), makeLayer());
    expect(setActiveProjectorLayer(scene, 'layer-1').activeLayerId).toBe('layer-1');
    expect(setActiveProjectorLayer(scene, 'ghost')).toBe(scene);
  });

  it('toggleVisible переключает видимость слоя', () => {
    const scene = addProjectorLayer(createEmptyProjectorScene(), makeLayer());
    const hidden = toggleProjectorLayerVisible(scene, 'layer-1');
    expect(hidden.layers[0].visible).toBe(false);
    expect(toggleProjectorLayerVisible(hidden, 'layer-1').layers[0].visible).toBe(true);
    expect(scene.layers[0].visible).toBe(true);
  });

  it('setProjectorBackground меняет фон сцены', () => {
    const scene = createEmptyProjectorScene();
    const white = setProjectorBackground(scene, 'white');
    expect(white.background).toBe('white');
    expect(setProjectorBackground(white, 'white')).toBe(white);
    expect(scene.background).toBe('black');
  });
});

/* ------------------------------------------------------------------ */
/*  Выбор изображения слоя                                             */
/* ------------------------------------------------------------------ */

describe('getProjectorLayerDataUrl', () => {
  it('режим оригинала отдаёт оригинал', () => {
    const layer = makeLayer({ viewMode: 'original' });
    expect(getProjectorLayerDataUrl(layer)).toBe('data:image/png;base64,AAA');
  });

  it('режим пряжи отдаёт yarn-слой, а при его отсутствии — оригинал', () => {
    const withYarn = makeLayer({ viewMode: 'yarn', yarnDataUrl: 'data:,yarn' });
    expect(getProjectorLayerDataUrl(withYarn)).toBe('data:,yarn');

    const withoutYarn = makeLayer({ viewMode: 'yarn', yarnDataUrl: '' });
    expect(getProjectorLayerDataUrl(withoutYarn)).toBe('data:image/png;base64,AAA');
  });

  it('контуры: тёмный/светлый по инверсии, иначе оригинал', () => {
    const layer = makeLayer({
      viewMode: 'contours',
      contoursDarkDataUrl: 'data:,dark',
      contoursLightDataUrl: 'data:,light',
      invertContours: false,
    });
    expect(getProjectorLayerDataUrl(layer)).toBe('data:,dark');

    expect(getProjectorLayerDataUrl({ ...layer, invertContours: true })).toBe('data:,light');
    expect(getProjectorLayerDataUrl({ ...layer, contoursDarkDataUrl: '' })).toBe(
      'data:image/png;base64,AAA',
    );
  });
});

/* ------------------------------------------------------------------ */
/*  Нормализация состояния из IPC                                      */
/* ------------------------------------------------------------------ */

describe('normalizeProjectorScene', () => {
  it('корректное состояние проходит без потерь', () => {
    const scene: ProjectorSceneState = {
      background: 'white',
      hideOverlayUi: true,
      showGuides: false,
      guides: createDefaultGuideSettings(),
      guidesBoxCm: { widthCm: 0, heightCm: 0 },
      guidesRugNorm: { x: 0, y: 0, width: 1, height: 1 },
      calibration: createDefaultProjectorCalibration(),
      layers: [makeLayer({ id: 'layer-1', x: 5, rotationDeg: 15 })],
      activeLayerId: 'layer-1',
    };
    const normalized = normalizeProjectorScene(scene);
    expect(normalized).toEqual(scene);
  });

  it('нечисловые поля заменяются значениями по умолчанию', () => {
    const normalized = normalizeProjectorScene({
      background: 'blue',
      hideOverlayUi: 'yes',
      layers: [
        {
          id: 'layer-1',
          name: 'Слой',
          originalDataUrl: 'data:,x',
          x: 'abc',
          scale: null,
          viewMode: 'space',
          visible: 1,
        },
      ],
      activeLayerId: 'ghost',
    });

    expect(normalized).not.toBeNull();
    expect(normalized?.background).toBe('black');
    expect(normalized?.hideOverlayUi).toBe(false);
    expect(normalized?.layers[0].x).toBe(0);
    expect(normalized?.layers[0].scale).toBe(1);
    expect(normalized?.layers[0].viewMode).toBe('original');
    expect(normalized?.layers[0].visible).toBe(true);
    // Битое выделение заменяется на существующий слой.
    expect(normalized?.activeLayerId).toBe('layer-1');
  });

  it('слой без id/name/originalDataUrl отбрасывается', () => {
    const normalized = normalizeProjectorScene({
      background: 'black',
      hideOverlayUi: false,
      layers: [null, { id: '', name: 'x', originalDataUrl: 'y' }, { name: 'x', originalDataUrl: 'y' }],
      activeLayerId: null,
    });
    expect(normalized?.layers).toHaveLength(0);
    expect(normalized?.activeLayerId).toBeNull();
  });

  it('мусор вместо сцены → null', () => {
    expect(normalizeProjectorScene(null)).toBeNull();
    expect(normalizeProjectorScene('строка')).toBeNull();
    expect(normalizeProjectorScene({ layers: 'нет' })).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/*  Разметка сцены: showGuides, настройки, привязка к слою №1          */
/* ------------------------------------------------------------------ */

describe('разметка сцены проектора', () => {
  it('по умолчанию разметка выключена, настройки — по умолчанию', () => {
    const scene = createEmptyProjectorScene();
    expect(scene.showGuides).toBe(false);
    expect(scene.guides).toEqual(createDefaultGuideSettings());
    expect(scene.guidesBoxCm).toEqual({ widthCm: 0, heightCm: 0 });
    expect(scene.guidesRugNorm).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  });

  it('битые поля разметки заменяются значениями по умолчанию', () => {
    const normalized = normalizeProjectorScene({
      background: 'black',
      layers: [],
      activeLayerId: null,
      showGuides: 'yes',
      guides: { gridEnabled: 'да', gridStepCm: -5, opacity: 5, angleDeg: 900, color: 'purple' },
      guidesBoxCm: { widthCm: '100', heightCm: -10 },
      guidesRugNorm: { x: -1, y: 2, width: 0, height: null },
    });
    expect(normalized?.showGuides).toBe(false);
    // Невалидные значения зажимаются в допуски, остальное — по умолчанию.
    expect(normalized?.guides).toEqual({
      ...createDefaultGuideSettings(),
      gridStepCm: 1,
      opacity: 1,
      angleDeg: 180,
    });
    expect(normalized?.guidesBoxCm).toEqual({ widthCm: 0, heightCm: 0 });
    expect(normalized?.guidesRugNorm).toEqual({ x: 0, y: 1, width: 0.01, height: 1 });
  });

  it('без габаритов в сантиметрах разметка не строится', () => {
    expect(projectorGuidesBox(createEmptyProjectorScene(), 800, 600, imageFor)).toBeNull();
  });

  it('прямоугольник разметки привязывается к слою №1 с учётом ковра внутри картинки', () => {
    const scene: ProjectorSceneState = {
      ...createEmptyProjectorScene(),
      showGuides: true,
      guidesBoxCm: { widthCm: 100, heightCm: 50 },
      guidesRugNorm: { x: 0.25, y: 0, width: 0.5, height: 1 },
      layers: [makeLayer({ id: 'layer-1', x: 100, y: 0, scale: 2 })],
      activeLayerId: 'layer-1',
    };
    const box = projectorGuidesBox(scene, 800, 600, imageFor);
    // Картинка 100×100 при scale 2 → на экране 200×200 px, центр в (100, 0).
    expect(box).not.toBeNull();
    expect(box?.x).toBe(50);
    expect(box?.y).toBe(-100);
    expect(box?.width).toBe(100);
    expect(box?.height).toBe(200);
    expect(box?.widthCm).toBe(100);
    expect(box?.heightCm).toBe(50);
  });

  it('без слоёв разметка привязывается к экрану', () => {
    const scene: ProjectorSceneState = {
      ...createEmptyProjectorScene(),
      guidesBoxCm: { widthCm: 100, heightCm: 50 },
    };
    const box = projectorGuidesBox(scene, 800, 600, imageFor);
    expect(box).toEqual({
      x: -400,
      y: -300,
      width: 800,
      height: 600,
      widthCm: 100,
      heightCm: 50,
    });
  });
});

/* ------------------------------------------------------------------ */
/*  Зум колеса и тест попадания                                        */
/* ------------------------------------------------------------------ */

describe('nextZoomOnWheel', () => {
  it('колесо вверх увеличивает зум, вниз — уменьшает', () => {
    expect(nextZoomOnWheel(1, -100)).toBeGreaterThan(1);
    expect(nextZoomOnWheel(1, 100)).toBeLessThan(1);
  });

  it('зум ограничен сверху и снизу', () => {
    expect(nextZoomOnWheel(PROJECTOR_MAX_ZOOM, -10_000)).toBe(PROJECTOR_MAX_ZOOM);
    expect(nextZoomOnWheel(PROJECTOR_MIN_ZOOM, 10_000)).toBe(PROJECTOR_MIN_ZOOM);
  });
});

describe('hitTestProjectorLayer', () => {
  const baseScene = (): ProjectorSceneState => ({
    ...createEmptyProjectorScene(),
    layers: [makeLayer({ id: 'layer-1', x: 0, y: 0 })],
    activeLayerId: 'layer-1',
  });
  const view = { zoom: 1, panX: 0, panY: 0 };

  it('попадание в центр слоя', () => {
    const hit = hitTestProjectorLayer({
      scene: baseScene(),
      width: 800,
      height: 600,
      view,
      imageFor,
      px: 400,
      py: 300,
    });
    expect(hit?.id).toBe('layer-1');
  });

  it('мимо слоя — null (начинается панорамирование)', () => {
    const hit = hitTestProjectorLayer({
      scene: baseScene(),
      width: 800,
      height: 600,
      view,
      imageFor,
      px: 700,
      py: 550,
    });
    expect(hit).toBeNull();
  });

  it('учитывает смещение слоя и панораму вида', () => {
    const scene: ProjectorSceneState = {
      ...baseScene(),
      layers: [makeLayer({ id: 'layer-1', x: 300, y: 0 })],
    };
    const hit = hitTestProjectorLayer({
      scene,
      width: 800,
      height: 600,
      view: { zoom: 1, panX: -100, panY: 0 },
      imageFor,
      px: 400 + 300 - 100,
      py: 300,
    });
    expect(hit?.id).toBe('layer-1');
  });

  it('скрытые слои не попадают под указатель', () => {
    const scene: ProjectorSceneState = {
      ...baseScene(),
      layers: [makeLayer({ id: 'layer-1', visible: false })],
    };
    expect(
      hitTestProjectorLayer({
        scene,
        width: 800,
        height: 600,
        view,
        imageFor,
        px: 400,
        py: 300,
      }),
    ).toBeNull();
  });

  it('верхний слой перекрывает нижний', () => {
    const scene: ProjectorSceneState = {
      ...baseScene(),
      layers: [
        makeLayer({ id: 'layer-1' }),
        makeLayer({ id: 'layer-2', x: 0, y: 0 }),
      ],
      activeLayerId: 'layer-2',
    };
    const hit = hitTestProjectorLayer({
      scene,
      width: 800,
      height: 600,
      view,
      imageFor,
      px: 400,
      py: 300,
    });
    expect(hit?.id).toBe('layer-2');
  });

  it('поворот слоя учитывается при попадании', () => {
    // Плоский слой 100×20 px: без поворота занимает полосу по горизонтали.
    const wideImage = (): ProjectorImageEntry | null => ({
      source: {} as CanvasImageSource,
      width: 100,
      height: 20,
    });
    const makeFlat = (rotationDeg: number): ProjectorSceneState => ({
      ...baseScene(),
      layers: [makeLayer({ id: 'layer-1', rotationDeg })],
    });

    // Без поворота: точка справа от центра внутри слоя, ниже — снаружи.
    expect(
      hitTestProjectorLayer({
        scene: makeFlat(0),
        width: 800,
        height: 600,
        view,
        imageFor: wideImage,
        px: 445,
        py: 300,
      })?.id,
    ).toBe('layer-1');
    expect(
      hitTestProjectorLayer({
        scene: makeFlat(0),
        width: 800,
        height: 600,
        view,
        imageFor: wideImage,
        px: 400,
        py: 320,
      }),
    ).toBeNull();

    // Поворот на 90°: та же плоскость становится вертикальной.
    expect(
      hitTestProjectorLayer({
        scene: makeFlat(90),
        width: 800,
        height: 600,
        view,
        imageFor: wideImage,
        px: 445,
        py: 300,
      }),
    ).toBeNull();
    expect(
      hitTestProjectorLayer({
        scene: makeFlat(90),
        width: 800,
        height: 600,
        view,
        imageFor: wideImage,
        px: 400,
        py: 320,
      })?.id,
    ).toBe('layer-1');
  });
});
