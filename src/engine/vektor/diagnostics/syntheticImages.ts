/**
 * Синтетические изображения для benchmark векторизации (TASK 008).
 *
 * Семь категорий из ТЗ; все генераторы детерминированные (seeded PRNG),
 * чистый TypeScript без внешних зависимостей и файлов. В Git изображения
 * не сохраняются — они создаются на лету при запуске benchmark.
 *
 * Дополнительно можно передать собственный набор PNG-файлов через
 * `--images <dir>` (см. scripts/vectorization-benchmark.ts).
 */
import type { RasterImage } from './types';
import { createRaster, drawLine, fillPolygonsEvenOdd, type RgbTuple } from './images';

/* ------------------------------------------------------------------ */
/*  Минимальный растровый «холст»                                      */
/* ------------------------------------------------------------------ */

class SynthCanvas {
  readonly data: Uint8ClampedArray;

  constructor(
    readonly width: number,
    readonly height: number
  ) {
    this.data = createRaster(width, height);
  }

  fill(color: RgbTuple): void {
    for (let i = 0; i < this.data.length; i += 4) {
      this.data[i] = color.r;
      this.data[i + 1] = color.g;
      this.data[i + 2] = color.b;
      this.data[i + 3] = 255;
    }
  }

  setPixel(x: number, y: number, color: RgbTuple): void {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= this.width || yi >= this.height) return;
    const off = (yi * this.width + xi) * 4;
    this.data[off] = color.r;
    this.data[off + 1] = color.g;
    this.data[off + 2] = color.b;
    this.data[off + 3] = 255;
  }

  fillRect(x: number, y: number, w: number, h: number, color: RgbTuple): void {
    fillPolygonsEvenOdd(
      this.data,
      this.width,
      this.height,
      [
        [
          { x, y },
          { x: x + w, y },
          { x: x + w, y: y + h },
          { x, y: y + h },
        ],
      ],
      color
    );
  }

  fillEllipse(cx: number, cy: number, rx: number, ry: number, color: RgbTuple): void {
    this.fillEllipseGradient(cx, cy, rx, ry, color, color);
  }

  /** Эллипс с радиальным градиентом inner → outer (реалистичные объёмы). */
  fillEllipseGradient(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    inner: RgbTuple,
    outer: RgbTuple
  ): void {
    const x0 = Math.max(0, Math.floor(cx - rx));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + rx));
    const y0 = Math.max(0, Math.floor(cy - ry));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + ry));
    for (let y = y0; y <= y1; y++) {
      const ny = (y + 0.5 - cy) / ry;
      for (let x = x0; x <= x1; x++) {
        const nx = (x + 0.5 - cx) / rx;
        const d2 = nx * nx + ny * ny;
        if (d2 > 1) continue;
        const t = Math.sqrt(d2);
        this.setPixel(x, y, {
          r: Math.round(inner.r + (outer.r - inner.r) * t),
          g: Math.round(inner.g + (outer.g - inner.g) * t),
          b: Math.round(inner.b + (outer.b - inner.b) * t),
        });
      }
    }
  }

  fillPolygon(points: readonly { x: number; y: number }[], color: RgbTuple): void {
    fillPolygonsEvenOdd(this.data, this.width, this.height, [points], color);
  }

  fillGradientRect(
    x: number,
    y: number,
    w: number,
    h: number,
    from: RgbTuple,
    to: RgbTuple,
    vertical = true
  ): void {
    for (let py = y; py < y + h; py++) {
      for (let px = x; px < x + w; px++) {
        const t = vertical
          ? (py - y) / Math.max(1, h - 1)
          : (px - x) / Math.max(1, w - 1);
        this.setPixel(px, py, {
          r: Math.round(from.r + (to.r - from.r) * t),
          g: Math.round(from.g + (to.g - from.g) * t),
          b: Math.round(from.b + (to.b - from.b) * t),
        });
      }
    }
  }

  line(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    color: RgbTuple,
    thickness = 1
  ): void {
    drawLine(this.data, this.width, this.height, x0, y0, x1, y1, color, thickness);
  }

  circleOutline(cx: number, cy: number, r: number, color: RgbTuple, thickness = 1): void {
    const steps = Math.max(24, Math.round(r * 1.5));
    for (let i = 0; i < steps; i++) {
      const a0 = (i / steps) * Math.PI * 2;
      const a1 = ((i + 1) / steps) * Math.PI * 2;
      this.line(
        cx + r * Math.cos(a0),
        cy + r * Math.sin(a0),
        cx + r * Math.cos(a1),
        cy + r * Math.sin(a1),
        color,
        thickness
      );
    }
  }

  toImage(): RasterImage {
    return { width: this.width, height: this.height, data: this.data };
  }
}

