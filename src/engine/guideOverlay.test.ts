/**
 * Юнит-тесты геометрии вспомогательных слоёв разметки:
 * сетка в сантиметрах, крест с диагоналями, концентрические круги,
 * наклонные направляющие, настройки и нормализация.
 * Запуск: npm run test
 */
import { describe, it, expect } from 'vitest';
import {
  GUIDE_COLOR_OPTIONS,
  GUIDE_MAX_OPACITY,
  GUIDE_MIN_OPACITY,
  buildAngledLines,
  buildCircleGuides,
  buildCrossLines,
  buildGuideGeometry,
  buildGridLines,
  createDefaultGuideSettings,
  guideCssColor,
  guideRgba,
  isValidGuideBox,
  normalizeGuideSettings,
} from './guideOverlay';
import type { GuideBox } from './guideOverlay';

/** Тестовый ковёр: 1000×500 px = 100×50 см (10 px на сантиметр). */
const BOX: GuideBox = { x: 0, y: 0, width: 1000, height: 500, widthCm: 100, heightCm: 50 };

/* ------------------------------------------------------------------ */
/*  Настройки по умолчанию и нормализация                              */
/* ------------------------------------------------------------------ */

describe('createDefaultGuideSettings', () => {
  it('все слои выключены по умолчанию', () => {
    const settings = createDefaultGuideSettings();
    expect(settings.gridEnabled).toBe(false);
    expect(settings.crossEnabled).toBe(false);
    expect(settings.circlesEnabled).toBe(false);
    expect(settings.angledEnabled).toBe(false);
  });

  it('угол 45°, шаги 10 см, стиль — голубой 70 %', () => {
    const settings = createDefaultGuideSettings();
    expect(settings.angleDeg).toBe(45);
    expect(settings.gridStepCm).toBe(10);
    expect(settings.circleStepCm).toBe(10);
    expect(settings.angleStepCm).toBe(10);
    expect(settings.color).toBe('cyan');
    expect(settings.opacity).toBe(0.7);
  });
});

describe('normalizeGuideSettings', () => {
  it('мусор → настройки по умолчанию', () => {
    expect(normalizeGuideSettings(null)).toEqual(createDefaultGuideSettings());
    expect(normalizeGuideSettings('строка')).toEqual(createDefaultGuideSettings());
    expect(normalizeGuideSettings(42)).toEqual(createDefaultGuideSettings());
  });

  it('числа зажимаются в допуски', () => {
    const settings = normalizeGuideSettings({
      opacity: 5,
      angleDeg: -30,
      gridStepCm: 0,
      circleStepCm: 10_000,
      angleStepCm: -7,
      color: 'не цвет',
      gridEnabled: 'да',
      crossEnabled: 1,
      circlesEnabled: true,
    });
    expect(settings.opacity).toBe(GUIDE_MAX_OPACITY);
    expect(settings.angleDeg).toBe(0);
    expect(settings.gridStepCm).toBe(1);
    expect(settings.circleStepCm).toBe(500);
    expect(settings.angleStepCm).toBe(1);
    expect(settings.color).toBe('cyan');
    expect(settings.gridEnabled).toBe(false);
    expect(settings.crossEnabled).toBe(false);
    expect(settings.circlesEnabled).toBe(true);
  });

  it('прозрачность не опускается ниже 15 %', () => {
    expect(normalizeGuideSettings({ opacity: 0.01 }).opacity).toBe(GUIDE_MIN_OPACITY);
  });
});

