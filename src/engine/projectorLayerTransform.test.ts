/**
 * Юнит-тесты трансформаций слоя и плавного drag (BUG-23-B/C):
 * независимость полей, сброс, активный слой, отсутствие скачка/накопления
 * ошибки, кадровый coalescer и гарантированный flush последнего обновления.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  createEmptyProjectorScene,
  createProjectorLayer,
  normalizeProjectorScene,
} from './projectorScene';
import type { ProjectorSceneState } from '../types';
import {
  beginProjectorLayerDrag,
  createProjectorFrameCoalescer,
  positionProjectorLayerAtPointer,
  projectorLayerDragPosition,
  resetActiveProjectorLayerTransform,
  resetProjectorLayerTransform,
  updateActiveProjectorLayerTransform,
} from './projectorLayerTransform';

const makeScene = (): ProjectorSceneState => {
  const layer1 = createProjectorLayer({
    id: 'layer-1',
    name: 'Эскиз TuftLab',
    originalDataUrl: 'data:image/png;base64,A',
    yarnDataUrl: 'data:image/png;base64,B',
    x: 50,
    y: -20,
    scale: 0.75,
    rotationDeg: 12,
    isMirrored: true,
  });
  const layer2 = createProjectorLayer({
    id: 'layer-2',
    name: 'Второй слой',
    originalDataUrl: 'data:image/png;base64,C',
    x: -30,
    y: 40,
    scale: 1.25,
    rotationDeg: -45,
  });
  return {
    ...createEmptyProjectorScene(),
    layers: [layer1, layer2],
    activeLayerId: 'layer-1',
  };
};

/** Простой планировщик кадров для тестов coalescer без DOM. */
function createFakeFrames(): {
  requestFrame: (callback: () => void) => number;
  cancelFrame: (handle: number) => void;
  runNextFrame: () => void;
  pendingCount: () => number;
} {
  let nextId = 1;
  const frames = new Map<number, () => void>();
  return {
    requestFrame: (callback) => {
      const id = nextId++;
      frames.set(id, callback);
      return id;
    },
    cancelFrame: (handle) => {
      frames.delete(handle);
    },
    runNextFrame: () => {
      const next = frames.entries().next();
      if (next.done) return;
      const [id, callback] = next.value;
      frames.delete(id);
      callback();
    },
    pendingCount: () => frames.size,
  };
}