/** Детерминированный PRNG (mulberry32). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rgb = (r: number, g: number, b: number): RgbTuple => ({ r, g, b });

/* ------------------------------------------------------------------ */
/*  Генераторы по категориям benchmark                                 */
/* ------------------------------------------------------------------ */

/** 1. Cartoon / illustration — цветная иллюстрация с лицом. */
export function makeCartoonFace(width = 640, height = 480): RasterImage {
  const c = new SynthCanvas(width, height);
  c.fill(rgb(120, 200, 220));

  // Волосы (задний план).
  c.fillEllipse(width / 2, height * 0.52, 170, 190, rgb(60, 40, 30));
  // Лицо.
  const skin = rgb(250, 214, 178);
  c.fillEllipseGradient(width / 2, height * 0.5, 135, 170, rgb(255, 226, 195), rgb(232, 186, 148));
  // Чёлка.
  c.fillPolygon(
    [
      { x: width / 2 - 140, y: height * 0.34 },
      { x: width / 2 + 140, y: height * 0.34 },
      { x: width / 2 + 110, y: height * 0.46 },
      { x: width / 2 + 40, y: height * 0.38 },
      { x: width / 2 - 30, y: height * 0.47 },
      { x: width / 2 - 110, y: height * 0.4 },
    ],
    rgb(60, 40, 30)
  );
  // Глаза: белок, радужка, зрачок, блик.
  for (const side of [-1, 1]) {
    const ex = width / 2 + side * 55;
    const ey = height * 0.5;
    c.fillEllipse(ex, ey, 30, 20, rgb(255, 255, 255));
    c.fillEllipse(ex, ey, 14, 14, rgb(70, 130, 90));
    c.fillEllipse(ex, ey, 6, 6, rgb(20, 20, 20));
    c.setPixel(ex + 4, ey - 4, rgb(255, 255, 255));
    // Бровь.
    c.line(ex - 28, ey - 42, ex + 28, ey - 48, rgb(60, 40, 30), 6);
  }
  // Нос и рот.
  c.line(width / 2, height * 0.56, width / 2 - 8, height * 0.62, rgb(220, 175, 140), 3);
  c.fillEllipseGradient(width / 2, height * 0.7, 42, 22, rgb(230, 90, 100), rgb(190, 60, 75));
  // Щёки.
  c.fillEllipseGradient(width / 2 - 95, height * 0.62, 26, 18, rgb(250, 160, 150), skin);
  c.fillEllipseGradient(width / 2 + 95, height * 0.62, 26, 18, rgb(250, 160, 150), skin);
  // Шея и плечи.
  c.fillRect(width / 2 - 45, height * 0.8, 90, 60, rgb(240, 200, 165));
  c.fillPolygon(
    [
      { x: width * 0.2, y: height },
      { x: width * 0.34, y: height * 0.85 },
      { x: width * 0.66, y: height * 0.85 },
      { x: width * 0.8, y: height },
    ],
    rgb(220, 80, 90)
  );
  return c.toImage();
}

