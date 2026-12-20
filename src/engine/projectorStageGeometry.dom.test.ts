/**
 * DOM-интеграция Stage Window с фактической геометрией дисплея (BUG-23):
 * - начальная геометрия приходит через projectorGetDisplayGeometry;
 * - событие смены дисплея/масштаба обновляет fitZoom Stage;
 * - повторные одинаковые уведомления не вызывают перерисовку;
 * - передача геометрии не затрагивает слои сцены.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import ProjectorStageWindow from '../components/ProjectorStageWindow';
import type {
  ElectronApi,
  ProjectorStageDisplayGeometry,
} from '../types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const displayA: ProjectorStageDisplayGeometry = {
  displayId: 'd1',
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  scaleFactor: 1,
};
const displayB: ProjectorStageDisplayGeometry = {
  displayId: 'd2',
  bounds: { x: 1920, y: 0, width: 2560, height: 1440 },
  scaleFactor: 1.5,
};

let scaleCalls: Array<{ x: number; y: number }> = [];
let drawCalls = 0;
let geometryHandler: ((geometry: ProjectorStageDisplayGeometry) => void) | null = null;
let mountedRoot: { root: Root; container: HTMLDivElement } | null = null;
let savedApi: unknown;

function createScaleCapturingContext(): CanvasRenderingContext2D {
  const store: Record<PropertyKey, unknown> = {};
  return new Proxy(store, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === 'measureText') return () => ({ width: 0 });
      if (prop === 'createLinearGradient') return () => ({ addColorStop: () => undefined });
      if (prop === 'scale') {
        return (x: number, y: number) => {
          scaleCalls.push({ x, y });
          drawCalls += 1;
        };
      }
      return () => {
        drawCalls += 1;
      };
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

function createElectronApiMock(): ElectronApi {
  const unsub = (): (() => void) => () => undefined;
  return {
    projectorGetDisplays: async () => [],
    projectorGetDisplayGeometry: async () => displayA,
    onProjectorDisplayGeometry: (handler: (geometry: ProjectorStageDisplayGeometry) => void) => {
      geometryHandler = handler;
      return () => {
        geometryHandler = null;
      };
    },
    projectorOpen: async () => false,
    projectorSetWindowMode: async () => false,
    projectorSyncState: async () => false,
    projectorPushState: async () => false,
    projectorRequestState: async () => false,
    projectorClose: async () => false,
    projectorExitFullscreen: async () => false,
    onProjectorState: unsub,
    onProjectorStageState: unsub,
    onProjectorClosed: unsub,
    onProjectorDisplaysChanged: unsub,
    onProjectorWindowModeChanged: unsub,
  } as unknown as ElectronApi;
}

async function flushPromises(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const lastScale = (): number => scaleCalls[scaleCalls.length - 1]?.x ?? Number.NaN;

beforeEach(() => {
  scaleCalls = [];
  drawCalls = 0;
  geometryHandler = null;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() =>
    createScaleCapturingContext()) as unknown as typeof HTMLCanvasElement.prototype.getContext);
  savedApi = (window as unknown as { api?: unknown }).api;
  (window as unknown as { api?: ElectronApi }).api = createElectronApiMock();
});

afterEach(() => {
  if (mountedRoot) {
    act(() => mountedRoot?.root.unmount());
    mountedRoot = null;
  }
  document.body.innerHTML = '';
  (window as unknown as { api?: unknown }).api = savedApi;
  vi.restoreAllMocks();
  geometryHandler = null;
});

async function renderStage(): Promise<HTMLDivElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(createElement(ProjectorStageWindow));
  });
  mountedRoot = { root, container };
  await flushPromises();
  return container;
}

describe('BUG-23: Stage Window обновляет геометрию при смене дисплея', () => {
  it('начальная геометрия из IPC задаёт масштаб; смена дисплея обновляет fitZoom, дубликаты игнорируются', async () => {
    await renderStage();

    /* jsdom viewport 1024×768; displayA 1920×1080 → fitZoom = 1024/1920. */
    const expectedA = Math.min(window.innerWidth / displayA.bounds.width, window.innerHeight / displayA.bounds.height);
    expect(lastScale()).toBeCloseTo(expectedA, 6);

    expect(geometryHandler).not.toBeNull();
    act(() => {
      geometryHandler?.(displayB);
    });
    const expectedB = Math.min(window.innerWidth / displayB.bounds.width, window.innerHeight / displayB.bounds.height);
    expect(lastScale()).toBeCloseTo(expectedB, 6);
    expect(expectedB).not.toBeCloseTo(expectedA, 4);

    /* Повторное одинаковое уведомление (move внутри дисплея) не перерисовывает сцену. */
    const callsAfterB = drawCalls;
    const scalesAfterB = scaleCalls.length;
    act(() => {
      geometryHandler?.({ ...displayB, bounds: { ...displayB.bounds } });
    });
    await flushPromises();
    expect(drawCalls).toBe(callsAfterB);
    expect(scaleCalls.length).toBe(scalesAfterB);

    /* Изменение scaleFactor того же дисплея (display-metrics-changed) обновляет состояние. */
    act(() => {
      geometryHandler?.({ ...displayB, scaleFactor: 1.75 });
    });
    await flushPromises();
    expect(lastScale()).toBeCloseTo(expectedB, 6);
    expect(drawCalls).toBeGreaterThan(callsAfterB);

    /* Некорректное уведомление не ломает геометрию. */
    act(() => {
      geometryHandler?.({ displayId: '', bounds: { x: 0, y: 0, width: 0, height: 0 }, scaleFactor: 1 });
    });
    await flushPromises();
    expect(lastScale()).toBeCloseTo(expectedB, 6);
  });
});
