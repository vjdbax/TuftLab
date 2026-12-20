/**
 * DOM-регрессии BUG-22 (jsdom + React):
 * - колёсико над превью не отменяется и не меняет масштаб;
 * - колёсико в Stage Window не меняет zoom/не перерисовывает сцену;
 * - колёсико над списком «Из проектов» не блокируется;
 * - ползунок масштаба слоя по-прежнему обновляет сцену;
 * - чекбокс «Скрыть кнопки» устанавливает постоянную настройку;
 * - mousemove не раскрывает скрытые кнопки Stage, H — явный toggle.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import type { ProjectorSceneState, SavedProjectMeta } from '../types';
import ProjectorControlModal from '../components/ProjectorControlModal';
import ProjectorStageWindow from '../components/ProjectorStageWindow';
import {
  createEmptyProjectorScene,
  createProjectorLayer,
} from '../engine/projectorScene';
import type { ProjectorBridge } from '../engine/projectorScene';
import { createDefaultGuideSettings } from '../engine/guideOverlay';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const contextCalls = { count: 0 };

/** Минимальный 2D-контекст для jsdom (canvas не реализован в jsdom). */
function createFakeContext(): CanvasRenderingContext2D {
  const store: Record<PropertyKey, unknown> = {};
  return new Proxy(store, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === 'measureText') return () => ({ width: 0 });
      if (prop === 'createLinearGradient') return () => ({ addColorStop: () => undefined });
      return () => {
        contextCalls.count += 1;
      };
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

function createFakeBridge(): ProjectorBridge {
  const unsub = (): (() => void) => () => undefined;
  return {
    getDisplays: async () => [],
    open: async () => false,
    setWindowMode: async () => false,
    sync: () => undefined,
    push: () => undefined,
    requestState: () => undefined,
    close: () => undefined,
    exitFullscreen: async () => false,
    onState: unsub,
    onStageState: unsub,
    onClosed: unsub,
    onRequest: unsub,
    onCloseRequest: unsub,
    onDisplaysChanged: unsub,
    getStageDisplayGeometry: async () => null,
    onStageDisplayGeometry: unsub,
    onWindowModeChanged: unsub,
    notifyClosed: () => undefined,
  };
}

const mounted: Array<{ root: Root; container: HTMLDivElement }> = [];

function render(element: ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  mounted.push({ root, container });
  return container;
}

async function flushPromises(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  contextCalls.count = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() =>
    createFakeContext()) as unknown as typeof HTMLCanvasElement.prototype.getContext);
});

