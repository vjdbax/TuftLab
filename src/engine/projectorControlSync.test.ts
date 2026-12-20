import { describe, expect, it, vi } from 'vitest';
import type {
  ProjectorCalibrationCorners,
  ProjectorSceneState,
  SavedProjectMeta,
} from '../types';
import { createDefaultGuideSettings } from './guideOverlay';
import {
  createEmptyProjectorScene,
  createProjectorLayer,
  normalizeProjectorScene,
  upsertProjectorBaseLayer,
} from './projectorScene';
import type { ProjectorBaseLayerDataUrls } from './projectorScene';
import {
  applyProjectorControlWorkspacePatch,
  createEmptyProjectorControlWorkspace,
  createProjectorControlHydration,
  decideProjectorControlOpen,
  diffProjectorControlWorkspace,
  hydratePreparedImage,
  hydratePreparedImageSafe,
  PROJECTOR_SETTINGS_RESET_CONFIRM,
  ProjectorControlSnapshotStore,
  projectorControlCloseTargets,
  reduceProjectorControlSync,
  requestProjectorSettingsReset,
  resetProjectorControlSettings,
  shouldApplyProjectorControlSnapshot,
  toPreparedImageSnapshot,
} from './projectorControlSync';
import type {
  ProjectorControlHydration,
  ProjectorControlInitialState,
  ProjectorControlSnapshotMessage,
  ProjectorControlSyncOutcome,
  ProjectorControlWorkspace,
  PreparedImageSnapshot,
} from './projectorControlSync';

const emptyWorkspace = (): ProjectorControlWorkspace =>
  createEmptyProjectorControlWorkspace(createDefaultGuideSettings());

/**
 * Рендер окна пульта: начальная гидрация полным снимком с буферизацией
 * ранних патчей, затем защита от устаревших ревизий — как в
 * ProjectorControlWindow (BUG-21).
 */
class FakeControlRenderer {
  workspace: ProjectorControlWorkspace = emptyWorkspace();
  scene: ProjectorSceneState = createEmptyProjectorScene();
  hydration: ProjectorControlHydration = createProjectorControlHydration();

  get appliedRevision(): number {
    return this.hydration.appliedRevision;
  }

  private applyOutcome(outcome: ProjectorControlSyncOutcome): void {
    this.hydration = outcome.hydration;
    if (outcome.replaceWith !== null) {
      let next = outcome.replaceWith.workspace;
      for (const patch of outcome.patches) {
        next = applyProjectorControlWorkspacePatch(next, patch);
      }
      this.workspace = next;
      return;
    }
    for (const patch of outcome.patches) {
      this.workspace = applyProjectorControlWorkspacePatch(this.workspace, patch);
    }
  }

  applyMessage(message: ProjectorControlSnapshotMessage): boolean {
    const before = this.hydration.appliedRevision;
    this.applyOutcome(reduceProjectorControlSync(this.hydration, { kind: 'message', message }));
    /* До гидрации сообщение буферизуется и не применяется — false. */
    return this.hydration.appliedRevision > before;
  }

  applyInitial(initial: ProjectorControlInitialState): void {
    this.applyOutcome(
      reduceProjectorControlSync(this.hydration, { kind: 'initial', snapshot: initial.snapshot }),
    );
    if (initial.scene) this.scene = initial.scene;
  }

  /** Приём сцены из главного окна: команда НЕ отправляется в ответ. */
  receiveScene(state: ProjectorSceneState): void {
    this.scene = state;
  }
}

/**
 * Модель main-процесса и главного окна: те же правила, что в electron/main.ts
 * и App.tsx — открытие без дубликата, публикация снимка, команды пульта,
 * sync с skipControl против циклического эха.
 */
class FakeProjectorMain {
  readonly store = new ProjectorControlSnapshotStore();
  readonly windows = { main: true, control: false, stage: false };
  createdControlWindows = 0;
  focusedControlWindows = 0;
  /** Сообщения «снимок изменился», доставленные окну пульта. */
  readonly snapshotToControl: ProjectorControlSnapshotMessage[] = [];
  /** Сцены, пересланные пульту из projector:syncState. */
  readonly sceneToControl: ProjectorSceneState[] = [];
  /** Сцены, пересланные окну проекции из projector:syncState. */
  readonly sceneToStage: ProjectorSceneState[] = [];
  /** Команды сцены, полученные главным окном от пульта. */
  readonly sceneCommandsToApp: ProjectorSceneState[] = [];
  /** Сцена главного окна (источник истины). */
  appScene: ProjectorSceneState | null = null;
  controlSceneCommands = 0;