/** 2. Portrait — реалистичный портрет (плавные переходы, близкие оттенки). */
export function makePortraitSoft(width = 512, height = 640): RasterImage {
  const c = new SynthCanvas(width, height);
  c.fillGradientRect(0, 0, width, height, rgb(70, 74, 90), rgb(140, 132, 128), true);

  // Контур волос мягкой градиентной массой.
  c.fillEllipseGradient(width / 2, height * 0.46, 175, 230, rgb(70, 50, 40), rgb(40, 28, 24));
  // Лицо: мягкий объёмный градиент.
  c.fillEllipseGradient(width / 2, height * 0.48, 130, 175, rgb(236, 200, 172), rgb(176, 134, 108));
  // Освещённая сторона.
  c.fillEllipseGradient(width / 2 - 45, height * 0.44, 90, 130, rgb(246, 216, 190), rgb(236, 200, 172));
  // Тень под челюстью.
  c.fillEllipseGradient(width / 2, height * 0.7, 95, 55, rgb(168, 126, 100), rgb(176, 134, 108));
  // Глаза (мягкие тени, близкие тона).
  for (const side of [-1, 1]) {
    const ex = width / 2 + side * 52;
    const ey = height * 0.44;
    c.fillEllipseGradient(ex, ey, 26, 13, rgb(250, 246, 242), rgb(226, 216, 208));
    c.fillEllipse(ex, ey + 1, 9, 9, rgb(86, 66, 48));
    c.fillEllipse(ex, ey + 1, 4, 4, rgb(30, 24, 20));
    c.line(ex - 24, ey - 20, ex + 24, ey - 24, rgb(74, 54, 44), 4);
    c.line(ex - 24, ey - 6, ex + 24, ey - 6, rgb(150, 112, 94), 2);
  }
  // Нос и губы — мягкие переходы.
  c.fillEllipseGradient(width / 2 - 6, height * 0.56, 16, 26, rgb(224, 184, 158), rgb(198, 154, 128));
  c.fillEllipseGradient(width / 2, height * 0.65, 34, 16, rgb(196, 118, 116), rgb(164, 92, 94));
  // Плечи.
  c.fillEllipseGradient(width / 2, height * 1.02, 230, 130, rgb(96, 104, 124), rgb(64, 68, 84));
  // Лёгкое зерно (детерминированное) — имитация фотошума.
  const rnd = mulberry32(7);
  for (let i = 0; i < width * height * 0.06; i++) {
    const x = Math.floor(rnd() * width);
    const y = Math.floor(rnd() * height);
    const off = (y * width + x) * 4;
    const delta = Math.floor(rnd() * 14) - 7;
    c.data[off] = Math.max(0, Math.min(255, c.data[off] + delta));
    c.data[off + 1] = Math.max(0, Math.min(255, c.data[off + 1] + delta));
    c.data[off + 2] = Math.max(0, Math.min(255, c.data[off + 2] + delta));
  }
  return c.toImage();
}

/** 3. Logo — чёткие границы, мало цветов. */
export function makeLogo(width = 512, height = 512): RasterImage {
  const c = new SynthCanvas(width, height);
  c.fill(rgb(255, 255, 255));
  // Знак: круг + «галочка».
  c.fillEllipse(width / 2, height * 0.42, 140, 140, rgb(30, 90, 200));
  c.fillEllipse(width / 2, height * 0.42, 105, 105, rgb(255, 255, 255));
  c.line(width / 2 - 60, height * 0.42, width / 2 - 15, height * 0.48, rgb(30, 90, 200), 22);
  c.line(width / 2 - 15, height * 0.48, width / 2 + 68, height * 0.33, rgb(30, 90, 200), 22);
  // Текстоподобные блоки (заголовок и подзаголовок).
  c.fillRect(width * 0.24, height * 0.68, width * 0.52, 34, rgb(20, 30, 60));
  c.fillRect(width * 0.32, height * 0.78, width * 0.36, 18, rgb(120, 130, 150));
  // Акцентный квадрат.
  c.fillRect(width * 0.78, height * 0.1, 44, 44, rgb(240, 160, 40));
  return c.toImage();
}

/** 4. Detailed illustration — много мелких деталей. */
export function makeDetailedIllustration(width = 768, height = 576): RasterImage {
  const c = new SynthCanvas(width, height);
  c.fill(rgb(250, 246, 235));
  const rnd = mulberry32(42);

  // Мелкая клетка-фон.
  for (let x = 0; x < width; x += 24) c.line(x, 0, x, height, rgb(232, 226, 212), 1);
  for (let y = 0; y < height; y += 24) c.line(0, y, width, y, rgb(232, 226, 212), 1);

  // Цветы: 6 лепестков + серединка, много мелких элементов.
  const petalColors = [rgb(230, 90, 120), rgb(250, 190, 80), rgb(140, 170, 240), rgb(160, 210, 130)];
  for (let i = 0; i < 46; i++) {
    const cx = 40 + rnd() * (width - 80);
    const cy = 40 + rnd() * (height - 80);
    const r = 14 + rnd() * 22;
    const color = petalColors[Math.floor(rnd() * petalColors.length)];
    for (let p = 0; p < 6; p++) {
      const a = (p / 6) * Math.PI * 2;
      c.fillEllipse(cx + Math.cos(a) * r * 0.6, cy + Math.sin(a) * r * 0.6, r * 0.5, r * 0.34, color);
    }
    c.fillEllipse(cx, cy, r * 0.3, r * 0.3, rgb(250, 230, 90));
  }

  // Листья и точки.
  for (let i = 0; i < 90; i++) {
    const x = rnd() * width;
    const y = rnd() * height;
    const s = 4 + rnd() * 9;
    c.fillEllipse(x, y, s, s * 0.55, rgb(70 + Math.floor(rnd() * 60), 150 + Math.floor(rnd() * 60), 70));
  }
  for (let i = 0; i < 140; i++) {
    const x = rnd() * width;
    const y = rnd() * height;
    c.fillEllipse(x, y, 2.5, 2.5, rgb(90, 70, 60));
  }
  // Тонкие стебли.
  for (let i = 0; i < 60; i++) {
    const x = rnd() * width;
    const y = rnd() * height;
    c.line(x, y, x + (rnd() - 0.5) * 60, y + (rnd() - 0.5) * 60, rgb(60, 130, 60), 2);
  }
  return c.toImage();
}