afterEach(() => {
  act(() => {
    for (const entry of mounted) entry.root.unmount();
  });
  mounted.length = 0;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function renderModal(options: {
  scene?: ProjectorSceneState;
  onSceneChange?: (scene: ProjectorSceneState) => void;
  projects?: SavedProjectMeta[];
} = {}): HTMLDivElement {
  const onSceneChange = options.onSceneChange ?? vi.fn();
  return render(
    createElement(ProjectorControlModal, {
      open: true,
      onClose: () => undefined,
      closeOnBackdrop: false,
      bridge: createFakeBridge(),
      scene: options.scene ?? createEmptyProjectorScene(),
      onSceneChange,
      onQuickFullscreen: () => undefined,
      prepared: null,
      mask: null,
      colorMap: null,
      yarnPalette: null,
      contourPaths: null,
      contourThicknessPx: 2,
      projects: options.projects ?? [],
      guides: createDefaultGuideSettings(),
      onGuidesChange: () => undefined,
    }),
  );
}

describe('BUG-22-B: колёсико в пульте (превью)', () => {
  it('9/11. Колёсико над превью не отменяется и прокручивает ближайший контейнер', async () => {
    const container = renderModal();
    await flushPromises();

    const canvas = container.querySelector('canvas');
    expect(canvas).not.toBeNull();
    /* Превью лежит внутри прокручиваемой области пульта. */
    expect(canvas?.closest('.overflow-y-auto')).not.toBeNull();

    const before = contextCalls.count;
    const wheel = new WheelEvent('wheel', { deltaY: -240, bubbles: true, cancelable: true });
    act(() => {
      canvas?.dispatchEvent(wheel);
    });

    expect(wheel.defaultPrevented).toBe(false);
    /* Масштаб превью не меняется → лишней перерисовки/зума нет. */
    expect(contextCalls.count).toBe(before);
  });

  it('11. Колёсико над списком «Из проектов» прокручивает список без preventDefault', async () => {
    const container = renderModal({
      projects: [
        { id: 'p1', name: 'panter' } as SavedProjectMeta,
        { id: 'p2', name: 'smile bg' } as SavedProjectMeta,
      ],
    });
    await flushPromises();

    const folderButton = [...container.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Из проектов',
    );
    expect(folderButton).toBeTruthy();
    act(() => {
      folderButton?.click();
    });

    const list = container.querySelector('.max-h-32.overflow-y-auto');
    expect(list).not.toBeNull();
    const item = [...(list?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent?.trim() === 'panter',
    );
    expect(item).toBeTruthy();

    const wheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true });
    act(() => {
      item?.dispatchEvent(wheel);
    });
    expect(wheel.defaultPrevented).toBe(false);
  });

  it('12. Ползунок масштаба слоя продолжает работать', async () => {
    const layer = createProjectorLayer({
      id: 'layer-1',
      name: 'Тест',
      originalDataUrl: 'data:image/png;base64,AAAA',
      scale: 1,
    });
    const scene: ProjectorSceneState = {
      ...createEmptyProjectorScene(),
      layers: [layer],
      activeLayerId: 'layer-1',
    };
    const onSceneChange = vi.fn();
    const container = renderModal({ scene, onSceneChange });
    await flushPromises();

    const scaleLabel = [...container.querySelectorAll('label')].find((label) =>
      label.textContent?.trim().startsWith('Масштаб:'),
    );
    expect(scaleLabel).toBeTruthy();
    const input = scaleLabel?.querySelector('input[type="range"]') as HTMLInputElement | null;
    expect(input).not.toBeNull();

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      setter?.call(input, '150');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
      input?.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(onSceneChange).toHaveBeenCalled();
    const lastScene = onSceneChange.mock.calls[onSceneChange.mock.calls.length - 1][0] as
      | ProjectorSceneState
      | undefined;
    expect(lastScene?.layers[0].scale).toBeCloseTo(1.5);
    expect(lastScene?.layers[0].rotationDeg).toBe(0);
  });

  it('Команда пульта «Скрыть кнопки» устанавливает постоянную настройку сцены', async () => {
    const onSceneChange = vi.fn();
    const container = renderModal({ onSceneChange });
    await flushPromises();

    const label = [...container.querySelectorAll('label')].find((element) =>
      element.textContent?.includes('Скрыть кнопки на экране проекции'),
    );
    const checkbox = label?.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    expect(checkbox).not.toBeNull();
    expect(checkbox?.checked).toBe(false);

    act(() => {
      checkbox?.click();
    });

    const lastScene = onSceneChange.mock.calls[onSceneChange.mock.calls.length - 1][0] as
      | ProjectorSceneState
      | undefined;
    expect(lastScene?.hideOverlayUi).toBe(true);
  });
});

describe('BUG-22-A/B: Stage Window', () => {
  it('10. Колёсико не меняет zoom изображения и не перерисовывает сцену', () => {
    const container = render(createElement(ProjectorStageWindow));
    const canvas = container.querySelector('canvas');
    expect(canvas).not.toBeNull();

    /* В браузерном/неизвестном режиме кнопка «В окно» не показывается. */
    const labels = [...container.querySelectorAll('button')].map((button) =>
      button.textContent?.trim(),
    );
    expect(labels).not.toContain('В окно');
    expect(labels).toContain('Скрыть меню');

    const before = contextCalls.count;
    const wheel = new WheelEvent('wheel', { deltaY: -300, bubbles: true, cancelable: true });
    act(() => {
      canvas?.dispatchEvent(wheel);
    });
    expect(wheel.defaultPrevented).toBe(false);
    expect(contextCalls.count).toBe(before);
  });

  it('4/5. Mousemove не меняет видимость кнопок; H явно скрывает и возвращает кнопки', () => {
    const container = render(createElement(ProjectorStageWindow));
    const buttonCount = (): number => container.querySelectorAll('button').length;
    expect(buttonCount()).toBe(1);

    /* Движение мыши не меняет состояние кнопок. */
    act(() => {
      container
        .firstElementChild?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(buttonCount()).toBe(1);

    /* H скрывает кнопки. */
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h' }));
    });
    expect(buttonCount()).toBe(0);

    /* Mousemove при ручном скрытии не возвращает кнопки. */
    act(() => {
      container
        .firstElementChild?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      container
        .firstElementChild?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(buttonCount()).toBe(0);

    /* Явное действие пользователя (H) возвращает кнопки. */
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h' }));
    });
    expect(buttonCount()).toBe(1);
  });
});

describe('BUG-23-B: инструменты трансформации в пульте', () => {
  const setNumberInput = (input: HTMLInputElement | null, value: string): void => {
    expect(input).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      setter?.call(input, value);
      input?.dispatchEvent(new Event('input', { bubbles: true }));
      input?.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };

  const makeTransformScene = (): ProjectorSceneState => {
    const layer1 = createProjectorLayer({
      id: 'layer-1',
      name: 'Эскиз TuftLab',
      originalDataUrl: 'data:image/png;base64,A',
      x: 50,
      y: -20,
      scale: 0.75,
      rotationDeg: 12,
      isMirrored: true,
    });
    const layer2 = createProjectorLayer({
      id: 'layer-2',
      name: 'Второй слой',
      originalDataUrl: 'data:image/png;base64,B',
      x: -30,
      y: 40,
      scale: 1.25,
    });
    return {
      ...createEmptyProjectorScene(),
      layers: [layer1, layer2],
      activeLayerId: 'layer-1',
    };
  };

  const lastScene = (mock: ReturnType<typeof vi.fn>): ProjectorSceneState =>
    mock.mock.calls[mock.mock.calls.length - 1][0] as ProjectorSceneState;

  it('поля X/Y, масштаба и угла меняют только своё поле активного слоя', async () => {
    const onSceneChange = vi.fn();
    const container = renderModal({ scene: makeTransformScene(), onSceneChange });
    await flushPromises();

    const xInput = container.querySelector('input[aria-label="Позиция слоя X"]') as HTMLInputElement | null;
    const yInput = container.querySelector('input[aria-label="Позиция слоя Y"]') as HTMLInputElement | null;
    const scaleInput = container.querySelector('input[aria-label="Масштаб слоя, %"]') as HTMLInputElement | null;
    const rotationInput = container.querySelector(
      'input[aria-label="Угол поворота слоя, °"]',
    ) as HTMLInputElement | null;
    expect(xInput).not.toBeNull();
    expect(yInput).not.toBeNull();
    expect(scaleInput).not.toBeNull();
    expect(rotationInput).not.toBeNull();

    const secondBefore = JSON.stringify(makeTransformScene().layers[1]);

    setNumberInput(xInput, '125');
    let scene = lastScene(onSceneChange);
    expect(scene.layers[0]).toMatchObject({
      x: 125,
      y: -20,
      scale: 0.75,
      rotationDeg: 12,
      isMirrored: true,
    });
    expect(JSON.stringify(scene.layers[1])).toBe(secondBefore);

    setNumberInput(yInput, '90');
    scene = lastScene(onSceneChange);
    expect(scene.layers[0]).toMatchObject({ x: 125, y: 90, scale: 0.75, rotationDeg: 12 });

    setNumberInput(scaleInput, '150');
    scene = lastScene(onSceneChange);
    expect(scene.layers[0].scale).toBeCloseTo(1.5);
    expect(scene.layers[0].x).toBe(125);
    expect(scene.layers[0].y).toBe(90);
    expect(scene.layers[0].rotationDeg).toBe(12);

    setNumberInput(rotationInput, '45');
    scene = lastScene(onSceneChange);
    expect(scene.layers[0].rotationDeg).toBe(45);
    expect(scene.layers[0].scale).toBeCloseTo(1.5);
    expect(scene.layers[0].x).toBe(125);
    expect(scene.layers[0].y).toBe(90);
    expect(scene.layers[0].isMirrored).toBe(true);
    expect(JSON.stringify(scene.layers[1])).toBe(secondBefore);
  });

  it('«Сбросить трансформацию» возвращает позицию/масштаб/поворот, сохраняя зеркало', async () => {
    const onSceneChange = vi.fn();
    const container = renderModal({ scene: makeTransformScene(), onSceneChange });
    await flushPromises();

    const resetButton = [...container.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Сбросить трансформацию',
    );
    expect(resetButton).toBeTruthy();
    act(() => {
      resetButton?.click();
    });

    const scene = lastScene(onSceneChange);
    expect(scene.layers[0]).toMatchObject({
      id: 'layer-1',
      x: 0,
      y: 0,
      scale: 1,
      rotationDeg: 0,
      isMirrored: true,
      originalDataUrl: 'data:image/png;base64,A',
    });
    expect(scene.layers[1]).toMatchObject({ id: 'layer-2', x: -30, y: 40, scale: 1.25 });
  });

  it('без активного слоя инструменты недоступны и приложение не падает', async () => {
    const scene = { ...makeTransformScene(), activeLayerId: null };
    const container = renderModal({ scene });
    await flushPromises();

    expect(container.querySelector('input[aria-label="Позиция слоя X"]')).toBeNull();
    expect(container.querySelector('input[aria-label="Масштаб слоя, %"]')).toBeNull();
    expect(
      [...container.querySelectorAll('button')].some(
        (button) => button.textContent?.trim() === 'Сбросить трансформацию',
      ),
    ).toBe(false);
  });
});
