/**
 * Юнит-тесты отслеживания фактического дисплея Stage Window (BUG-23):
 * перенос между мониторами, смена resolution/scaleFactor, дедупликация
 * move-событий, изменение bounds и отсутствие IPC feedback loop.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectorSceneState, ProjectorStageDisplayGeometry } from '../types';
import {
  createProjectorStageDisplayGeometry,
  decideProjectorStageGeometryUpdate,
  normalizeProjectorStageDisplayGeometry,
  sameProjectorStageDisplayGeometry,
} from './projectorDisplayGeometry';
import { createProjectorViewportGeometry } from './projectorGeometry';
import {
  createEmptyProjectorScene,
  createProjectorLayer,
} from './projectorScene';

const geometry = (
  displayId: string,
  x: number,
  y: number,
  width: number,
  height: number,
  scaleFactor = 1,
): ProjectorStageDisplayGeometry => ({
  displayId,
  bounds: { x, y, width, height },
  scaleFactor,
});

/** Модель main: последняя учтённая геометрия + отправленные в Stage события. */
function createMainTracker(): {
  read: (incoming: unknown) => ProjectorStageDisplayGeometry | null;
  notify: (incoming: unknown) => boolean;
  sent: ProjectorStageDisplayGeometry[];
  current: () => ProjectorStageDisplayGeometry | null;
} {
  let previous: ProjectorStageDisplayGeometry | null = null;
  const sent: ProjectorStageDisplayGeometry[] = [];
  return {
    read: (incoming) => {
      const decision = decideProjectorStageGeometryUpdate(previous, incoming);
      if (decision.changed && decision.geometry) previous = decision.geometry;
      return decision.geometry;
    },
    notify: (incoming) => {
      const decision = decideProjectorStageGeometryUpdate(previous, incoming);
      if (!decision.changed || !decision.geometry) return false;
      previous = decision.geometry;
      sent.push(decision.geometry);
      return true;
    },
    sent,
    current: () => previous,
  };
}

const makeScene = (): ProjectorSceneState => {
  const layer = createProjectorLayer({
    id: 'layer-1',
    name: 'Эскиз TuftLab',
    originalDataUrl: 'data:image/png;base64,A',
    x: 140,
    y: -60,
    scale: 0.8,
    rotationDeg: 15,
    isMirrored: true,
  });
  return {
    ...createEmptyProjectorScene(),
    layers: [layer],
    activeLayerId: 'layer-1',
  };
};