/** 5. Line art — рисунок тонкими линиями. */
export function makeLineArt(width = 640, height = 640): RasterImage {
  const c = new SynthCanvas(width, height);
  c.fill(rgb(255, 255, 255));
  const ink = rgb(25, 25, 30);

  // Концентрические окружности.
  c.circleOutline(width * 0.32, height * 0.34, 150, ink, 2);
  c.circleOutline(width * 0.32, height * 0.34, 110, ink, 2);
  c.circleOutline(width * 0.32, height * 0.34, 70, ink, 2);

  // Звезда.
  const star: { x: number; y: number }[] = [];
  const scx = width * 0.72;
  const scy = height * 0.3;
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 95 : 42;
    const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
    star.push({ x: scx + r * Math.cos(a), y: scy + r * Math.sin(a) });
  }
  for (let i = 0; i < star.length; i++) {
    const a = star[i];
    const b = star[(i + 1) % star.length];
    c.line(a.x, a.y, b.x, b.y, ink, 2);
  }

  // Штриховка (тонкие линии).
  for (let i = 0; i < 46; i++) {
    const y = height * 0.58 + i * 3.4;
    c.line(width * 0.1, y, width * 0.42 + (i % 7) * 12, y, ink, 1);
  }

  // Профиль лица одной линией.
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i <= 60; i++) {
    const t = i / 60;
    const x = width * 0.55 + Math.sin(t * Math.PI * 2.4) * 60 + t * 40;
    const y = height * 0.62 + t * 300 + Math.cos(t * Math.PI * 3) * 26;
    pts.push({ x, y });
  }
  for (let i = 1; i < pts.length; i++) {
    c.line(pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, ink, 2);
  }
  // Мелкие детали-кружки.
  for (let i = 0; i < 30; i++) {
    c.circleOutline(60 + i * 18, height * 0.93, 7, ink, 1);
  }
  return c.toImage();
}

/** 6. Gradient / soft colors — близкие оттенки, плавные переходы. */
export function makeGradientSoft(width = 512, height = 512): RasterImage {
  const c = new SynthCanvas(width, height);
  // Плавный переход персик → розовый → лаванда по вертикали.
  for (let y = 0; y < height; y++) {
    const t = y / (height - 1);
    const from = t < 0.5 ? rgb(255, 214, 190) : rgb(255, 182, 196);
    const to = t < 0.5 ? rgb(255, 182, 196) : rgb(206, 196, 242);
    const k = t < 0.5 ? t * 2 : (t - 0.5) * 2;
    const color: RgbTuple = {
      r: Math.round(from.r + (to.r - from.r) * k),
      g: Math.round(from.g + (to.g - from.g) * k),
      b: Math.round(from.b + (to.b - from.b) * k),
    };
    for (let x = 0; x < width; x++) c.setPixel(x, y, color);
  }
  // Мягкое радиальное пятно света (без жёстких краёв — только смешение).
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = (x - width * 0.35) / 240;
      const dy = (y - height * 0.3) / 240;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > 1) continue;
      const off = (y * width + x) * 4;
      const k = (1 - d) * 0.55;
      c.data[off] = Math.round(c.data[off] + (255 - c.data[off]) * k);
      c.data[off + 1] = Math.round(c.data[off + 1] + (244 - c.data[off + 1]) * k);
      c.data[off + 2] = Math.round(c.data[off + 2] + (230 - c.data[off + 2]) * k);
    }
  }
  // Второе мягкое пятно (холодный акцент).
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = (x - width * 0.72) / 190;
      const dy = (y - height * 0.74) / 190;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > 1) continue;
      const off = (y * width + x) * 4;
      const k = (1 - d) * 0.5;
      c.data[off] = Math.round(c.data[off] + (214 - c.data[off]) * k);
      c.data[off + 1] = Math.round(c.data[off + 1] + (200 - c.data[off + 1]) * k);
      c.data[off + 2] = Math.round(c.data[off + 2] + (240 - c.data[off + 2]) * k);
    }
  }
  return c.toImage();
}