  /** projectorControl:open */
  openControl(): 'create' | 'activate' {
    const action = decideProjectorControlOpen(this.windows.control);
    if (action === 'activate') {
      this.focusedControlWindows += 1;
      return action;
    }
    this.windows.control = true;
    this.createdControlWindows += 1;
    return action;
  }

  openStage(): void {
    this.windows.stage = true;
  }

  /** projectorControl:publish от главного окна. */
  publishFromApp(patch: Partial<ProjectorControlWorkspace>): ProjectorControlSnapshotMessage {
    const { message } = this.store.publish(patch, emptyWorkspace());
    if (this.windows.control) this.snapshotToControl.push(message);
    return message;
  }

  /** projectorControl:getSnapshot от окна пульта (main тянет снимок у App). */
  getSnapshotForControl(): ProjectorControlInitialState | null {
    if (!this.windows.control) return null;
    return { snapshot: this.store.current(), scene: this.appScene };
  }

  /** projectorControl:scene от пульта → главное окно. */
  sendSceneFromControl(state: ProjectorSceneState): void {
    if (!this.windows.control || !this.windows.main) return;
    this.controlSceneCommands += 1;
    this.sceneCommandsToApp.push(state);
    /* Главное окно применяет сцену и синхронизирует её с skipControl:
       собственная команда пульту не возвращается эхом. */
    this.appScene = state;
    this.syncFromApp(state, { skipControl: true });
  }

  /** projector:pushState из Stage → App → sync с skipStage (BUG-23). */
  pushStateFromStage(state: ProjectorSceneState): void {
    this.appScene = state;
    this.syncFromApp(state, { skipStage: true });
  }

  /** projector:syncState из главного окна (options.skipControl/skipStage из App). */
  syncFromApp(
    state: ProjectorSceneState,
    options?: { skipControl?: boolean; skipStage?: boolean },
  ): void {
    if (this.windows.stage && options?.skipStage !== true) {
      /* Окно проекции получает projector:state. */
      this.sceneToStage.push(state);
    }
    if (this.windows.control && options?.skipControl !== true) {
      this.sceneToControl.push(state);
    }
  }

  /** Закрытие окна любого вида по правилу projectorControlCloseTargets. */
  closeWindow(kind: 'control' | 'stage' | 'main'): void {
    for (const target of projectorControlCloseTargets(kind)) {
      this.windows[target] = false;
    }
  }
}

describe('жизненный цикл окна пульта', () => {
  it('1. Повторный запрос открытия не создаёт второе окно', () => {
    const main = new FakeProjectorMain();
    expect(main.openControl()).toBe('create');
    expect(main.createdControlWindows).toBe(1);

    expect(main.openControl()).toBe('activate');
    expect(main.createdControlWindows).toBe(1);
  });

  it('2. Повторный запрос активирует существующее окно', () => {
    const main = new FakeProjectorMain();
    main.openControl();
    expect(main.openControl()).toBe('activate');
    expect(main.focusedControlWindows).toBe(1);
    expect(main.createdControlWindows).toBe(1);
  });

  it('3. Закрытие пульта не закрывает окно проекции и главное окно', () => {
    const main = new FakeProjectorMain();
    main.openControl();
    main.openStage();

    main.closeWindow('control');

    expect(main.windows.control).toBe(false);
    expect(main.windows.stage).toBe(true);
    expect(main.windows.main).toBe(true);
    expect(projectorControlCloseTargets('control')).toEqual(['control']);
  });

  it('4. Закрытие окна проекции не закрывает пульт', () => {
    const main = new FakeProjectorMain();
    main.openControl();
    main.openStage();

    main.closeWindow('stage');

    expect(main.windows.stage).toBe(false);
    expect(main.windows.control).toBe(true);
    expect(main.windows.main).toBe(true);
    expect(projectorControlCloseTargets('stage')).toEqual(['stage']);
  });

  it('5. Закрытие главного окна завершает жизненный цикл пульта', () => {
    const main = new FakeProjectorMain();
    main.openControl();
    main.openStage();

    main.closeWindow('main');

    expect(main.windows.main).toBe(false);
    expect(main.windows.control).toBe(false);
    /* Окно проекции не зависит от главного окна (поведение не менялось). */
    expect(main.windows.stage).toBe(true);
    expect(projectorControlCloseTargets('main')).toContain('control');
  });
});

