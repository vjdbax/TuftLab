/**
 * Юнит-тесты BUG-22: видимость кнопок Stage Window и отказ от wheel-зума.
 *
 * Постоянное состояние видимости (hideOverlayUi) отделено от временного
 * uiPulse; drag region по-прежнему зависит только от режима окна.
 */
import { describe, expect, it } from 'vitest';
import {
  createEmptyProjectorScene,
  createProjectorLayer,
  hideProjectorOverlayUi,
  normalizeProjectorScene,
  setProjectorOverlayUiHidden,
  showProjectorOverlayUi,
  toggleProjectorOverlayUi,
  updateProjectorLayer,
} from './projectorScene';
import * as projectorScene from './projectorScene';
import {
  createProjectorStageView,
  panProjectorStageView,
  resolveProjectorPreviewZoom,
} from './projectorStageUi';
import {
  PROJECTOR_WINDOW_DRAG_HINT,
  resolveProjectorStageChrome,
} from './projectorWindowDrag';
import {
  applyProjectorControlWorkspacePatch,
  createEmptyProjectorControlWorkspace,
  createProjectorControlHydration,
  reduceProjectorControlSync,
  ProjectorControlSnapshotStore,
} from './projectorControlSync';
import { createDefaultGuideSettings } from './guideOverlay';

const hiddenChrome = (scene: ReturnType<typeof createEmptyProjectorScene>, mode: 'borderless' | 'windowed' | 'fullscreen' | null = 'borderless') =>
  resolveProjectorStageChrome({ mode, menuVisible: !scene.hideOverlayUi, uiPulse: false });

