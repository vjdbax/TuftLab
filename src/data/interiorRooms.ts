/**
 * Оффлайн-пресеты интерьеров для живой примерки ковра.
 * Все сцены генерируются локально на OffscreenCanvas без внешних URL,
 * чтобы приложение работало полностью оффлайн в .exe.
 */

import type { Point2D } from '../engine/interiorMockup';

/** Один пресет интерьера. */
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
/*  Вспомогательные функции рисования                                 */
/* ------------------------------------------------------------------ */

function drawRect(
  ctx: OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
): void {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

function drawLinearGradientRect(
  ctx: OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color1: string,
  color2: string,
  x0 = 0,
  y0 = 0,
  x1 = 1,
  y1 = 1,
): void {
  const grad = ctx.createLinearGradient(x0, y0, x1, y1);
  grad.addColorStop(0, color1);
  grad.addColorStop(1, color2);
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);
}

function drawRadialGradientRect(
  ctx: OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color1: string,
  color2: string,
  cx: number,
  cy: number,
  r: number,
): void {
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  grad.addColorStop(0, color1);
  grad.addColorStop(1, color2);
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);
}

/* ------------------------------------------------------------------ */
/*  1. Сканди-гостиная (на полу)                                      */
/* ------------------------------------------------------------------ */

function renderScandiLivingRoom(canvas: OffscreenCanvas): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;

  // Светлый паркет в перспективе (пол).
  drawLinearGradientRect(ctx, 0, h * 0.45, w, h * 0.55, '#f5f5f0', '#e8e5d8');

  // Плинтус у стены.
  drawRect(ctx, 0, h * 0.42, w, h * 0.03, '#d4c7b8');

  // Стена за плинтусом (светло-серая).
  drawLinearGradientRect(ctx, 0, 0, w, h * 0.42, '#fafafa', '#eeeeee');

  // Край дивана в правом нижнем углу.
  ctx.fillStyle = '#c0a080';
  ctx.beginPath();
  ctx.moveTo(w * 0.55, h * 0.85);
  ctx.lineTo(w * 0.95, h * 0.88);
  ctx.lineTo(w * 1.0, h * 0.95);
  ctx.lineTo(w * 0.5, h * 1.0);
  ctx.closePath();
  ctx.fill();

  // Тень от дивана.
  ctx.fillStyle = 'rgba(0,0,0,0.15)';
  ctx.beginPath();
  ctx.moveTo(w * 0.55, h * 0.88);
  ctx.lineTo(w * 0.95, h * 0.91);
  ctx.lineTo(w, h * 0.98);
  ctx.lineTo(w * 0.5, h);
  ctx.closePath();
  ctx.fill();

  // Мягкий свет от окна (левая сторона).
  drawRadialGradientRect(
    ctx,
    0,
    0,
    w * 0.4,
    h * 0.4,
    'rgba(255,255,255,0.25)',
    'rgba(255,255,255,0)',
    w * 0.1,
    h * 0.1,
    w * 0.5,
  );
}

/* ------------------------------------------------------------------ */
/*  2. Лофт-студия (на полу)                                          */
/* ------------------------------------------------------------------ */

function renderLoftStudio(canvas: OffscreenCanvas): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;

  // Тёмный бетонный пол в перспективе.
  drawLinearGradientRect(ctx, 0, h * 0.5, w, h * 0.5, '#3d3d3d', '#2a2a2a');

  // Фактурная стена на фоне (кирпич/бетон).
  drawLinearGradientRect(ctx, 0, 0, w, h * 0.5, '#5a5a5a', '#4a4a4a');

  // Линия раздела пол/стена.
  drawRect(ctx, 0, h * 0.48, w, h * 0.04, '#1a1a1a');

  // Окно или проём в правой части стены.
  drawRect(ctx, w * 0.6, h * 0.05, w * 0.25, h * 0.2, '#2a2a2a');
  ctx.strokeStyle = '#4a4a4a';
  ctx.lineWidth = 3;
  ctx.strokeRect(w * 0.6, h * 0.05, w * 0.25, h * 0.2);
}

/* ------------------------------------------------------------------ */
/*  3. Светлая стена (панно)                                          */
/* ------------------------------------------------------------------ */

function renderLightWall(canvas: OffscreenCanvas): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;

  // Светлая интерьерная стена.
  drawLinearGradientRect(ctx, 0, 0, w, h * 0.85, '#fdfdfd', '#f0f0f0');

  // Полоса пола в нижней части.
  drawRect(ctx, 0, h * 0.85, w, h * 0.15, '#e8e8e8');

  // Плинтус.
  drawRect(ctx, 0, h * 0.83, w, h * 0.02, '#d0d0d0');

  // Мягкая верхняя подсветка (свет от потолка).
  drawRadialGradientRect(
    ctx,
    0,
    0,
    w,
    h * 0.3,
    'rgba(255,255,255,0.35)',
    'rgba(255,255,255,0)',
    w * 0.5,
    h * 0.05,
    w * 0.6,
  );
}

/* ------------------------------------------------------------------ */
/*  4. Тёмная галерея (панно)                                         */
/* ------------------------------------------------------------------ */

function renderDarkGallery(canvas: OffscreenCanvas): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;

  // Глубокий графитовый фон.
  drawLinearGradientRect(ctx, 0, 0, w, h, '#1a1a1a', '#0f0f0f');

  // Тёплое пятно спот-света сверху.
  drawRadialGradientRect(
    ctx,
    0,
    0,
    w,
    h * 0.5,
    'rgba(255,210,160,0.15)',
    'rgba(0,0,0,0)',
    w * 0.5,
    h * 0.05,
    w * 0.4,
  );

  // Линия пола в нижней части (тёмная).
  drawRect(ctx, 0, h * 0.9, w, h * 0.1, '#0a0a0a');
}

/* ------------------------------------------------------------------ */
/*  Пресеты                                                           */
/* ------------------------------------------------------------------ */

export const INTERIOR_ROOMS: InteriorRoomPreset[] = [
  {
    id: 'scandi-floor',
    label: 'Сканди-гостиная (на полу)',
    mode: 'floor',
    defaultCorners: [
      { x: 0.25, y: 0.55 },
      { x: 0.75, y: 0.52 },
      { x: 0.8, y: 0.9 },
      { x: 0.2, y: 0.95 },
    ],
    renderBackground: renderScandiLivingRoom,
  },
  {
    id: 'loft-floor',
    label: 'Лофт-студия (на полу)',
    mode: 'floor',
    defaultCorners: [
      { x: 0.2, y: 0.55 },
      { x: 0.8, y: 0.52 },
      { x: 0.85, y: 0.95 },
      { x: 0.15, y: 0.98 },
    ],
    renderBackground: renderLoftStudio,
  },
  {
    id: 'light-wall',
    label: 'Светлая стена (панно)',
    mode: 'wall',
    defaultCorners: [
      { x: 0.2, y: 0.2 },
      { x: 0.8, y: 0.18 },
      { x: 0.82, y: 0.82 },
      { x: 0.18, y: 0.85 },
    ],
    renderBackground: renderLightWall,
  },
  {
    id: 'dark-wall',
    label: 'Тёмная галерея (панно)',
    mode: 'wall',
    defaultCorners: [
      { x: 0.15, y: 0.15 },
      { x: 0.85, y: 0.12 },
      { x: 0.88, y: 0.88 },
      { x: 0.12, y: 0.9 },
    ],
    renderBackground: renderDarkGallery,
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