describe('синхронизация данных пульта', () => {
  it('6. Начальный snapshot передаётся при открытии', () => {
    const main = new FakeProjectorMain();
    const control = new FakeControlRenderer();

    main.openControl();
    /* main запрашивает свежий снимок у главного окна и отдаёт пульту. */
    main.publishFromApp({
      contourThicknessPx: 5,
      guides: { ...createDefaultGuideSettings(), gridEnabled: true },
    });
    const initial = main.getSnapshotForControl();
    expect(initial).not.toBeNull();
    control.applyInitial(initial as ProjectorControlInitialState);

    expect(control.appliedRevision).toBeGreaterThan(0);
    expect(control.workspace.contourThicknessPx).toBe(5);
    expect(control.workspace.guides.gridEnabled).toBe(true);
  });

  it('7. Изменения данных главного окна поступают в пульт', () => {
    const main = new FakeProjectorMain();
    const control = new FakeControlRenderer();
    main.openControl();

    /* Начальный снимок при открытии (окно пульта всегда его запрашивает). */
    main.publishFromApp({ contourThicknessPx: 3 });
    control.applyInitial(main.getSnapshotForControl() as ProjectorControlInitialState);
    expect(control.workspace.contourThicknessPx).toBe(3);

    const mask = new Uint8Array([1, 2, 3, 4]);
    const second = main.publishFromApp({ mask });
    /* Патч содержит только изменённое поле. */
    expect(Object.keys(second.patch)).toEqual(['mask']);
    expect(control.applyMessage(second)).toBe(true);
    expect(control.workspace.mask).toBe(mask);
    /* Неизменённые поля сохраняют идентичность. */
    expect(control.workspace.contourThicknessPx).toBe(3);
  });

  it('8. Команды пульта изменяют состояние главного приложения', () => {
    const main = new FakeProjectorMain();
    const control = new FakeControlRenderer();
    main.openControl();

    const scene = createEmptyProjectorScene();
    control.receiveScene(scene);
    main.sendSceneFromControl(control.scene);

    expect(main.sceneCommandsToApp).toHaveLength(1);
    expect(main.appScene).toBe(control.scene);
    /* Сцена из пульта не возвращается пульту эхом (skipControl). */
    expect(main.sceneToControl).toHaveLength(0);
  });

  it('9. Нет циклической синхронизации', () => {
    const main = new FakeProjectorMain();
    const control = new FakeControlRenderer();
    main.openControl();
    control.applyInitial(main.getSnapshotForControl() as ProjectorControlInitialState);

    main.sendSceneFromControl(createEmptyProjectorScene());
    expect(main.controlSceneCommands).toBe(1);

    /* Серия обновлений данных и синхронизаций не порождает новых команд. */
    for (let round = 0; round < 5; round += 1) {
      main.publishFromApp({ contourThicknessPx: round });
      const message = main.snapshotToControl[main.snapshotToControl.length - 1];
      control.applyMessage(message);
      control.receiveScene(main.appScene as ProjectorSceneState);
      main.syncFromApp(main.appScene as ProjectorSceneState, {});
    }

    expect(main.controlSceneCommands).toBe(1);
    expect(main.sceneCommandsToApp).toHaveLength(1);
    /* Сцены, пришедшие пульту извне, не вызывают команд в ответ. */
    expect(main.sceneToControl.length).toBeGreaterThan(0);
  });

  it('10. Повторное открытие пульта получает актуальное состояние', () => {
    const main = new FakeProjectorMain();
    const control = new FakeControlRenderer();

    main.openControl();
    control.applyInitial(main.getSnapshotForControl() as ProjectorControlInitialState);
    control.applyMessage(main.publishFromApp({ contourThicknessPx: 2 }));
    expect(control.workspace.contourThicknessPx).toBe(2);
    expect(main.getSnapshotForControl()?.snapshot?.revision).toBe(control.appliedRevision);

    /* Пульт закрыт: данные изменились, сообщение не доставлялось. */
    main.closeWindow('control');
    main.publishFromApp({ contourThicknessPx: 7 });

    /* Повторное открытие: новое окно с чистой гидрацией, снимок актуален. */
    expect(main.openControl()).toBe('create');
    expect(main.createdControlWindows).toBe(2);
    control.hydration = createProjectorControlHydration();
    control.workspace = emptyWorkspace();
    const initial = main.getSnapshotForControl() as ProjectorControlInitialState;
    control.applyInitial(initial);

    expect(control.appliedRevision).toBeGreaterThan(1);
    expect(control.workspace.contourThicknessPx).toBe(7);
  });

  it('Stage push после drag не возвращается эхом в Stage, но синхронизирует пульт', () => {
    const main = new FakeProjectorMain();
    const control = new FakeControlRenderer();
    main.openControl();
    main.openStage();
    control.applyInitial(main.getSnapshotForControl() as ProjectorControlInitialState);

    const dragged: ProjectorSceneState = {
      ...createEmptyProjectorScene(),
      layers: [
        createProjectorLayer({
          id: 'layer-1',
          name: 'Эскиз TuftLab',
          originalDataUrl: 'data:image/png;base64,A',
          x: 120,
          y: 80,
        }),
      ],
      activeLayerId: 'layer-1',
    };

    main.pushStateFromStage(dragged);

    /* Эха обратно в Stage нет — drag не откатывается (BUG-23). */
    expect(main.sceneToStage).toHaveLength(0);
    /* Пульт получает финальную позицию drag. */
    expect(main.sceneToControl).toHaveLength(1);
    expect(main.sceneToControl[0]).toBe(dragged);
    control.receiveScene(main.sceneToControl[0]);
    expect(control.scene.layers[0]).toMatchObject({ x: 120, y: 80 });

    /* Последующее изменение из App (не из Stage) снова доходит до Stage. */
    const appUpdate: ProjectorSceneState = { ...dragged, showGuides: true };
    main.appScene = appUpdate;
    main.syncFromApp(appUpdate, {});
    expect(main.sceneToStage).toHaveLength(1);
    expect(main.sceneToStage[0]).toBe(appUpdate);
  });
});