describe('BUG-23-B: инструменты трансформации активного слоя', () => {
  it('изменение scale не меняет x/y/rotation/mirror', () => {
    const scene = makeScene();
    const next = updateActiveProjectorLayerTransform(scene, { scale: 1.5 });
    const layer = next.layers[0];
    expect(layer.scale).toBe(1.5);
    expect(layer.x).toBe(50);
    expect(layer.y).toBe(-20);
    expect(layer.rotationDeg).toBe(12);
    expect(layer.isMirrored).toBe(true);
  });

  it('изменение rotation не меняет x/y/scale', () => {
    const scene = makeScene();
    const next = updateActiveProjectorLayerTransform(scene, { rotationDeg: 90 });
    const layer = next.layers[0];
    expect(layer.rotationDeg).toBe(90);
    expect(layer.x).toBe(50);
    expect(layer.y).toBe(-20);
    expect(layer.scale).toBe(0.75);
    expect(layer.isMirrored).toBe(true);
  });

  it('перемещение не меняет rotation/scale', () => {
    const scene = makeScene();
    const next = updateActiveProjectorLayerTransform(scene, { x: 120.5, y: -64 });
    const layer = next.layers[0];
    expect(layer.x).toBe(120.5);
    expect(layer.y).toBe(-64);
    expect(layer.rotationDeg).toBe(12);
    expect(layer.scale).toBe(0.75);
    expect(layer.isMirrored).toBe(true);
  });

  it('reset возвращает x/y/scale/rotation к исходным значениям, mirror и данные не теряются', () => {
    const scene = makeScene();
    const next = resetActiveProjectorLayerTransform(scene);
    const layer = next.layers[0];
    expect(layer.x).toBe(0);
    expect(layer.y).toBe(0);
    expect(layer.scale).toBe(1);
    expect(layer.rotationDeg).toBe(0);
    expect(layer.isMirrored).toBe(true);
    expect(layer.originalDataUrl).toBe(scene.layers[0].originalDataUrl);
    expect(layer.yarnDataUrl).toBe(scene.layers[0].yarnDataUrl);
    expect(layer.name).toBe('Эскиз TuftLab');
    /* Повторный reset — no-op (та же ссылка сцены). */
    expect(resetActiveProjectorLayerTransform(next)).toBe(next);
  });

  it('mirror не теряется при масштабе, повороте, перемещении и reset', () => {
    const scene = makeScene();
    let current = updateActiveProjectorLayerTransform(scene, { scale: 1.3 });
    current = updateActiveProjectorLayerTransform(current, { rotationDeg: 33 });
    current = updateActiveProjectorLayerTransform(current, { x: 10, y: 20 });
    expect(current.layers[0].isMirrored).toBe(true);
    current = resetProjectorLayerTransform(current, 'layer-1');
    expect(current.layers[0].isMirrored).toBe(true);
  });

  it('изменения применяются только к активному слою (и безопасны без активного)', () => {
    const scene = makeScene();
    const secondBefore = JSON.stringify(scene.layers[1]);
    const changed = updateActiveProjectorLayerTransform(scene, { scale: 2 });
    expect(changed.layers[0].scale).toBe(2);
    expect(JSON.stringify(changed.layers[1])).toBe(secondBefore);

    const reset = resetActiveProjectorLayerTransform(changed);
    expect(reset.layers[0].x).toBe(0);
    expect(JSON.stringify(reset.layers[1])).toBe(secondBefore);

    /* Активный слой — второй: меняется только он. */
    const secondActive: ProjectorSceneState = { ...scene, activeLayerId: 'layer-2' };
    const changedSecond = updateActiveProjectorLayerTransform(secondActive, { rotationDeg: 5 });
    expect(changedSecond.layers[0]).toBe(scene.layers[0]);
    expect(changedSecond.layers[1].rotationDeg).toBe(5);

    /* Нет активного слоя / активный отсутствует → no-op. */
    const noActive: ProjectorSceneState = { ...scene, activeLayerId: null };
    expect(updateActiveProjectorLayerTransform(noActive, { scale: 2 })).toBe(noActive);
    expect(resetActiveProjectorLayerTransform(noActive)).toBe(noActive);
    const missingActive: ProjectorSceneState = { ...scene, activeLayerId: 'missing' };
    expect(updateActiveProjectorLayerTransform(missingActive, { scale: 2 })).toBe(missingActive);
    expect(resetProjectorLayerTransform(scene, 'missing')).toBe(scene);
  });
});

