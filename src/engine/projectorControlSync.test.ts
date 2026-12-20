import { describe, expect, it } from 'vitest';
import type { ProjectorSceneState, SavedProjectMeta } from '../types';
import { createDefaultGuideSettings } from './guideOverlay';
import { createEmptyProjectorScene } from './projectorScene';
import {
  applyProjectorControlWorkspacePatch,
  createEmptyProjectorControlWorkspace,
  decideProjectorControlOpen,
  diffProjectorControlWorkspace,
  hydratePreparedImage,
  ProjectorControlSnapshotStore,
  projectorControlCloseTargets,
  shouldApplyProjectorControlSnapshot,
  toPreparedImageSnapshot,
} from './projectorControlSync';
import type {
  ProjectorControlInitialState,
  ProjectorControlSnapshotMessage,
  ProjectorControlWorkspace,
} from './projectorControlSync';

const emptyWorkspace = (): ProjectorControlWorkspace =>
  createEmptyProjectorControlWorkspace(createDefaultGuideSettings());

/**
 * Рендер окна пульта: применяет снимки с защитой от устаревших ревизий
 * (как ProjectorControlWindow).
 */
class FakeControlRenderer {
  workspace: ProjectorControlWorkspace = emptyWorkspace();
  scene: ProjectorSceneState = createEmptyProjectorScene();
  appliedRevision = 0;

  applyMessage(message: ProjectorControlSnapshotMessage): boolean {
    if (!shouldApplyProjectorControlSnapshot(this.appliedRevision, message.revision)) {
      return false;
    }
    this.appliedRevision = message.revision;
    this.workspace = applyProjectorControlWorkspacePatch(this.workspace, message.patch);
    return true;
  }

  applyInitial(initial: ProjectorControlInitialState): void {
    const snapshot = initial.snapshot;
    if (
      snapshot &&
      shouldApplyProjectorControlSnapshot(this.appliedRevision, snapshot.revision)
    ) {
      this.appliedRevision = snapshot.revision;
      this.workspace = snapshot.workspace;
    }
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

  /** projector:syncState из главного окна (options.skipControl из App). */
  syncFromApp(state: ProjectorSceneState, options?: { skipControl?: boolean }): void {
    if (this.windows.stage) {
      // окно проекции получает projector:state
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

    const first = main.publishFromApp({ contourThicknessPx: 3 });
    expect(control.applyMessage(first)).toBe(true);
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
    control.applyMessage(main.publishFromApp({ contourThicknessPx: 2 }));
    expect(control.workspace.contourThicknessPx).toBe(2);
    expect(main.getSnapshotForControl()?.snapshot?.revision).toBe(control.appliedRevision);

    /* Пульт закрыт: данные изменились, сообщение не доставлялось. */
    main.closeWindow('control');
    main.publishFromApp({ contourThicknessPx: 7 });

    /* Повторное открытие: создаётся новое окно, снимок из main актуален. */
    expect(main.openControl()).toBe('create');
    expect(main.createdControlWindows).toBe(2);
    const initial = main.getSnapshotForControl() as ProjectorControlInitialState;
    control.applyInitial(initial);

    expect(control.appliedRevision).toBeGreaterThan(1);
    expect(control.workspace.contourThicknessPx).toBe(7);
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
