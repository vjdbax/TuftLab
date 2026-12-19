/**
 * Единый доступ к локальной базе данных приложения.
 * В Electron работает через IPC (файлы в <userData>), в обычном браузере —
 * через localStorage. Все функции асинхронны и типизированы.
 */
import type {
  AppSettings,
  SavedProject,
  SavedProjectMeta,
  SavedRoomTemplate,
  YarnCatalog,
} from '../types';

const SETTINGS_KEY = 'tuftlab.settings';
const CATALOG_KEY = 'tuftlab.catalog';
const PROJECTS_KEY = 'tuftlab.projects';
const ROOM_TEMPLATES_KEY = 'tuftlab.roomTemplates';

/** Читает значение из localStorage; ошибки (квота, приватный режим) игнорируются. */
function readLocal<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return parsed as T;
  } catch {
    return null;
  }
}

/** Пишет значение в localStorage; при переполнении квоты возвращает false. */
function writeLocal(key: string, value: unknown): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** Настройки расчётов. */
export async function loadSettings(): Promise<AppSettings | null> {
  if (window.api) {
    return window.api.getSettings();
  }
  return readLocal<AppSettings>(SETTINGS_KEY);
}

/** Сохраняет настройки расчётов. */
export async function persistSettings(settings: AppSettings): Promise<boolean> {
  if (window.api) {
    return window.api.saveSettings(settings);
  }
  return writeLocal(SETTINGS_KEY, settings);
}

/** Каталог пряжи (null — ещё не засеян). */
export async function loadCatalog(): Promise<YarnCatalog | null> {
  if (window.api) {
    return window.api.getCatalog();
  }
  return readLocal<YarnCatalog>(CATALOG_KEY);
}

/** Сохраняет каталог пряжи. */
export async function persistCatalog(catalog: YarnCatalog): Promise<boolean> {
  if (window.api) {
    return window.api.saveCatalog(catalog);
  }
  return writeLocal(CATALOG_KEY, catalog);
}

/** Список сохранённых проектов (свежие сверху). */
export async function listProjects(): Promise<SavedProjectMeta[]> {
  if (window.api) {
    return window.api.listProjects();
  }
  const map = readLocal<Record<string, SavedProject>>(PROJECTS_KEY);
  if (!map) return [];
  return Object.values(map)
    .map((project): SavedProjectMeta => ({
      id: project.id,
      name: project.name,
      updatedAt: project.updatedAt,
      thumbnailDataUrl: project.thumbnailDataUrl,
      widthCm: project.widthCm,
      heightCm: project.heightCm,
      priceByn: project.estimate ? project.estimate.priceByn : 0,
    }))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

/** Полный проект по идентификатору (или null). */
export async function loadProject(id: string): Promise<SavedProject | null> {
  if (window.api) {
    return window.api.loadProject(id);
  }
  const map = readLocal<Record<string, SavedProject>>(PROJECTS_KEY);
  if (!map) return null;
  return map[id] ?? null;
}

/** Сохраняет проект. При переполнении квоты localStorage повторяет без эскиза. */
export async function persistProject(project: SavedProject): Promise<boolean> {
  if (window.api) {
    return window.api.saveProject(project);
  }
  const map = readLocal<Record<string, SavedProject>>(PROJECTS_KEY) ?? {};
  map[project.id] = project;
  if (writeLocal(PROJECTS_KEY, map)) return true;
  // Квота переполнена: пробуем без полного эскиза (миниатюра остаётся).
  const lighter: SavedProject = { ...project, imageDataUrl: null };
  map[project.id] = lighter;
  return writeLocal(PROJECTS_KEY, map);
}

/** Удаляет проект; true, если удалён. */
export async function removeProject(id: string): Promise<boolean> {
  if (window.api) {
    return window.api.deleteProject(id);
  }
  const map = readLocal<Record<string, SavedProject>>(PROJECTS_KEY);
  if (!map || !(id in map)) return false;
  delete map[id];
  return writeLocal(PROJECTS_KEY, map);
}

/** Все сохранённые проекты целиком (для полного JSON-бэкапа). */
export async function loadAllProjects(): Promise<SavedProject[]> {
  if (window.api) {
    const metas = await window.api.listProjects();
    const loaded = await Promise.all(metas.map((meta) => window.api?.loadProject(meta.id)));
    return loaded.filter((project): project is SavedProject => project !== null);
  }
  const map = readLocal<Record<string, SavedProject>>(PROJECTS_KEY);
  return map ? Object.values(map) : [];
}

/** Список фото-шаблонов комнат («Примерка в интерьере»). */
export async function listRoomTemplates(): Promise<SavedRoomTemplate[]> {
  if (window.api) {
    return window.api.roomsList();
  }
  const list = readLocal<SavedRoomTemplate[]>(ROOM_TEMPLATES_KEY);
  return Array.isArray(list) ? list : [];
}

/** Создаёт или обновляет фото-шаблон комнаты. */
export async function persistRoomTemplate(template: SavedRoomTemplate): Promise<boolean> {
  if (window.api) {
    return window.api.roomsSave(template);
  }
  const list = readLocal<SavedRoomTemplate[]>(ROOM_TEMPLATES_KEY) ?? [];
  const index = list.findIndex((item) => item.id === template.id);
  if (index >= 0) {
    list[index] = template;
  } else {
    list.push(template);
  }
  return writeLocal(ROOM_TEMPLATES_KEY, list);
}

/** Удаляет фото-шаблон комнаты; true, если удалён. */
export async function removeRoomTemplate(id: string): Promise<boolean> {
  if (window.api) {
    return window.api.roomsDelete(id);
  }
  const list = readLocal<SavedRoomTemplate[]>(ROOM_TEMPLATES_KEY);
  if (!Array.isArray(list)) return false;
  const next = list.filter((item) => item.id !== id);
  if (next.length === list.length) return false;
  return writeLocal(ROOM_TEMPLATES_KEY, next);
}