describe('BUG-22-A: видимость кнопок проекции', () => {
  it('1. Команда «Показать кнопки» устанавливает видимое состояние', () => {
    const hidden = hideProjectorOverlayUi(createEmptyProjectorScene());
    expect(hidden.hideOverlayUi).toBe(true);

    const shown = showProjectorOverlayUi(hidden);
    expect(shown.hideOverlayUi).toBe(false);
    expect(hiddenChrome(shown).menuButton).toBe(true);

    /* Повторная команда не создаёт лишних изменений. */
    expect(showProjectorOverlayUi(shown)).toBe(shown);
  });

  it('2. Команда «Скрыть кнопки» устанавливает скрытое состояние', () => {
    const visible = createEmptyProjectorScene();
    const hidden = hideProjectorOverlayUi(visible);
    expect(hidden.hideOverlayUi).toBe(true);
    expect(hiddenChrome(hidden).menuButton).toBe(false);
    expect(hideProjectorOverlayUi(hidden)).toBe(hidden);

    /* Совместимый toggle сохраняет ту же семантику. */
    expect(toggleProjectorOverlayUi(hidden).hideOverlayUi).toBe(false);
    expect(toggleProjectorOverlayUi(visible).hideOverlayUi).toBe(true);
    expect(setProjectorOverlayUiHidden(visible, true).hideOverlayUi).toBe(true);
  });

  it('3. Повторное получение того же snapshot не меняет пользовательский выбор', () => {
    const scene = hideProjectorOverlayUi(createEmptyProjectorScene());
    const store = new ProjectorControlSnapshotStore();
    const empty = createEmptyProjectorControlWorkspace(createDefaultGuideSettings());

    /* Снимок пульта не содержит сцену и не перетирает выбор видимости. */
    const first = store.publish({ contourThicknessPx: 3 }, empty);
    const workspace = applyProjectorControlWorkspacePatch(empty, first.message.patch);
    const second = store.publish({ contourThicknessPx: 3 }, empty);
    const nextWorkspace = applyProjectorControlWorkspacePatch(workspace, second.message.patch);

    expect(nextWorkspace.contourThicknessPx).toBe(3);
    expect(scene.hideOverlayUi).toBe(true);
    /* Повторная нормализация сцены сохраняет скрытое состояние. */
    expect(normalizeProjectorScene(scene)?.hideOverlayUi).toBe(true);
    expect(hiddenChrome(scene).menuButton).toBe(false);
  });

  it('4. Mousemove не показывает overlay при ручном скрытии', () => {
    const hidden = hideProjectorOverlayUi(createEmptyProjectorScene());
    /* Имитация импульса от движения мыши: uiPulse=true не раскрывает кнопки. */
    const chrome = resolveProjectorStageChrome({
      mode: 'borderless',
      menuVisible: !hidden.hideOverlayUi,
      uiPulse: true,
    });
    expect(chrome.menuButton).toBe(false);
  });

  it('5. uiPulse не отменяет постоянное скрытие', () => {
    const hidden = hideProjectorOverlayUi(createEmptyProjectorScene());
    const visible = showProjectorOverlayUi(hidden);

    expect(
      resolveProjectorStageChrome({
        mode: 'windowed',
        menuVisible: !hidden.hideOverlayUi,
        uiPulse: true,
      }).menuButton,
    ).toBe(false);
    expect(
      resolveProjectorStageChrome({
        mode: 'windowed',
        menuVisible: !hidden.hideOverlayUi,
        uiPulse: false,
      }).menuButton,
    ).toBe(false);
    /* В режиме показа кнопки видны независимо от transient-импульса. */
    expect(
      resolveProjectorStageChrome({
        mode: 'windowed',
        menuVisible: !visible.hideOverlayUi,
        uiPulse: false,
      }).menuButton,
    ).toBe(true);
    expect(
      resolveProjectorStageChrome({
        mode: 'windowed',
        menuVisible: !visible.hideOverlayUi,
        uiPulse: true,
      }).menuButton,
    ).toBe(true);
  });

  it('6. Переключение из пульта обновляет Stage Window', () => {
    /* Модель пути: пульт → App (источник истины) → main → Stage Window. */
    let appScene = createEmptyProjectorScene();
    let stageScene = createEmptyProjectorScene();

    const controlScene = hideProjectorOverlayUi(createEmptyProjectorScene());
    appScene = normalizeProjectorScene(controlScene) ?? appScene;
    stageScene = normalizeProjectorScene(appScene) ?? stageScene;
    expect(stageScene.hideOverlayUi).toBe(true);
    expect(hiddenChrome(stageScene).menuButton).toBe(false);

    const showScene = showProjectorOverlayUi(controlScene);
    appScene = normalizeProjectorScene(showScene) ?? appScene;
    stageScene = normalizeProjectorScene(appScene) ?? stageScene;
    expect(stageScene.hideOverlayUi).toBe(false);
    expect(hiddenChrome(stageScene).menuButton).toBe(true);
  });

  it('7. Повторное открытие пульта получает актуальное состояние', () => {
    /* Stage переключил кнопки клавишей H → push в App/main. */
    const stageScene = toggleProjectorOverlayUi(createEmptyProjectorScene());
    const lastProjectorState = normalizeProjectorScene(stageScene);
    expect(lastProjectorState?.hideOverlayUi).toBe(true);

    /* Новый пульт получает initial.scene = lastProjectorState. */
    const initialScene = normalizeProjectorScene(lastProjectorState);
    expect(initialScene?.hideOverlayUi).toBe(true);
    expect(!initialScene!.hideOverlayUi).toBe(false);

    /* И наоборот: показано → переоткрытие сохраняет видимость. */
    const shownState = normalizeProjectorScene(showProjectorOverlayUi(initialScene!));
    expect(shownState?.hideOverlayUi).toBe(false);
  });

  it('8. Drag region продолжает работать при скрытом overlay', () => {
    const hidden = hideProjectorOverlayUi(createEmptyProjectorScene());

    const borderless = hiddenChrome(hidden, 'borderless');
    expect(borderless.dragRegion).toBe(true);
    expect(borderless.hint).toBe(PROJECTOR_WINDOW_DRAG_HINT);
    expect(borderless.menuButton).toBe(false);
    expect(borderless.windowedButton).toBe(true);

    const windowed = hiddenChrome(hidden, 'windowed');
    expect(windowed.dragRegion).toBe(false);
    expect(windowed.hint).toBeNull();
    /* В оконном режиме «В окно» — ложная кнопка. */
    expect(windowed.windowedButton).toBe(false);

    const fullscreen = hiddenChrome(hidden, 'fullscreen');
    expect(fullscreen.dragRegion).toBe(false);
    expect(fullscreen.hint).toBeNull();
    expect(fullscreen.windowedButton).toBe(true);

    const browser = hiddenChrome(hidden, null);
    expect(browser.dragRegion).toBe(false);
    expect(browser.windowedButton).toBe(false);

    /* Видимый overlay не меняет drag region. */
    const visible = showProjectorOverlayUi(hidden);
    expect(hiddenChrome(visible, 'borderless').dragRegion).toBe(true);
  });
});