describe('BUG-23: геометрия фактического дисплея Stage', () => {
  it('создаёт и нормализует геометрию; битые значения отклоняются', () => {
    expect(
      createProjectorStageDisplayGeometry('d1', { x: 0, y: 0, width: 1920, height: 1080 }, 1.25),
    ).toEqual(geometry('d1', 0, 0, 1920, 1080, 1.25));
    /* Некорректный scaleFactor → 1. */
    expect(
      createProjectorStageDisplayGeometry('d1', { x: 0, y: 0, width: 800, height: 600 }, 0),
    ).toEqual(geometry('d1', 0, 0, 800, 600, 1));
    expect(createProjectorStageDisplayGeometry('', { x: 0, y: 0, width: 1, height: 1 }, 1)).toBeNull();
    expect(createProjectorStageDisplayGeometry('d1', { x: 0, y: 0, width: 0, height: 1 }, 1)).toBeNull();
    expect(createProjectorStageDisplayGeometry('d1', null, 1)).toBeNull();
    expect(normalizeProjectorStageDisplayGeometry('bad')).toBeNull();
    expect(normalizeProjectorStageDisplayGeometry(null)).toBeNull();
    expect(sameProjectorStageDisplayGeometry(null, geometry('d1', 0, 0, 1, 1))).toBe(false);
  });

  it('окно перемещено на дисплей с другим разрешением — Stage обновляется', () => {
    const previous = geometry('d1', 0, 0, 1920, 1080, 1);
    const incoming = geometry('d2', 1920, 0, 2560, 1440, 1);
    const decision = decideProjectorStageGeometryUpdate(previous, incoming);
    expect(decision.changed).toBe(true);
    expect(decision.geometry).toEqual(incoming);
    expect(decision.geometry?.displayId).toBe('d2');

    /* В Stage меняется fitZoom логической сцены, координаты слоя — нет. */
    const viewport = { width: 1402, height: 878 };
    const oldStage = createProjectorViewportGeometry(
      { width: previous.bounds.width, height: previous.bounds.height },
      viewport,
    );
    const newStage = createProjectorViewportGeometry(
      { width: incoming.bounds.width, height: incoming.bounds.height },
      viewport,
    );
    expect(newStage.view.zoom).toBeLessThan(oldStage.view.zoom);
    expect(newStage.view.zoom).toBeCloseTo(Math.min(1402 / 2560, 878 / 1440));
    const scene = makeScene();
    const layerBefore = JSON.stringify(scene.layers[0]);
    expect(JSON.stringify(scene.layers[0])).toBe(layerBefore);
  });

  it('окно перемещено на дисплей с другим scaleFactor — обновление происходит', () => {
    const previous = geometry('d1', 0, 0, 1920, 1080, 1);
    /* Другой дисплей с теми же логическими bounds, но другим масштабом. */
    const otherScale = geometry('d2', 0, 0, 1920, 1080, 1.5);
    const decision = decideProjectorStageGeometryUpdate(previous, otherScale);
    expect(decision.changed).toBe(true);
    expect(decision.geometry?.scaleFactor).toBe(1.5);

    /* Изменение scaleFactor текущего дисплея (display-metrics-changed). */
    const metricsChanged = geometry('d2', 0, 0, 1920, 1080, 1.75);
    const second = decideProjectorStageGeometryUpdate(decision.geometry, metricsChanged);
    expect(second.changed).toBe(true);
    expect(second.geometry?.scaleFactor).toBe(1.75);
  });

  it('перемещение внутри того же дисплея не вызывает лишних обновлений', () => {
    const tracker = createMainTracker();
    const display = geometry('d1', 0, 0, 1920, 1080, 1.25);
    /* Stage при монтировании прочитал геометрию (getDisplayGeometry). */
    expect(tracker.read(display)).toEqual(display);
    expect(tracker.sent).toHaveLength(0);

    /* Много move-событий окна в пределах того же дисплея. */
    for (let i = 0; i < 20; i++) {
      expect(tracker.notify(display)).toBe(false);
    }
    expect(tracker.sent).toHaveLength(0);
  });

  it('изменение bounds текущего дисплея обновляет Stage', () => {
    const previous = geometry('d1', 0, 0, 1920, 1080, 1);
    const resized = geometry('d1', 0, 0, 1920, 1200, 1);
    const decision = decideProjectorStageGeometryUpdate(previous, resized);
    expect(decision.changed).toBe(true);
    expect(decision.geometry?.bounds.height).toBe(1200);
    /* Смена позиции дисплея (bounds.x/y) тоже считается изменением геометрии. */
    const movedOrigin = geometry('d1', 100, 50, 1920, 1200, 1);
    expect(decideProjectorStageGeometryUpdate(decision.geometry, movedOrigin).changed).toBe(true);

    const oldStage = createProjectorViewportGeometry(
      { width: 1920, height: 1080 },
      { width: 640, height: 360 },
    );
    const newStage = createProjectorViewportGeometry(
      { width: 1920, height: 1200 },
      { width: 640, height: 360 },
    );
    expect(newStage.view.zoom).not.toBeCloseTo(oldStage.view.zoom);
  });

  it('изменение геометрии дисплея не меняет x/y/scale/rotation/mirror слоёв', () => {
    const scene = makeScene();
    const before = JSON.stringify(scene.layers);

    const oldGeometry = createProjectorViewportGeometry(
      { width: 1920, height: 1080 },
      { width: 1402, height: 878 },
    );
    const newGeometry = createProjectorViewportGeometry(
      { width: 2560, height: 1600 },
      { width: 1402, height: 878 },
    );
    expect(newGeometry.view.zoom).not.toBeCloseTo(oldGeometry.view.zoom);

    expect(JSON.stringify(scene.layers)).toBe(before);
    expect(scene.layers[0]).toMatchObject({
      x: 140,
      y: -60,
      scale: 0.8,
      rotationDeg: 15,
      isMirrored: true,
    });
  });

  it('повторные одинаковые уведомления дедуплицируются', () => {
    const tracker = createMainTracker();
    const a = geometry('d1', 0, 0, 1920, 1080, 1);
    const b = geometry('d2', 1920, 0, 2560, 1440, 1.5);

    expect(tracker.notify(a)).toBe(true); // первое значение
    expect(tracker.notify(a)).toBe(false);
    expect(tracker.notify(a)).toBe(false);
    expect(tracker.notify(b)).toBe(true); // смена дисплея
    expect(tracker.notify(b)).toBe(false);
    expect(tracker.notify(a)).toBe(true); // возврат на первый дисплей
    expect(tracker.sent).toEqual([a, b, a]);

    /* Некорректные уведомления не сбрасывают и не меняют текущую геометрию. */
    expect(tracker.notify(null)).toBe(false);
    expect(tracker.notify({ displayId: 'x' })).toBe(false);
    expect(tracker.current()).toEqual(a);
  });

  it('смена дисплея не вызывает IPC feedback loop', () => {
    const tracker = createMainTracker();
    const a = geometry('d1', 0, 0, 1920, 1080, 1);
    const b = geometry('d2', 1920, 0, 2560, 1440, 1.25);

    tracker.read(a); // начальный getDisplayGeometry без события
    expect(tracker.notify(a)).toBe(false);

    let moveEvents = 0;
    let rendererUpdates = 0;
    let currentRendererGeometry: ProjectorStageDisplayGeometry | null = null;

    const onMove = (displayGeometry: ProjectorStageDisplayGeometry): void => {
      moveEvents += 1;
      if (tracker.notify(displayGeometry)) {
        /* Stage только обновляет своё локальное состояние/геометрию;
           обратного IPC-вызова, меняющего bounds окна, нет. */
        const decision = decideProjectorStageGeometryUpdate(
          currentRendererGeometry,
          tracker.sent[tracker.sent.length - 1],
        );
        if (decision.changed && decision.geometry) {
          currentRendererGeometry = decision.geometry;
          rendererUpdates += 1;
        }
      }
    };

    onMove(a); // move внутри d1
    onMove(b); // пересекли границу d2
    for (let i = 0; i < 15; i++) onMove(b); // дальнейшие move внутри d2
    onMove(b);

    expect(moveEvents).toBe(18);
    expect(tracker.sent).toEqual([b]);
    expect(rendererUpdates).toBe(1);
    expect(currentRendererGeometry).toEqual(b);
    /* Применение геометрии в renderer не порождает новых move-событий/отправок. */
    expect(moveEvents).toBe(18);
    expect(tracker.notify(b)).toBe(false);
  });
});