describe('цвет разметки', () => {
  it('каждый цвет палитры имеет корректный hex', () => {
    for (const option of GUIDE_COLOR_OPTIONS) {
      expect(guideCssColor(option.id)).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('guideRgba собирает rgba с заданной прозрачностью', () => {
    expect(guideRgba('cyan', 0.5)).toBe('rgba(56, 189, 248, 0.500)');
    expect(guideRgba('white', 1)).toBe('rgba(248, 250, 252, 1.000)');
  });
});

/* ------------------------------------------------------------------ */
/*  Сетка в сантиметрах                                                 */
/* ------------------------------------------------------------------ */

describe('buildGridLines', () => {
  it('линии идут через каждые 10 см без дублирования границ', () => {
    const lines = buildGridLines(BOX, 10);
    // Вертикальные: 10..90 см → 9 шт; горизонтальные: 10..40 см → 4 шт.
    expect(lines).toHaveLength(13);
    const vertical = lines.filter((line) => line.x1 === line.x2);
    const horizontal = lines.filter((line) => line.y1 === line.y2);
    expect(vertical).toHaveLength(9);
    expect(horizontal).toHaveLength(4);
    // Первая вертикальная линия — 10 см = 100 px.
    expect(vertical[0].x1).toBe(100);
    expect(vertical[0].y1).toBe(0);
    expect(vertical[0].y2).toBe(500);
    expect(vertical[0].label).toBe('10');
    // Первая горизонтальная — 10 см = 100 px.
    expect(horizontal[0].y1).toBe(100);
    expect(horizontal[0].label).toBe('10');
  });

  it('шаг больше габарита — сетка пуста', () => {
    expect(buildGridLines(BOX, 200)).toHaveLength(0);
  });

  it('подписи — целые сантиметры', () => {
    const labels = buildGridLines(BOX, 25)
      .map((line) => line.label)
      .filter((label): label is string => label !== undefined);
    expect(labels).toContain('25');
    expect(labels).toContain('50');
    expect(labels.every((label) => /^\d+$/.test(label))).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/*  Центральный крест и диагонали                                       */
/* ------------------------------------------------------------------ */

describe('buildCrossLines', () => {
  it('ровно 4 линии: две оси через центр и две диагонали', () => {
    const lines = buildCrossLines(BOX);
    expect(lines).toHaveLength(4);
    // Вертикальная ось в центре (500 px).
    expect(lines[0]).toEqual({ x1: 500, y1: 0, x2: 500, y2: 500 });
    // Горизонтальная ось в центре (250 px).
    expect(lines[1]).toEqual({ x1: 0, y1: 250, x2: 1000, y2: 250 });
    // Диагонали — по углам.
    expect(lines[2]).toEqual({ x1: 0, y1: 0, x2: 1000, y2: 500 });
    expect(lines[3]).toEqual({ x1: 1000, y1: 0, x2: 0, y2: 500 });
  });
});

/* ------------------------------------------------------------------ */
/*  Концентрические круги                                               */
/* ------------------------------------------------------------------ */

describe('buildCircleGuides', () => {
  it('радиусы кратны шагу и не выходят за габариты ковра', () => {
    const circles = buildCircleGuides(BOX, 10);
    // min(100, 50) / 2 = 25 см → радиусы 10 и 20 см.
    expect(circles).toHaveLength(2);
    expect(circles.map((circle) => circle.radiusCm)).toEqual([10, 20]);
    // Обе оси по 10 px/см → круг радиусом 10 см = 100 px.
    expect(circles[0].radiusX).toBe(100);
    expect(circles[0].radiusY).toBe(100);
    expect(circles[0].cx).toBe(500);
    expect(circles[0].cy).toBe(250);
  });

  it('центр совпадает с центром ковра', () => {
    const offsetBox: GuideBox = { ...BOX, x: 40, y: 20 };
    const circles = buildCircleGuides(offsetBox, 25);
    expect(circles[0].cx).toBe(540);
    expect(circles[0].cy).toBe(270);
  });
});

/* ------------------------------------------------------------------ */
/*  Наклонные направляющие                                              */
/* ------------------------------------------------------------------ */

describe('buildAngledLines', () => {
  it('90° — вертикальные линии с шагом в сантиметрах', () => {
    const lines = buildAngledLines(BOX, 90, 10);
    // support = 50 см → смещения −50..+50 через 10 → 11 линий.
    expect(lines).toHaveLength(11);
    for (const line of lines) {
      expect(Math.abs(line.x1 - line.x2)).toBeLessThan(1e-6);
    }
    const positions = lines.map((line) => Math.round(line.x1)).sort((a, b) => a - b);
    expect(positions).toEqual([0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);
  });

  it('0° — горизонтальные линии', () => {
    const lines = buildAngledLines(BOX, 0, 10);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(Math.abs(line.y1 - line.y2)).toBeLessThan(1e-6);
      // support = 25 см → 5 линий на 10 см шага.
    }
    expect(lines).toHaveLength(5);
  });

  it('45°: все линии обрезаны по габаритам ковра', () => {
    const lines = buildAngledLines(BOX, 45, 10);
    expect(lines.length).toBeGreaterThan(0);
    const epsilon = 1e-6;
    for (const line of lines) {
      expect(line.x1).toBeGreaterThanOrEqual(-epsilon);
      expect(line.x2).toBeGreaterThanOrEqual(-epsilon);
      expect(line.x1).toBeLessThanOrEqual(BOX.width + epsilon);
      expect(line.x2).toBeLessThanOrEqual(BOX.width + epsilon);
      expect(line.y1).toBeGreaterThanOrEqual(-epsilon);
      expect(line.y2).toBeGreaterThanOrEqual(-epsilon);
      expect(line.y1).toBeLessThanOrEqual(BOX.height + epsilon);
      expect(line.y2).toBeLessThanOrEqual(BOX.height + epsilon);
    }
  });

  it('угол 180° эквивалентен 0° (горизонтальные)', () => {
    expect(buildAngledLines(BOX, 180, 10)).toHaveLength(buildAngledLines(BOX, 0, 10).length);
  });
});

/* ------------------------------------------------------------------ */
/*  Сборка геометрии и валидация бокса                                  */
/* ------------------------------------------------------------------ */

describe('buildGuideGeometry', () => {
  it('все слои выключены → пустая геометрия', () => {
    const geometry = buildGuideGeometry(createDefaultGuideSettings(), BOX);
    expect(geometry.lines).toHaveLength(0);
    expect(geometry.circles).toHaveLength(0);
  });

  it('каждый слой добавляет свою геометрию независимо', () => {
    const settings = createDefaultGuideSettings();
    expect(buildGuideGeometry({ ...settings, crossEnabled: true }, BOX).lines).toHaveLength(4);
    expect(
      buildGuideGeometry({ ...settings, gridEnabled: true, gridStepCm: 25 }, BOX).lines,
    ).toHaveLength(4); // 3 вертикали (25/50/75) + 1 горизонтальная (25)
    expect(
      buildGuideGeometry({ ...settings, circlesEnabled: true, circleStepCm: 25 }, BOX).circles,
    ).toHaveLength(1);
    expect(buildGuideGeometry({ ...settings, angledEnabled: true }, BOX).lines.length).toBeGreaterThan(0);
    // Все слои вместе — сумма.
    const all = buildGuideGeometry(
      {
        ...settings,
        gridEnabled: true,
        crossEnabled: true,
        circlesEnabled: true,
        angledEnabled: true,
      },
      BOX,
    );
    expect(all.lines.length).toBeGreaterThan(4);
    expect(all.circles.length).toBeGreaterThan(0);
  });

  it('невалидный бокс → пустая геометрия', () => {
    const settings = { ...createDefaultGuideSettings(), gridEnabled: true, crossEnabled: true };
    expect(buildGuideGeometry(settings, null).lines).toHaveLength(0);
    expect(
      buildGuideGeometry(settings, { ...BOX, width: 0, widthCm: -1 }).lines,
    ).toHaveLength(0);
  });
});

describe('isValidGuideBox', () => {
  it('принимает корректный бокс и отклоняет нулевые/отрицательные габариты', () => {
    expect(isValidGuideBox(BOX)).toBe(true);
    expect(isValidGuideBox(null)).toBe(false);
    expect(isValidGuideBox({ ...BOX, width: 0 })).toBe(false);
    expect(isValidGuideBox({ ...BOX, height: -5 })).toBe(false);
    expect(isValidGuideBox({ ...BOX, widthCm: 0 })).toBe(false);
    expect(isValidGuideBox({ ...BOX, heightCm: Number.NaN })).toBe(false);
  });
});
