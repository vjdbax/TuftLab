/**
 * Оффлайн-пресеты фонов для живой примерки ковра.
 * Всего два нейтральных студийных фона (светлый и графитовый) —
 * без нарисованных примитивов (треугольников, диванов), чтобы ковёр
 * читался сам по себе. Фоны генерируются локально на OffscreenCanvas,
 * приложение работает полностью оффлайн.
 */

import type { Point2D } from '../engine/interiorMockup';

/** Один пресет фона комнаты. */
export interface InteriorRoomPreset {
  /** Уникальный идентификатор пресета. */
  id: string;
  /** Название для интерфейса. */
  label: string;
  /** Режим размещения ковра. */
  mode: 'floor' | 'wall';
  /** Четыре нормализованных угловые точки (0..1) для дефолтного размещения ковра. */
  defaultCorners: Point2D[];
  /** Функция генерации фона комнаты на целевом холсте. */
  renderBackground: (canvas: OffscreenCanvas) => void;
}

/* ------------------------------------------------------------------ */
/*  1. Светлая студия (нейтральный светлый градиент)                   */
/* ------------------------------------------------------------------ */

function renderLightStudio(canvas: OffscreenCanvas): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;

  // Мягкий вертикальный градиент «полотна»: светлее сверху, чуть теплее снизу.
  const base = ctx.createLinearGradient(0, 0, 0, h);
  base.addColorStop(0, '#f7f7f5');
  base.addColorStop(0.55, '#efeeea');
  base.addColorStop(1, '#e6e4de');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);

  // Радиальное пятно рассеянного света сверху (без жёстких краёв).
  const light = ctx.createRadialGradient(w * 0.5, h * 0.05, 0, w * 0.5, h * 0.05, h * 0.9);
  light.addColorStop(0, 'rgba(255,255,255,0.55)');
  light.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, w, h);

  // Лёгкая виньетка по краям для глубины.
  const vignette = ctx.createRadialGradient(w * 0.5, h * 0.5, h * 0.3, w * 0.5, h * 0.5, h);
  vignette.addColorStop(0, 'rgba(0,0,0,0)');
  vignette.addColorStop(1, 'rgba(0,0,0,0.10)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, w, h);
}

/* ------------------------------------------------------------------ */
/*  2. Тёмный графит (нейтральный тёмный фон)                          */
/* ------------------------------------------------------------------ */

function renderDarkGraphite(canvas: OffscreenCanvas): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;

  // Глубокий графитовый градиент.
  const base = ctx.createLinearGradient(0, 0, w, h);
  base.addColorStop(0, '#23252a');
  base.addColorStop(0.5, '#1b1d21');
  base.addColorStop(1, '#141619');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);

  // Тёплое рассеянное пятно сверху (имитация софита).
  const light = ctx.createRadialGradient(w * 0.5, h * 0.0, 0, w * 0.5, h * 0.0, h * 0.85);
  light.addColorStop(0, 'rgba(255,236,210,0.16)');
  light.addColorStop(1, 'rgba(255,236,210,0)');
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, w, h);

  // Виньетка.
  const vignette = ctx.createRadialGradient(w * 0.5, h * 0.5, h * 0.25, w * 0.5, h * 0.5, h);
  vignette.addColorStop(0, 'rgba(0,0,0,0)');
  vignette.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, w, h);
}

/* ------------------------------------------------------------------ */
/*  Пресеты                                                            */
/* ------------------------------------------------------------------ */

export const INTERIOR_ROOMS: InteriorRoomPreset[] = [
  {
    id: 'studio-light',
    label: 'Светлая студия (на полу)',
    mode: 'floor',
    defaultCorners: [
      { x: 0.22, y: 0.52 },
      { x: 0.78, y: 0.5 },
      { x: 0.84, y: 0.92 },
      { x: 0.16, y: 0.96 },
    ],
    renderBackground: renderLightStudio,
  },
  {
    id: 'graphite-dark',
    label: 'Тёмный графит (на стене)',
    mode: 'wall',
    defaultCorners: [
      { x: 0.18, y: 0.18 },
      { x: 0.82, y: 0.16 },
      { x: 0.84, y: 0.84 },
      { x: 0.16, y: 0.87 },
    ],
    renderBackground: renderDarkGraphite,
  },
];

/**
 * Находит пресет по идентификатору.
 */
export function findInteriorRoom(id: string): InteriorRoomPreset | undefined {
  return INTERIOR_ROOMS.find((room) => room.id === id);
}

/**
 * Возвращает дефолтный пресет (первый).
 */
export function getDefaultInteriorRoom(): InteriorRoomPreset {
  return INTERIOR_ROOMS[0];
}
