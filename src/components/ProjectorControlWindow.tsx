/**
 * Отдельное системное окно пульта Проектора 2.0 (BUG-20, ?mode=projector-control).
 *
 * Окно рендерит существующий интерфейс ProjectorControlModal, но данные
 * получает через IPC-снимок от главного окна (источник истины), а команды
 * (сцена, разметка, быстрый фулскрин) отправляет обратно в главное окно.
 * Окно проекции при этом не затрагивается: оно синхронизируется как раньше.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import type { GuideSettings, ProjectorSceneState } from '../types';
import {
  createEmptyProjectorScene,
  createProjectorBridge,
  normalizeProjectorScene,
} from '../engine/projectorScene';
import type { ProjectorBridge } from '../engine/projectorScene';
import { createDefaultGuideSettings } from '../engine/guideOverlay';
import {
  applyProjectorControlWorkspacePatch,
  createEmptyProjectorControlWorkspace,
  createProjectorControlHydration,
  hydratePreparedImageSafe,
  reduceProjectorControlSync,
} from '../engine/projectorControlSync';
import type {
  ProjectorControlSnapshotMessage,
  ProjectorControlSyncOutcome,
  ProjectorControlWorkspace,
} from '../engine/projectorControlSync';
import ProjectorControlModal from './ProjectorControlModal';

/** Заголовок окна пульта (перекрывает заголовок документа приложения). */
const CONTROL_WINDOW_TITLE = 'TuftLab — Проектор 2.0';

export default function ProjectorControlWindow(): ReactElement {
  const [bridge] = useState<ProjectorBridge>(() => createProjectorBridge());
  const [workspace, setWorkspace] = useState<ProjectorControlWorkspace>(() =>
    createEmptyProjectorControlWorkspace(createDefaultGuideSettings()),
  );
  const [scene, setScene] = useState<ProjectorSceneState>(() => createEmptyProjectorScene());
  /** Локальная копия разметки: обновляется мгновенно, затем подтверждается снимком. */
  const [guides, setGuides] = useState<GuideSettings>(() => createDefaultGuideSettings());
  /**
   * Начальная синхронизация: патчи буферизуются до первого полного
   * снимка (защита от гонки «патч раньше снимка», BUG-21).
   */
  const hydrationRef = useRef(createProjectorControlHydration());
  /** Статус передачи данных для понятного состояния в пульте. */
  const [syncStatus, setSyncStatus] = useState<'syncing' | 'ready' | 'error'>('syncing');
  /** Короткая ошибка передачи (без логирования данных). */
  const [syncError, setSyncError] = useState<string | null>(null);

  /** Применяет результат редьюсера синхронизации к локальному состоянию. */
  const applySyncOutcome = useCallback((outcome: ProjectorControlSyncOutcome): void => {
    hydrationRef.current = outcome.hydration;
    if (outcome.replaceWith !== null) {
      let next = outcome.replaceWith.workspace;
      for (const patch of outcome.patches) {
        next = applyProjectorControlWorkspacePatch(next, patch);
      }
      setWorkspace(next);
    } else if (outcome.patches.length > 0) {
      const patches = outcome.patches;
      setWorkspace((previous) => patches.reduce(applyProjectorControlWorkspacePatch, previous));
    }
    if (outcome.hydration.hydrated) {
      setSyncStatus('ready');
      setSyncError(null);
    }
  }, []);

  /* ------------------ Снимок данных и сцена из App ------------------ */

  useEffect(() => {
    const api = window.api;
    if (!api) {
      setSyncStatus('error');
      setSyncError('Electron API недоступен');
      return;
    }
    let disposed = false;

    const applyMessage = (message: ProjectorControlSnapshotMessage): void => {
      applySyncOutcome(
        reduceProjectorControlSync(hydrationRef.current, { kind: 'message', message }),
      );
    };

    api
      .projectorControlGetSnapshot()
      .then((initial) => {
        if (disposed) return;
        applySyncOutcome(
          reduceProjectorControlSync(hydrationRef.current, {
            kind: 'initial',
            snapshot: initial?.snapshot ?? null,
          }),
        );
        if (initial === null) {
          setSyncStatus('error');
          setSyncError('Главное окно не ответило на запрос снимка данных');
          return;
        }
        if (initial.scene) {
          const normalized = normalizeProjectorScene(initial.scene);
          if (normalized) setScene(normalized);
        }
      })
      .catch(() => {
        if (disposed) return;
        /* Снимок не получен: принимаем патчи напрямую, окно не зависает. */
        applySyncOutcome(
          reduceProjectorControlSync(hydrationRef.current, { kind: 'initial', snapshot: null }),
        );
        setSyncStatus('error');
        setSyncError('Не удалось получить данные главного окна');
      });

    const unsubscribeSnapshot = api.onProjectorControlSnapshot(applyMessage);
    const unsubscribeScene = api.onProjectorControlScene((state) => {
      const normalized = normalizeProjectorScene(state);
      if (normalized) setScene(normalized);
    });
    return () => {
      disposed = true;
      unsubscribeSnapshot();
      unsubscribeScene();
    };
  }, [applySyncOutcome]);

  /* Разметка из снимка подтверждает локальное состояние пользователя. */
  useEffect(() => {
    setGuides(workspace.guides);
  }, [workspace.guides]);

  useEffect(() => {
    document.title = CONTROL_WINDOW_TITLE;
  }, []);

  /* --------------------------- Команды ----------------------------- */

  const handleSceneChange = useCallback((next: ProjectorSceneState): void => {
    setScene(next);
    void window.api?.projectorControlScene(next);
  }, []);

  const handleGuidesChange = useCallback((next: GuideSettings): void => {
    setGuides(next);
    void window.api?.projectorControlGuides(next);
  }, []);

  const handleQuickFullscreen = useCallback((): void => {
    void window.api
      ?.projectorControlQuickFullscreen()
      .finally(() => window.close());
  }, []);

  const handleClose = useCallback(() => window.close(), []);

  /* --------------------------- Данные ------------------------------ */

  const hydrated = useMemo(
    () => (workspace.prepared ? hydratePreparedImageSafe(workspace.prepared) : null),
    [workspace.prepared],
  );
  const prepared = hydrated?.image ?? null;
  const hydrateError = hydrated?.error ?? null;

  return (
    <ProjectorControlModal
      open={true}
      onClose={handleClose}
      closeOnBackdrop={false}
      bridge={bridge}
      scene={scene}
      onSceneChange={handleSceneChange}
      onQuickFullscreen={handleQuickFullscreen}
      prepared={prepared}
      mask={workspace.mask}
      colorMap={workspace.colorMap}
      yarnPalette={workspace.yarnPalette}
      vectorDoc={workspace.vectorDoc}
      contourPaths={workspace.contourPaths}
      contourThicknessPx={workspace.contourThicknessPx}
      projects={workspace.projects}
      guides={guides}
      onGuidesChange={handleGuidesChange}
      syncStatus={hydrateError !== null ? 'error' : syncStatus}
      syncError={hydrateError ?? syncError}
    />
  );
}