/** 7. Complex composition — много цветовых областей. */
export function makeComplexComposition(width = 800, height = 600): RasterImage {
  const c = new SynthCanvas(width, height);
  c.fill(rgb(250, 250, 248));
  const rnd = mulberry32(2026);
  const palette = [
    rgb(220, 60, 70),
    rgb(40, 110, 210),
    rgb(250, 180, 40),
    rgb(60, 170, 90),
    rgb(150, 80, 200),
    rgb(30, 180, 190),
    rgb(240, 120, 60),
    rgb(90, 90, 160),
  ];

  // Мозаика случайных полигонов.
  for (let i = 0; i < 70; i++) {
    const cx = rnd() * width;
    const cy = rnd() * height;
    const r = 30 + rnd() * 90;
    const sides = 3 + Math.floor(rnd() * 4);
    const pts: { x: number; y: number }[] = [];
    const rot = rnd() * Math.PI * 2;
    for (let s = 0; s < sides; s++) {
      const a = rot + (s / sides) * Math.PI * 2;
      const rr = r * (0.6 + rnd() * 0.6);
      pts.push({ x: cx + rr * Math.cos(a), y: cy + rr * Math.sin(a) });
    }
    c.fillPolygon(pts, palette[Math.floor(rnd() * palette.length)]);
  }

  // Наложенные круги.
  for (let i = 0; i < 40; i++) {
    const x = rnd() * width;
    const y = rnd() * height;
    const r = 14 + rnd() * 55;
    c.fillEllipseGradient(
      x,
      y,
      r,
      r,
      palette[Math.floor(rnd() * palette.length)],
      palette[Math.floor(rnd() * palette.length)]
    );
  }

  // Диагональные полосы.
  for (let i = -10; i < 30; i++) {
    const x0 = i * 42;
    c.line(x0, 0, x0 + height, height, palette[Math.floor(rnd() * palette.length)], 6);
  }

  // Мелкие акценты поверх.
  for (let i = 0; i < 160; i++) {
    const x = rnd() * width;
    const y = rnd() * height;
    const s = 3 + rnd() * 8;
    c.fillRect(x, y, s, s, palette[Math.floor(rnd() * palette.length)]);
  }
  return c.toImage();
}

/* ------------------------------------------------------------------ */
/*  Реестр benchmark-категорий                                          */
/* ------------------------------------------------------------------ */

export interface SyntheticImageDefinition {
  /** Стабильный id кейса (используется в отчёте и путях к изображениям). */
  id: string;
  label: string;
  category: string;
  create: () => RasterImage;
}

/** Семь обязательных категорий benchmark (детерминированно создаются на лету). */
export const BENCHMARK_SYNTHETIC_IMAGES: SyntheticImageDefinition[] = [
  {
    id: 'cartoon-face',
    label: 'Cartoon / illustration — лицо',
    category: 'cartoon',
    create: () => makeCartoonFace(),
  },
  {
    id: 'portrait-soft',
    label: 'Portrait — реалистичный портрет',
    category: 'portrait',
    create: () => makePortraitSoft(),
  },
  {
    id: 'logo-flat',
    label: 'Logo — чёткие границы',
    category: 'logo',
    create: () => makeLogo(),
  },
  {
    id: 'detailed-illustration',
    label: 'Detailed illustration — много деталей',
    category: 'detailed',
    create: () => makeDetailedIllustration(),
  },
  {
    id: 'line-art',
    label: 'Line art — тонкие линии',
    category: 'lineArt',
    create: () => makeLineArt(),
  },
  {
    id: 'gradient-soft',
    label: 'Gradient / soft colors — плавные переходы',
    category: 'gradient',
    create: () => makeGradientSoft(),
  },
  {
    id: 'complex-composition',
    label: 'Complex composition — много областей',
    category: 'complex',
    create: () => makeComplexComposition(),
  },
];