describe('дифф и ревизии снимка', () => {
  it('дифф возвращает только поля с новой идентичностью', () => {
    const previous = emptyWorkspace();
    const next: ProjectorControlWorkspace = {
      ...previous,
      contourThicknessPx: 9,
      projects: [{ id: 'p1', name: 'Ковёр' } as SavedProjectMeta],
    };
    const patch = diffProjectorControlWorkspace(previous, next);
    expect(Object.keys(patch).sort()).toEqual(['contourThicknessPx', 'projects']);
    expect(patch.mask).toBeUndefined();
  });

  it('слияние патча сохраняет идентичность неизменённых полей', () => {
    const previous = emptyWorkspace();
    const mask = new Uint8Array([7]);
    const merged = applyProjectorControlWorkspacePatch(previous, { mask });
    expect(merged.mask).toBe(mask);
    expect(merged.prepared).toBe(previous.prepared);
    expect(merged.guides).toBe(previous.guides);
  });

  it('ревизии растут монотонно, устаревшие сообщения отбрасываются', () => {
    const store = new ProjectorControlSnapshotStore();
    const first = store.publish({ contourThicknessPx: 1 }, emptyWorkspace());
    const second = store.publish({ contourThicknessPx: 2 }, emptyWorkspace());

    expect(second.message.revision).toBeGreaterThan(first.message.revision);
    expect(store.current()?.revision).toBe(second.message.revision);

    expect(shouldApplyProjectorControlSnapshot(0, first.message.revision)).toBe(true);
    expect(shouldApplyProjectorControlSnapshot(first.message.revision, first.message.revision)).toBe(
      false,
    );
    expect(
      shouldApplyProjectorControlSnapshot(second.message.revision, first.message.revision),
    ).toBe(false);
    expect(shouldApplyProjectorControlSnapshot(0, Number.NaN)).toBe(false);
  });
});

