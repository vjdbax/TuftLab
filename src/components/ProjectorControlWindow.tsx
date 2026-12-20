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
  hydratePreparedImage,
  shouldApplyProjectorControlSnapshot,
} from '../engine/projectorControlSync';
import type {
  ProjectorControlSnapshotMessage,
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
  /** Ревизия применённого снимка: отбрасывает опоздавшие сообщения. */
  const appliedRevisionRef = useRef(0);

  /* ------------------ Снимок данных и сцена из App ------------------ */

  useEffect(() => {
    const api = window.api;
    if (!api) return;
    let disposed = false;

    const applyMessage = (message: ProjectorControlSnapshotMessage): void => {
      if (!shouldApplyProjectorControlSnapshot(appliedRevisionRef.current, message.revision)) {
        return;
      }
      appliedRevisionRef.current = message.revision;
      setWorkspace((previous) => applyProjectorControlWorkspacePatch(previous, message.patch));
    };

    void api.projectorControlGetSnapshot().then((initial) => {
      if (disposed || !initial) return;
      const snapshot = initial.snapshot;
      if (
        snapshot &&
        shouldApplyProjectorControlSnapshot(appliedRevisionRef.current, snapshot.revision)
      ) {
        appliedRevisionRef.current = snapshot.revision;
        setWorkspace(snapshot.workspace);
      }
      if (initial.scene) {
        const normalized = normalizeProjectorScene(initial.scene);
        if (normalized) setScene(normalized);
      }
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
  }, []);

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

  const prepared = useMemo(
    () => (workspace.prepared ? hydratePreparedImage(workspace.prepared) : null),
    [workspace.prepared],
  );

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
    />
  );
}
