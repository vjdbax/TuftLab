/**
 * Построение промежуточных диагностических изображений (TASK 008).
 *
 * Чистый TypeScript + массивы RGBA; вызывается только при
 * `captureImages: true`. Большие буферы НЕ копируются: изображения
 * «original» и «preprocessed» сохраняются как ссылки на существующие
 * буферы pipeline, производные растр создаются заново (один проход).
 */
import type { DiagnosticImage, DiagnosticImageName } from './types';
import type { VectorDocument } from '../types';
import { discretizeSubpath } from './metrics';

export type Rgba = Uint8ClampedArray;

export interface RgbTuple {
  r: number;
  g: number;
  b: number;
}

/** Создаёт пустой (прозрачный) RGBA-растр. */
export function createRaster(width: number, height: number): Rgba {
  return new Uint8ClampedArray(Math.max(0, width * height * 4));
}

/** HEX → RGB (допускает 'none' и некорректные строки → null). */
export function parseHexColor(hex: string): RgbTuple | null {
  if (!hex || hex === 'none') return null;
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return null;
  const num = parseInt(clean, 16);
  if (Number.isNaN(num)) return null;
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

/** Детерминированный «хэш-цвет» для id (золотое сечение по тону). */
export function hashColor(id: number): RgbTuple {
  const hue = ((id + 1) * 137.508) % 360;
  return hslToRgb(hue, 0.7, 0.55);
}

export function hslToRgb(h: number, s: number, l: number): RgbTuple {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let rgb: RgbTuple;
  if (hp < 1) rgb = { r: c, g: x, b: 0 };
  else if (hp < 2) rgb = { r: x, g: c, b: 0 };
  else if (hp < 3) rgb = { r: 0, g: c, b: x };
  else if (hp < 4) rgb = { r: 0, g: x, b: c };
  else if (hp < 5) rgb = { r: x, g: 0, b: c };
  else rgb = { r: c, g: 0, b: x };
  const m = l - c / 2;
  return {
    r: Math.round((rgb.r + m) * 255),
    g: Math.round((rgb.g + m) * 255),
    b: Math.round((rgb.b + m) * 255),
  };
}

function setPixel(
  data: Rgba,
  width: number,
  height: number,
  x: number,
  y: number,
  color: RgbTuple,
  alpha = 255
): void {
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const off = (y * width + x) * 4;
  data[off] = color.r;
  data[off + 1] = color.g;
  data[off + 2] = color.b;
  data[off + 3] = alpha;
}

/** Растеризация отрезка (Bresenham) с квадратной кистью толщины thickness. */
export function drawLine(
  data: Rgba,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: RgbTuple,
  thickness = 1
): void {
  const radius = Math.max(0, Math.floor((thickness - 1) / 2));
  let x = Math.round(x0);
  let y = Math.round(y0);
  const xe = Math.round(x1);
  const ye = Math.round(y1);
  const dx = Math.abs(xe - x);
  const dy = -Math.abs(ye - y);
  const sx = x < xe ? 1 : -1;
  const sy = y < ye ? 1 : -1;
  let err = dx + dy;
  // Защита от зависания на вырожденных/очень длинных линиях.
  let guard = (dx - dy) * 2 + 8;
  for (;;) {
    for (let oy = -radius; oy <= radius; oy++) {
      for (let ox = -radius; ox <= radius; ox++) {
        setPixel(data, width, height, x + ox, y + oy, color);
      }
    }
    if ((x === xe && y === ye) || guard-- <= 0) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

/** Штриховка полилинии. */
export function strokePolyline(
  data: Rgba,
  width: number,
  height: number,
  points: readonly { x: number; y: number }[],
  color: RgbTuple,
  thickness = 1,
  closed = false
): void {
  if (points.length < 2) return;
  for (let i = 1; i < points.length; i++) {
    drawLine(
      data,
      width,
      height,
      points[i - 1].x,
      points[i - 1].y,
      points[i].x,
      points[i].y,
      color,
      thickness
    );
  }
  if (closed) {
    const a = points[points.length - 1];
    const b = points[0];
    drawLine(data, width, height, a.x, a.y, b.x, b.y, color, thickness);
  }
}

/**
 * Заливка области, заданной несколькими полигонами, по правилу even-odd
 * (внешний контур + отверстия — ровно то, что представляет группа subpath'ов).
 */
export function fillPolygonsEvenOdd(
  data: Rgba,
  width: number,
  height: number,
  polygons: readonly (readonly { x: number; y: number }[])[],
  color: RgbTuple
): void {
  const edges: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const poly of polygons) {
    if (poly.length < 3) continue;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if (!Number.isFinite(a.x) || !Number.isFinite(a.y)) continue;
      if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
      if (a.y === b.y) continue;
      edges.push({ x0: a.x, y0: a.y, x1: b.x, y1: b.y });
    }
  }
  if (edges.length === 0) return;

  for (let y = 0; y < height; y++) {
    const scanY = y + 0.5;
    const xs: number[] = [];
    for (const e of edges) {
      const ymin = Math.min(e.y0, e.y1);
      const ymax = Math.max(e.y0, e.y1);
      if (scanY < ymin || scanY >= ymax) continue;
      const t = (scanY - e.y0) / (e.y1 - e.y0);
      xs.push(e.x0 + t * (e.x1 - e.x0));
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const from = Math.max(0, Math.ceil(xs[i] - 0.5));
      const to = Math.min(width - 1, Math.floor(xs[i + 1] - 0.5));
      for (let x = from; x <= to; x++) setPixel(data, width, height, x, y, color);
    }
  }
}

/* ------------------------------------------------------------------ */
/*  Производные изображения                                             */
/* ------------------------------------------------------------------ */

/** 3. Растр после квантования: labels → цвета палитры (prep-растр). */
export function buildQuantizedImage(
  labels: Int16Array,
  palette: readonly string[],
  width: number,
  height: number
): DiagnosticImage {
  const data = createRaster(width, height);
  const rgbCache = palette.map((hex) => parseHexColor(hex));
  const n = Math.min(labels.length, width * height);
  for (let i = 0; i < n; i++) {
    const label = labels[i];
    if (label < 0) continue;
    const color = rgbCache[label];
    if (!color) continue;
    const off = i * 4;
    data[off] = color.r;
    data[off + 1] = color.g;
    data[off + 2] = color.b;
    data[off + 3] = 255;
  }
  return { name: 'quantized', width, height, data };
}

/** 4. Карта ярлыков: уникальный цвет на каждый ярлык квантования. */
export function buildLabelMapImage(
  labels: Int16Array,
  width: number,
  height: number
): DiagnosticImage {
  const data = createRaster(width, height);
  const cache = new Map<number, RgbTuple>();
  const n = Math.min(labels.length, width * height);
  for (let i = 0; i < n; i++) {
    const label = labels[i];
    if (label < 0) continue;
    let color = cache.get(label);
    if (!color) {
      color = hashColor(label);
      cache.set(label, color);
    }
    const off = i * 4;
    data[off] = color.r;
    data[off + 1] = color.g;
    data[off + 2] = color.b;
    data[off + 3] = 255;
  }
  return { name: 'labelMap', width, height, data };
}

/** 5. Визуализация связных компонент (по id из labelColorComponents). */
export function buildComponentsImage(
  colorMap: Int16Array,
  ids: Int32Array,
  width: number,
  height: number
): DiagnosticImage {
  const data = createRaster(width, height);
  const cache = new Map<number, RgbTuple>();
  const n = Math.min(ids.length, width * height);
  for (let i = 0; i < n; i++) {
    const id = ids[i];
    if (id < 0 || colorMap[i] < 0) continue;
    let color = cache.get(id);
    if (!color) {
      color = hashColor(id + 1000);
      cache.set(id, color);
    }
    const off = i * 4;
    data[off] = color.r;
    data[off + 1] = color.g;
    data[off + 2] = color.b;
    data[off + 3] = 255;
  }
  return { name: 'components', width, height, data };
}

export interface StrokeSpec {
  points: { x: number; y: number }[];
  closed: boolean;
  color: RgbTuple;
  thickness: number;
}

/** 6/7/8. Штриховая визуализация: сырые цепочки, Безье, тонкие штрихи. */
export function buildStrokesImage(
  name: DiagnosticImageName,
  width: number,
  height: number,
  strokes: readonly StrokeSpec[],
  background: RgbTuple | null = null
): DiagnosticImage {
  const data = createRaster(width, height);
  if (background) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = background.r;
      data[i + 1] = background.g;
      data[i + 2] = background.b;
      data[i + 3] = 255;
    }
  }
  for (const stroke of strokes) {
    strokePolyline(
      data,
      width,
      height,
      stroke.points,
      stroke.color,
      stroke.thickness,
      stroke.closed
    );
  }
  return { name, width, height, data };
}

