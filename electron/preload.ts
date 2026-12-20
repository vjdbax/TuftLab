import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppSettings,
  ElectronApi,
  GuideSettings,
  ProjectorOpenParams,
  ProjectorSceneState,
  ProjectorStageDisplayGeometry,
  ProjectorSyncOptions,
  ProjectorWindowMode,
  SavedProject,
  SavedRoomTemplate,
  YarnCatalog,
} from '../src/types';
import type {
  ProjectorControlInitialState,
  ProjectorControlSnapshotMessage,
  ProjectorControlWorkspacePatch,
} from '../src/engine/projectorControlSync';

/** Универсальная подписка на канал main → рендер с автоматическим отписыванием. */
function subscribe<T>(channel: string, handler: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => handler(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

/**
 * Единственная точка доступа рендер-процесса к Electron API.
 * contextIsolation: true, nodeIntegration: false — файловая система доступна только через IPC.
 */
const api: ElectronApi = {
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke('storage:getSettings'),
  saveSettings: (settings: AppSettings): Promise<boolean> =>
    ipcRenderer.invoke('storage:saveSettings', settings),
  getCatalog: (): Promise<YarnCatalog | null> => ipcRenderer.invoke('storage:getCatalog'),
  saveCatalog: (catalog: YarnCatalog): Promise<boolean> =>
    ipcRenderer.invoke('storage:saveCatalog', catalog),
  listProjects: () => ipcRenderer.invoke('projects:list'),
  loadProject: (id: string): Promise<SavedProject | null> =>
    ipcRenderer.invoke('projects:load', id),
  saveProject: (project: SavedProject): Promise<boolean> =>
    ipcRenderer.invoke('projects:save', project),
  deleteProject: (id: string): Promise<boolean> => ipcRenderer.invoke('projects:delete', id),
  roomsList: () => ipcRenderer.invoke('rooms:list'),
  roomsSave: (template: SavedRoomTemplate): Promise<boolean> =>
    ipcRenderer.invoke('rooms:save', template),
  roomsDelete: (id: string): Promise<boolean> => ipcRenderer.invoke('rooms:delete', id),

  /* ---- Многоэкранный проектор 2.0 ---- */
  projectorGetDisplays: () => ipcRenderer.invoke('projector:getDisplays'),
  projectorOpen: (params: ProjectorOpenParams): Promise<boolean> =>
    ipcRenderer.invoke('projector:open', params),
  projectorSetWindowMode: (mode): Promise<boolean> =>
    ipcRenderer.invoke('projector:setWindowMode', mode),
  projectorSyncState: (state: ProjectorSceneState, options?: ProjectorSyncOptions): Promise<boolean> =>
    ipcRenderer.invoke('projector:syncState', state, options),
  projectorPushState: (state: ProjectorSceneState): Promise<boolean> =>
    ipcRenderer.invoke('projector:pushState', state),
  projectorRequestState: (): Promise<boolean> => ipcRenderer.invoke('projector:requestState'),
  projectorClose: (): Promise<boolean> => ipcRenderer.invoke('projector:close'),
  projectorExitFullscreen: (): Promise<boolean> =>
    ipcRenderer.invoke('projector:exitFullscreen'),
  onProjectorState: (handler: (state: ProjectorSceneState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: ProjectorSceneState): void =>
      handler(state);
    ipcRenderer.on('projector:state', listener);
    return () => ipcRenderer.removeListener('projector:state', listener);
  },
  onProjectorStageState: (handler: (state: ProjectorSceneState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: ProjectorSceneState): void =>
      handler(state);
    ipcRenderer.on('projector:stageState', listener);
    return () => ipcRenderer.removeListener('projector:stageState', listener);
  },
  onProjectorClosed: (handler: () => void): (() => void) => {
    const listener = (): void => handler();
    ipcRenderer.on('projector:closed', listener);
    return () => ipcRenderer.removeListener('projector:closed', listener);
  },
  onProjectorDisplaysChanged: (handler: () => void): (() => void) => {
    const listener = (): void => handler();
    ipcRenderer.on('projector:displaysChanged', listener);
    return () => ipcRenderer.removeListener('projector:displaysChanged', listener);
  },
  projectorGetDisplayGeometry: (): Promise<ProjectorStageDisplayGeometry | null> =>
    ipcRenderer.invoke('projector:getDisplayGeometry'),
  onProjectorDisplayGeometry: (
    handler: (geometry: ProjectorStageDisplayGeometry) => void,
  ): (() => void) => subscribe<ProjectorStageDisplayGeometry>('projector:displayGeometry', handler),
  onProjectorWindowModeChanged: (
    handler: (mode: ProjectorWindowMode) => void,
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, mode: ProjectorWindowMode): void =>
      handler(mode);
    ipcRenderer.on('projector:windowModeChanged', listener);
    return () => ipcRenderer.removeListener('projector:windowModeChanged', listener);
  },

  /* ---- Отдельное окно пульта Проектора 2.0 (BUG-20) ---- */
  projectorControlOpen: (): Promise<boolean> => ipcRenderer.invoke('projectorControl:open'),
  projectorControlGetSnapshot: (): Promise<ProjectorControlInitialState | null> =>
    ipcRenderer.invoke('projectorControl:getSnapshot'),
  projectorControlPublish: (
    patch: ProjectorControlWorkspacePatch,
  ): Promise<boolean> => ipcRenderer.invoke('projectorControl:publish', patch),
  onProjectorControlSnapshot: (
    handler: (message: ProjectorControlSnapshotMessage) => void,
  ): (() => void) => subscribe<ProjectorControlSnapshotMessage>(
    'projectorControl:snapshot',
    handler,
  ),
  onProjectorControlPublishRequest: (handler: () => void): (() => void) =>
    subscribe<undefined>('projectorControl:publishRequest', () => handler()),
  onProjectorControlOpenChanged: (handler: (open: boolean) => void): (() => void) =>
    subscribe<boolean>('projectorControl:openChanged', handler),
  projectorControlScene: (state: ProjectorSceneState): Promise<boolean> =>
    ipcRenderer.invoke('projectorControl:scene', state),
  onProjectorControlScene: (
    handler: (state: ProjectorSceneState) => void,
  ): (() => void) => subscribe<ProjectorSceneState>('projectorControl:scene', handler),
  projectorControlGuides: (settings: GuideSettings): Promise<boolean> =>
    ipcRenderer.invoke('projectorControl:guides', settings),
  onProjectorControlGuides: (
    handler: (settings: GuideSettings) => void,
  ): (() => void) => subscribe<GuideSettings>('projectorControl:guides', handler),
  projectorControlQuickFullscreen: (): Promise<boolean> =>
    ipcRenderer.invoke('projectorControl:quickFullscreen'),
  onProjectorControlQuickFullscreen: (handler: () => void): (() => void) =>
    subscribe<undefined>('projectorControl:quickFullscreen', () => handler()),
};

contextBridge.exposeInMainWorld('api', api);