describe('гидрация данных эскиза', () => {
  it('PreparedImage → снимок → PreparedImage без потери данных', () => {
    /* jsdom не реализует ImageData — достаточно проверить передачу данных. */
    if (typeof globalThis.ImageData === 'undefined') {
      class ImageDataPolyfill {
        readonly colorSpace = 'srgb';
        constructor(
          readonly data: Uint8ClampedArray,
          readonly width: number,
          readonly height: number,
        ) {}
      }
      (globalThis as { ImageData?: unknown }).ImageData = ImageDataPolyfill;
    }

    const width = 2;
    const height = 2;
    const pixels = new Uint8ClampedArray(width * height * 4);
    pixels[0] = 255;
    pixels[3] = 255;
    const original = {
      canvas: document.createElement('canvas'),
      imageData: new ImageData(pixels, width, height),
      width,
      height,
      originalWidth: 400,
      originalHeight: 300,
      hasTransparency: true,
    };

    const snapshot = toPreparedImageSnapshot(original);
    expect(snapshot).not.toBeNull();
    expect(snapshot?.imageData).toBe(pixels);
    expect(snapshot?.originalWidth).toBe(400);

    const hydrated = hydratePreparedImage(snapshot as NonNullable<typeof snapshot>);
    expect(hydrated.width).toBe(width);
    expect(hydrated.height).toBe(height);
    expect(hydrated.originalHeight).toBe(300);
    expect(hydrated.hasTransparency).toBe(true);
    expect(Array.from(hydrated.imageData.data.slice(0, 4))).toEqual([255, 0, 0, 255]);
    expect(toPreparedImageSnapshot(null)).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/*  BUG-21: передача изображения в отдельное окно пульта               */
/* ------------------------------------------------------------------ */

/** Снимок пикселей для тестов (2×2 RGBA). */
const makePreparedSnapshot = (width = 2, height = 2): PreparedImageSnapshot => ({
  imageData: new Uint8ClampedArray(width * height * 4),
  width,
  height,
  originalWidth: width * 10,
  originalHeight: height * 10,
  hasTransparency: false,
});

/** Набор data:URL-ов базового слоя с тегом-идентификатором. */
const dataUrls = (tag: string): ProjectorBaseLayerDataUrls => ({
  originalDataUrl: `data:image/png;base64,${tag}-original`,
  yarnDataUrl: `data:image/png;base64,${tag}-yarn`,
  contoursDarkDataUrl: `data:image/png;base64,${tag}-dark`,
  contoursLightDataUrl: `data:image/png;base64,${tag}-light`,
});

describe('передача изображения в пульт (BUG-21)', () => {
  it('11. Ранний патч не «съедает» полный снимок с той же ревизией', () => {
    const store = new ProjectorControlSnapshotStore();
    const first = store.publish({ prepared: makePreparedSnapshot() }, emptyWorkspace());
    const control = new FakeControlRenderer();

    /* Гонка: сообщение-патч приходит ДО ответа getSnapshot. */
    control.applyMessage(first.message);
    expect(control.hydration.hydrated).toBe(false);
    expect(control.workspace.prepared).toBeNull();

    control.applyInitial({ snapshot: store.current(), scene: null });

    expect(control.hydration.hydrated).toBe(true);
    expect(control.workspace.prepared).not.toBeNull();
    expect(control.workspace.prepared?.width).toBe(2);
    expect(control.appliedRevision).toBe(first.message.revision);
  });

  it('12. Патч новее полного снимка применяется после гидрации', () => {
    const store = new ProjectorControlSnapshotStore();
    const first = store.publish({ prepared: makePreparedSnapshot() }, emptyWorkspace());
    const second = store.publish({ contourThicknessPx: 7 }, emptyWorkspace());
    const control = new FakeControlRenderer();

    control.applyMessage(second.message);
    control.applyInitial({ snapshot: first.snapshot, scene: null });

    expect(control.workspace.prepared).not.toBeNull();
    expect(control.workspace.contourThicknessPx).toBe(7);
    expect(control.appliedRevision).toBe(second.message.revision);
  });

  it('13. Устаревший патч после гидрации отбрасывается', () => {
    const store = new ProjectorControlSnapshotStore();
    const first = store.publish({ contourThicknessPx: 1 }, emptyWorkspace());
    const second = store.publish({ contourThicknessPx: 2 }, emptyWorkspace());
    const control = new FakeControlRenderer();
    control.applyInitial({ snapshot: second.snapshot, scene: null });

    expect(control.applyMessage(first.message)).toBe(false);
    expect(control.workspace.contourThicknessPx).toBe(2);
  });

  it('14. Снимок до/после запроса даёт одинаковое состояние', () => {
    const store = new ProjectorControlSnapshotStore();
    const first = store.publish({ prepared: makePreparedSnapshot() }, emptyWorkspace());
    const second = store.publish(
      { projects: [{ id: 'p1', name: 'panter' } as SavedProjectMeta] },
      emptyWorkspace(),
    );

    const run = (messageFirst: boolean): ProjectorControlWorkspace => {
      const control = new FakeControlRenderer();
      if (messageFirst) {
        control.applyMessage(first.message);
        control.applyInitial({ snapshot: first.snapshot, scene: null });
        control.applyMessage(second.message);
      } else {
        control.applyInitial({ snapshot: first.snapshot, scene: null });
        control.applyMessage(first.message);
        control.applyMessage(second.message);
      }
      return control.workspace;
    };

    const beforeRequest = run(true);
    const afterRequest = run(false);
    expect(beforeRequest).toEqual(afterRequest);
    expect(beforeRequest.prepared).not.toBeNull();
    expect(beforeRequest.projects).toHaveLength(1);
  });

  it('15. Пустой ответ getSnapshot не перетирает буферизованные данные', () => {
    const store = new ProjectorControlSnapshotStore();
    const first = store.publish(
      {
        prepared: makePreparedSnapshot(),
        projects: [{ id: 'p1', name: 'panter' } as SavedProjectMeta],
      },
      emptyWorkspace(),
    );
    const control = new FakeControlRenderer();

    control.applyMessage(first.message);
    /* App не ответил (null): гидрация из буферизованных патчей. */
    control.applyInitial({ snapshot: null, scene: null });

    expect(control.hydration.hydrated).toBe(true);
    expect(control.workspace.prepared).not.toBeNull();
    expect(control.workspace.projects).toHaveLength(1);

    /* Последующие патчи применяются обычным порядком ревизий. */
    const second = store.publish({ contourThicknessPx: 4 }, emptyWorkspace());
    expect(control.applyMessage(second.message)).toBe(true);
    expect(control.workspace.contourThicknessPx).toBe(4);
    expect(control.workspace.prepared).not.toBeNull();
  });

  it('16. Typed arrays переживают клон IPC и гидрацию', () => {
    const pixels = new Uint8ClampedArray([255, 0, 0, 255]);
    const snapshot: PreparedImageSnapshot = {
      imageData: pixels,
      width: 1,
      height: 1,
      originalWidth: 1,
      originalHeight: 1,
      hasTransparency: true,
    };
    const mask = new Uint8Array([1, 0]);
    const colorMap = new Int16Array([3, -2]);
    /* Эмуляция структурного клона при передаче через IPC. */
    const cloned = structuredClone({ snapshot, mask, colorMap });

    /* constructor.name вместо instanceof: jsdom и Node — разные realm. */
    expect(cloned.snapshot.imageData.constructor.name).toBe('Uint8ClampedArray');
    expect(cloned.snapshot.imageData).not.toBe(pixels);
    expect(cloned.mask.constructor.name).toBe('Uint8Array');
    expect(cloned.colorMap.constructor.name).toBe('Int16Array');
    expect(Array.from(cloned.colorMap)).toEqual([3, -2]);

    const hydrated = hydratePreparedImage(cloned.snapshot);
    expect(hydrated.imageData.data).not.toBe(cloned.snapshot.imageData);
    expect(Array.from(hydrated.imageData.data)).toEqual([255, 0, 0, 255]);
  });

  it('17. prepared null не ломает список «Из проектов»', () => {
    const workspace = applyProjectorControlWorkspacePatch(emptyWorkspace(), {
      projects: [
        { id: 'project-1', name: 'panter' } as SavedProjectMeta,
        { id: 'project-2', name: 'ковёр' } as SavedProjectMeta,
      ],
    });
    /* Данные эскиза ещё нет, но список проектов отображается. */
    expect(workspace.prepared).toBeNull();
    expect(workspace.mask).toBeNull();
    expect(workspace.projects.map((project) => project.name)).toEqual(['panter', 'ковёр']);
  });

  it('18. Смена изображения обновляет слой без дубликатов', () => {
    const created = upsertProjectorBaseLayer(createEmptyProjectorScene(), dataUrls('a'), {
      createScale: 0.5,
    });
    expect(created.layers).toHaveLength(1);
    expect(created.activeLayerId).toBe('layer-1');

    const updated = upsertProjectorBaseLayer(created, dataUrls('b'), {});
    expect(updated.layers).toHaveLength(1);
    expect(updated.layers[0].originalDataUrl).toBe(dataUrls('b').originalDataUrl);
    expect(updated.layers[0].yarnDataUrl).toBe(dataUrls('b').yarnDataUrl);
    expect(updated.layers[0].scale).toBe(0.5);
    /* Без изменений → исходная сцена (без лишних ререндеров). */
    expect(upsertProjectorBaseLayer(updated, dataUrls('b'), {})).toBe(updated);
  });

  it('19. Повторное открытие пульта восстанавливает слой без дубликатов', () => {
    const withLayer = upsertProjectorBaseLayer(createEmptyProjectorScene(), dataUrls('a'), {
      createScale: 0.3,
    });
    /* Сцена из снимка уже содержит слой: повторный upsert не дублирует
       и не перетирает масштаб, восстановленный из снимка. */
    const restored = upsertProjectorBaseLayer(withLayer, dataUrls('a'), { createScale: 0.9 });
    expect(restored).toBe(withLayer);
    expect(restored.layers).toHaveLength(1);
    expect(restored.layers[0].scale).toBe(0.3);
  });

  it('20. Геометрия сохраняется полностью при обновлении содержимого', () => {
    const created = upsertProjectorBaseLayer(createEmptyProjectorScene(), dataUrls('a'), {
      createScale: 1,
    });
    const moved: ProjectorSceneState = {
      ...created,
      layers: [
        { ...created.layers[0], x: 120, y: -40, scale: 1.4, rotationDeg: 15, isMirrored: true },
      ],
    };

    /* Мелкое обновление и смена исходного изображения (в т.ч. другого
       размера): обновляется только содержимое, геометрия не сбрасывается. */
    const minor = upsertProjectorBaseLayer(moved, dataUrls('b'), {});
    expect(minor.layers[0]).toMatchObject({
      x: 120,
      y: -40,
      scale: 1.4,
      rotationDeg: 15,
      isMirrored: true,
    });
    expect(minor.layers[0].originalDataUrl).toBe(dataUrls('b').originalDataUrl);

    const newImage = upsertProjectorBaseLayer(moved, dataUrls('c'), { createScale: 0.42 });
    expect(newImage.layers[0].scale).toBe(1.4);
    expect(newImage.layers[0]).toMatchObject({
      x: 120,
      y: -40,
      rotationDeg: 15,
      isMirrored: true,
    });
    expect(newImage.layers[0].originalDataUrl).toBe(dataUrls('c').originalDataUrl);
    expect(newImage.layers).toHaveLength(1);
  });

  it('28. Повреждённый снимок не роняет пульт: возвращается ошибка гидрации', () => {
    if (typeof globalThis.ImageData === 'undefined') {
      class ImageDataPolyfill {
        readonly colorSpace = 'srgb';
        constructor(
          readonly data: Uint8ClampedArray,
          readonly width: number,
          readonly height: number,
        ) {}
      }
      (globalThis as { ImageData?: unknown }).ImageData = ImageDataPolyfill;
    }

    /* Длина пикселей не совпадает с размером → понятная ошибка, не исключение. */
    const broken = hydratePreparedImageSafe({
      ...makePreparedSnapshot(2, 2),
      imageData: new Uint8ClampedArray([1, 2, 3]),
    });
    expect(broken.image).toBeNull();
    expect(broken.error).toContain('повреждённый снимок');

    /* Некорректный размер → ошибка. */
    const zero = hydratePreparedImageSafe({ ...makePreparedSnapshot(0, 0) });
    expect(zero.image).toBeNull();
    expect(zero.error).not.toBeNull();

    /* Корректный снимок гидратируется без ошибки. */
    const valid = hydratePreparedImageSafe(makePreparedSnapshot(2, 2));
    expect(valid.error).toBeNull();
    expect(valid.image?.width).toBe(2);
  });
});

/* ------------------------------------------------------------------ */
/*  BUG-21: сброс настроек проектора                                   */
/* ------------------------------------------------------------------ */

describe('сброс настроек проектора (BUG-21)', () => {
  /** Загрязнённая сцена: конфигурация + слой с геометрией. */
  const dirtyScene = (): ProjectorSceneState => {
    const base = upsertProjectorBaseLayer(createEmptyProjectorScene(), dataUrls('a'), {
      createScale: 0.7,
    });
    const defaults = createEmptyProjectorScene();
    const dirtyCorners: ProjectorCalibrationCorners = [
      { x: 0.1, y: 0.12 },
      { x: 0.9, y: 0.1 },
      { x: 0.87, y: 0.9 },
      { x: 0.13, y: 0.88 },
    ];
    return {
      ...base,
      background: 'white',
      hideOverlayUi: true,
      showGuides: true,
      guides: { ...defaults.guides, gridEnabled: true, crossEnabled: true },
      guidesBoxCm: { widthCm: 120, heightCm: 80 },
      guidesRugNorm: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
      calibration: { enabled: true, showGrid: true, corners: dirtyCorners },
      activeLayerId: 'layer-1',
    };
  };

  it('21. Сброс возвращает конфигурацию к значениям по умолчанию', () => {
    const reset = resetProjectorControlSettings(dirtyScene());
    const defaults = createEmptyProjectorScene();

    expect(reset.background).toBe('black');
    expect(reset.hideOverlayUi).toBe(false);
    expect(reset.showGuides).toBe(false);
    expect(reset.guides).toEqual(defaults.guides);
    expect(reset.calibration).toEqual(defaults.calibration);
    expect(reset.calibration.enabled).toBe(false);
    expect(reset.calibration.showGrid).toBe(false);
    /* Габариты ковра производны от изображения — не настройка. */
    expect(reset.guidesBoxCm).toEqual({ widthCm: 120, heightCm: 80 });
    expect(reset.guidesRugNorm).toEqual({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 });
  });

  it('22. Отмена диалога ничего не меняет', () => {
    const dirty = dirtyScene();
    const confirm = vi.fn(() => false);

    const result = requestProjectorSettingsReset(dirty, confirm);

    expect(result).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(PROJECTOR_SETTINGS_RESET_CONFIRM);
  });

  it('23. Слои, их порядок и выделение сохраняются', () => {
    const dirty = dirtyScene();
    const fileLayer = createProjectorLayer({
      id: 'layer-2',
      name: 'файл.png',
      originalDataUrl: 'data:image/png;base64,file',
    });
    const scene = { ...dirty, layers: [...dirty.layers, fileLayer], activeLayerId: 'layer-2' };

    const reset = resetProjectorControlSettings(scene);

    expect(reset.layers.map((layer) => layer.id)).toEqual(['layer-1', 'layer-2']);
    expect(reset.layers[1].name).toBe('файл.png');
    expect(reset.activeLayerId).toBe('layer-2');
  });

  it('24. data:URL изображений не затираются', () => {
    const reset = resetProjectorControlSettings(dirtyScene());

    expect(reset.layers[0].originalDataUrl).toBe(dataUrls('a').originalDataUrl);
    expect(reset.layers[0].yarnDataUrl).toBe(dataUrls('a').yarnDataUrl);
    expect(reset.layers[0].contoursDarkDataUrl).toBe(dataUrls('a').contoursDarkDataUrl);
    expect(reset.layers[0].contoursLightDataUrl).toBe(dataUrls('a').contoursLightDataUrl);
  });

  it('25. Геометрия слоёв (позиция/масштаб/поворот/зеркало) сохраняется', () => {
    const dirty = dirtyScene();
    const moved: ProjectorSceneState = {
      ...dirty,
      layers: [
        { ...dirty.layers[0], x: 50, y: -30, scale: 1.7, rotationDeg: 9, isMirrored: true },
      ],
    };

    const reset = resetProjectorControlSettings(moved);

    expect(reset.layers[0]).toMatchObject({
      x: 50,
      y: -30,
      scale: 1.7,
      rotationDeg: 9,
      isMirrored: true,
      viewMode: 'original',
      visible: true,
    });
  });

  it('26. Сцена сброса синхронизируется со всеми окнами', () => {
    const reset = resetProjectorControlSettings(dirtyScene());

    /* Нормализация окна проекции не меняет состояние: все окна едины. */
    expect(normalizeProjectorScene(reset)).toEqual(reset);

    /* Команда доходит до открытого окна проекции через sync-мост,
       главное окно (источник истины) применяет её. */
    const main = new FakeProjectorMain();
    main.openControl();
    main.openStage();
    main.sendSceneFromControl(reset);

    expect(main.appScene).toEqual(reset);
    expect(main.sceneToStage).toHaveLength(1);
    expect(main.sceneToStage[0]).toEqual(reset);
  });

  it('27. Сброс не закрывает окна', () => {
    const closeSpy = vi.spyOn(window, 'close').mockImplementation(() => undefined);
    const confirm = vi.fn(() => true);

    const result = requestProjectorSettingsReset(dirtyScene(), confirm);

    expect(result).not.toBeNull();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(closeSpy).not.toHaveBeenCalled();
    closeSpy.mockRestore();
  });
});