describe('BUG-23-C: drag слоя без скачков и потерь', () => {
  it('начало drag без скачка: в точке захвата позиция слоя не меняется', () => {
    const layer = { id: 'layer-1', x: 100, y: 50 };
    const pointerScenePoint = { x: 130, y: 90 };
    const drag = beginProjectorLayerDrag(layer, pointerScenePoint);
    expect(drag).toEqual({ layerId: 'layer-1', offsetX: 30, offsetY: 40 });
    expect(projectorLayerDragPosition(drag, pointerScenePoint)).toEqual({ x: 100, y: 50 });
  });

  it('последовательность быстрых pointer events не накапливает ошибку', () => {
    const scene = makeScene();
    const drag = beginProjectorLayerDrag(scene.layers[0], { x: 50, y: -20 });
    /* Много событий в одном кадре: применяется только последняя абсолютная позиция. */
    const frames = createFakeFrames();
    let latestScene = scene;
    const apply = vi.fn((point: { x: number; y: number }) => {
      const next = positionProjectorLayerAtPointer(latestScene, drag, point);
      if (next !== latestScene) latestScene = next;
    });
    const coalescer = createProjectorFrameCoalescer(
      frames.requestFrame,
      frames.cancelFrame,
      apply,
    );
    for (let i = 1; i <= 50; i++) {
      coalescer.schedule({ x: 50 + i * 3, y: -20 - i * 2 });
    }
    expect(frames.pendingCount()).toBe(1);
    expect(apply).not.toHaveBeenCalled();
    frames.runNextFrame();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(latestScene.layers[0].x).toBe(50 + 50 * 3);
    expect(latestScene.layers[0].y).toBe(-20 - 50 * 2);
    /* Геометрия, не участвующая в drag, сохранилась. */
    expect(latestScene.layers[0].scale).toBe(0.75);
    expect(latestScene.layers[0].rotationDeg).toBe(12);
    expect(latestScene.layers[0].isMirrored).toBe(true);
  });

  it('итоговая позиция совпадает с последним pointer position (flush до кадра)', () => {
    const scene = makeScene();
    const drag = beginProjectorLayerDrag(scene.layers[0], { x: 50, y: -20 });
    const frames = createFakeFrames();
    let latestScene = scene;
    const coalescer = createProjectorFrameCoalescer(
      frames.requestFrame,
      frames.cancelFrame,
      (point: { x: number; y: number }) => {
        const next = positionProjectorLayerAtPointer(latestScene, drag, point);
        if (next !== latestScene) latestScene = next;
      },
    );

    coalescer.schedule({ x: 70, y: -30 }); // промежуточное, кадр ещё не сработал
    const finalPoint = { x: 444, y: 222 };
    coalescer.schedule(finalPoint);
    coalescer.flush(); // pointerup: гарантированная финальная позиция

    expect(latestScene.layers[0].x).toBe(444);
    expect(latestScene.layers[0].y).toBe(222);
    expect(frames.pendingCount()).toBe(0);
    /* Отменённый кадр не применяет устаревшее значение поверх финального. */
    frames.runNextFrame();
    expect(latestScene.layers[0].x).toBe(444);
    expect(latestScene.layers[0].y).toBe(222);
  });

  it('нет потери последнего обновления requestAnimationFrame и при cancel', () => {
    const frames = createFakeFrames();
    const applied: number[] = [];
    const coalescer = createProjectorFrameCoalescer<number>(
      frames.requestFrame,
      frames.cancelFrame,
      (value) => applied.push(value),
    );
    coalescer.schedule(1);
    coalescer.schedule(2);
    frames.runNextFrame();
    expect(applied).toEqual([2]);

    /* Следующий кадр ещё не сработал — flush применяет последнее значение. */
    coalescer.schedule(3);
    coalescer.schedule(4);
    expect(coalescer.pending()).toBe(true);
    coalescer.flush();
    expect(applied).toEqual([2, 4]);
    expect(coalescer.pending()).toBe(false);
    frames.runNextFrame();
    expect(applied).toEqual([2, 4]);

    /* cancel сбрасывает отложенное обновление (cleanup/pointercancel). */
    coalescer.schedule(5);
    coalescer.cancel();
    frames.runNextFrame();
    expect(applied).toEqual([2, 4]);
    expect(frames.pendingCount()).toBe(0);
  });

  it('pointercancel-подобное завершение: flush применяет последнюю валидную позицию', () => {
    const scene = createSceneWithBase();
    const drag = beginProjectorLayerDrag(scene.layers[0], { x: 0, y: 0 });
    const frames = createFakeFrames();
    let current = scene;
    const coalescer = createProjectorFrameCoalescer(
      frames.requestFrame,
      frames.cancelFrame,
      (point: { x: number; y: number }) => {
        const next = positionProjectorLayerAtPointer(current, drag, point);
        if (next !== current) current = next;
      },
    );
    coalescer.schedule({ x: 90, y: 60 });
    /* pointercancel: без нового event point, но с гарантированным завершением. */
    coalescer.flush();
    expect(current.layers[0].x).toBe(90);
    expect(current.layers[0].y).toBe(60);
    expect(frames.pendingCount()).toBe(0);
  });

  it('positionProjectorLayerAtPointer игнорирует NaN и отсутствующий слой', () => {
    const scene = makeScene();
    const drag = beginProjectorLayerDrag(scene.layers[0], { x: 50, y: -20 });
    expect(positionProjectorLayerAtPointer(scene, drag, { x: Number.NaN, y: 10 })).toBe(scene);
    const missingDrag = { layerId: 'missing', offsetX: 0, offsetY: 0 };
    expect(positionProjectorLayerAtPointer(scene, missingDrag, { x: 1, y: 2 })).toBe(scene);
  });

  it('сцена после drag остаётся валидной и не меняет данные изображений', () => {
    const scene = makeScene();
    const drag = beginProjectorLayerDrag(scene.layers[0], { x: 50, y: -20 });
    const moved = positionProjectorLayerAtPointer(scene, drag, { x: 250, y: 180 });
    const normalized = normalizeProjectorScene(moved);
    expect(normalized).not.toBeNull();
    expect(normalized?.layers[0]).toMatchObject({
      id: 'layer-1',
      x: 250,
      y: 180,
      scale: 0.75,
      rotationDeg: 12,
      isMirrored: true,
      originalDataUrl: 'data:image/png;base64,A',
    });
  });
});

function createSceneWithBase(): ProjectorSceneState {
  return {
    ...createEmptyProjectorScene(),
    layers: [
      createProjectorLayer({
        id: 'layer-1',
        name: 'Эскиз TuftLab',
        originalDataUrl: 'data:image/png;base64,A',
      }),
    ],
    activeLayerId: 'layer-1',
  };
}