/** 7. Итоговая векторизация Безье: все пути vectorDoc штриховкой. */
export function buildBezierImage(doc: VectorDocument, width: number, height: number): DiagnosticImage {
  const strokes: StrokeSpec[] = [];
  for (const layer of doc.layers) {
    const layerColor = parseHexColor(layer.color) ?? { r: 0, g: 0, b: 0 };
    for (const path of layer.paths) {
      for (const subpath of path.subpaths) {
        if (subpath.points.length < 2) continue;
        strokes.push({
          points: discretizeSubpath(subpath),
          closed: subpath.closed,
          color: layerColor,
          thickness: 1,
        });
      }
    }
  }
  return buildStrokesImage('bezier', width, height, strokes, { r: 245, g: 245, b: 245 });
}

/** 9. Итоговая композиция слоёв: заливка fill-путей + штриховка stroke-путей. */
export function buildLayerCompositionImage(
  doc: VectorDocument,
  width: number,
  height: number
): DiagnosticImage {
  const data = createRaster(width, height);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 255;
    data[i + 1] = 255;
    data[i + 2] = 255;
    data[i + 3] = 255;
  }
  for (const layer of doc.layers) {
    for (const path of layer.paths) {
      const fill = parseHexColor(path.fill);
      if (fill) {
        const polygons = path.subpaths
          .filter((s) => s.points.length >= 3)
          .map((s) => discretizeSubpath(s));
        fillPolygonsEvenOdd(data, width, height, polygons, fill);
      }
      const stroke = path.stroke !== 'none' ? parseHexColor(path.stroke) : null;
      if (stroke && (!fill || path.stroke !== path.fill)) {
        const thickness = Math.max(1, Math.round(path.strokeWidth || 1));
        for (const subpath of path.subpaths) {
          if (subpath.points.length < 2) continue;
          strokePolyline(
            data,
            width,
            height,
            discretizeSubpath(subpath),
            stroke,
            thickness,
            subpath.closed
          );
        }
      }
    }
  }
  return { name: 'layerComposition', width, height, data };
}
