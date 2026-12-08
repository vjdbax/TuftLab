/**
 * Единый доступ к локальной базе данных приложения.
 * В Electron работает через IPC (файлы в <userData>), в обычном браузере —
 * через localStorage. Все функции асинхронны и типизированы.
 */
import type { AppSettings, SavedProject, SavedProjectMeta, YarnCatalog } from '../types';

const SETTINGS_KEY = 'tuftlab.settings';
const CATALOG_KEY = 'tuftlab.catalog';
const PROJECTS_KEY = 'tuftlab.projects';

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