describe('BUG-22-B: колёсико не масштабирует изображение', () => {
  it('9. Колёсико не меняет previewScale (зум превью только по размерам)', () => {
    const zoom = resolveProjectorPreviewZoom(400, 300, 1920, 1080);
    expect(zoom).toBeCloseTo(Math.min(400 / 1920, 300 / 1080));
    /* Повторные вызовы (в т.ч. после wheel-событий) не меняют значение. */
    expect(resolveProjectorPreviewZoom(400, 300, 1920, 1080)).toBe(zoom);
    expect(resolveProjectorPreviewZoom(800, 600, 1920, 1080)).toBeGreaterThan(zoom);
    expect(resolveProjectorPreviewZoom(0, 0, 1920, 1080)).toBe(0.1);
    /* Механизм wheel-зума удалён из движка. */
    expect('nextZoomOnWheel' in projectorScene).toBe(false);
  });

  it('10. Колёсико не меняет zoom изображения в Stage Window', () => {
    const view = createProjectorStageView();
    expect(view.zoom).toBe(1);

    /* Панорамирование мышью меняет только pan, zoom остаётся 1. */
    const panned = panProjectorStageView(view, 120, -40);
    expect(panned).toEqual({ zoom: 1, panX: 120, panY: -40 });
    expect(panProjectorStageView(panned, 120, -40)).toBe(panned);
    expect(panProjectorStageView(panned, 0, 0).zoom).toBe(1);
  });

  it('12. Ползунки масштаба слоя продолжают работать (чистая логика)', () => {
    const layer = createProjectorLayer({
      id: 'layer-1',
      name: 'Тест',
      originalDataUrl: 'data:image/png;base64,AAAA',
      x: 15,
      y: -10,
      rotationDeg: 25,
      isMirrored: true,
      scale: 1,
    });
    const scene = {
      ...createEmptyProjectorScene(),
      layers: [layer],
      activeLayerId: 'layer-1',
    };

    const scaled = updateProjectorLayer(scene, 'layer-1', { scale: 1.5 });
    expect(scaled.layers[0].scale).toBe(1.5);
    /* Остальная геометрия не затрагивается. */
    expect(scaled.layers[0]).toMatchObject({
      x: 15,
      y: -10,
      rotationDeg: 25,
      isMirrored: true,
    });
  });
});

/* Проверка гидрации пульта не зависит от сцены (регрессия BUG-21). */
describe('гидрация пульта не трогает видимость кнопок', () => {
  it('патчи workspace не содержат hideOverlayUi', () => {
    const store = new ProjectorControlSnapshotStore();
    const empty = createEmptyProjectorControlWorkspace(createDefaultGuideSettings());
    const { message } = store.publish({ contourThicknessPx: 4 }, empty);
    const hydration = reduceProjectorControlSync(createProjectorControlHydration(), {
      kind: 'message',
      message,
    });
    expect(hydration.patches).toHaveLength(0);
  });
});
