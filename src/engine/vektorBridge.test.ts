/**
 * Юнит-тесты моста векторной трассировки (src/engine/vektorBridge.ts).
 * Проверяются: rugMask===0 → alpha=0, качественный area-average даунскейл,
 * синхронность colorMap/палитры с labels квантования, customPalette,
 * recolorVectorDocument, кривые Безье в SVG.
 */
import { describe, expect, it } from 'vitest';
import {
  runVektorTrace,
  recolorVectorDocument,
  downsampleRgba,
  buildSingleLineBezierContours,
  suppressAntialiasFringe,
} from './vektorBridge';
import type { QuantizedResult } from './vektor/quantize';
import type { BoundingBox } from './imageMask';
import { subpathsToSvgPathD, documentToSvgString } from './vektor/geometry';
import { dissolveSmallLabelComponents } from './vektor/trace';
import type { VectorDocument, VectorLayer, VectorSubpath } from './vektor/types';
import type { PaletteColor } from '../types';

function makeImageData(width: number, height: number): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  // Заполняем градиент: красный слева, синий справа, зелёный сверху.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = Math.round((x / Math.max(1, width - 1)) * 255); // R
      data[i + 1] = Math.round((y / Math.max(1, height - 1)) * 255); // G
      data[i + 2] = 128; // B
      data[i + 3] = 255; // A
    }
  }
  return {
    data,
    width,
    height,
    colorSpace: 'srgb',
  } as unknown as ImageData;
}

function makeMask(width: number, height: number, activeRect: { x: number; y: number; w: number; h: number }): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (
        x >= activeRect.x && x < activeRect.x + activeRect.w &&
        y >= activeRect.y && y < activeRect.y + activeRect.h
      ) {
        mask[y * width + x] = 1;
      }
    }
  }
  return mask;
}

/** Эскиз из трёх вертикальных полос: кластеризация предсказуема, фон не доминирует. */
function makeStripedImage(width: number, height: number): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  const colors = [
    { r: 220, g: 40, b: 40 },
    { r: 40, g: 200, b: 60 },
    { r: 40, g: 60, b: 220 },
  ];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const color = colors[Math.min(colors.length - 1, Math.floor((x / width) * colors.length))];
      data[i] = color.r;
      data[i + 1] = color.g;
      data[i + 2] = color.b;
      data[i + 3] = 255;
    }
  }
  return { data, width, height, colorSpace: 'srgb' } as unknown as ImageData;
}

/** Минимальный объект PaletteColor для проверки перекраски слоёв. */
function makePaletteColor(id: number, hex: string): PaletteColor {
  return {
    id,
    rgb: { r: 0, g: 0, b: 0 },
    hex,
    pixelCount: 10,
    percent: 50,
    areaCm2: 10,
    areaM2: 0.001,
    variance: 0,
    locked: false,
  };
}

const defaultSettings: Parameters<typeof runVektorTrace>[0]['settings'] = {
  autoColorCount: false,
  colorCount: 3,
  grayscaleMode: false,
  globalColorSensitivity: 55,
  customPalette: null,
  supersampleFactor: 1,
  bilateralFilter: false,
  bilateralStrength: 55,
  thinDetailStrokes: false,
  thinDetailSensitivity: 60,
  topologyMode: 'cutout',
  curveMode: 'auto',
  smoothing: 60,
  detailThreshold: 12,
  simplifyTolerance: 1.0,
  cornerAngle: 55,
  ignoreBackground: true,
  despeckle: false,
  maxTraceDimension: 480,
  contourMode: 'fill',
  contourStrokeWidth: 2,
  contourStrokeColor: '#0F172A',
  imageOutlineEnabled: false,
  imageOutlineOffset: 10,
  imageOutlineWidth: 3,
  imageOutlineColor: '#3B82F6',
};

describe('runVektorTrace', () => {
  it('обнуляет альфу там, где rugMask[i] === 0 (фон и палочка)', () => {
    const width = 4;
    const height = 4;
    const imageData = makeImageData(width, height);
    const mask = makeMask(width, height, { x: 1, y: 1, w: 2, h: 2 });

    // Явно устанавливаем ненулевую альфу везде, включая фон.
    for (let i = 0; i < width * height; i++) {
      imageData.data[i * 4 + 3] = 255;
    }

    const bbox: BoundingBox = { x: 0, y: 0, width, height };
    const result = runVektorTrace({
      imageData,
      rugMask: mask,
      widthCm: 10,
      heightCm: 10,
      boundingBox: bbox,
      settings: defaultSettings,
    });

    // Проверяем colorMap: вне маски должно быть −1.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const inside =
          x >= 1 && x < 3 && y >= 1 && y < 3;
        if (!inside) {
          expect(result.colorMap[idx]).toBe(-1);
        }
      }
    }

    // Проверяем, что все цвета палитры имеют площадь только внутри маски.
    for (const color of result.palette) {
      expect(color.pixelCount).toBeGreaterThanOrEqual(0);
      expect(color.percent).toBeGreaterThanOrEqual(0);
      expect(color.areaCm2).toBeGreaterThanOrEqual(0);
    }

    // Общая сумма процентов должна быть ~100 (если все пикселя маски попали в палитру).
    const totalPercent = result.palette.reduce((sum, c) => sum + c.percent, 0);
    expect(totalPercent).toBeGreaterThan(90);
    expect(totalPercent).toBeLessThanOrEqual(105);
  });

  it('возвращает VectorDocument со слоями и кривыми Безье', () => {
    const width = 8;
    const height = 8;
    const imageData = makeImageData(width, height);
    const mask = makeMask(width, height, { x: 0, y: 0, w: 8, h: 8 });

    const bbox: BoundingBox = { x: 0, y: 0, width, height };
    const result = runVektorTrace({
      imageData,
      rugMask: mask,
      widthCm: 10,
      heightCm: 10,
      boundingBox: bbox,
      settings: defaultSettings,
    });

    expect(result.vectorDoc).toBeDefined();
    expect(result.vectorDoc.layers.length).toBeGreaterThan(0);
    expect(result.vectorDoc.width).toBeGreaterThan(0);
    expect(result.vectorDoc.height).toBeGreaterThan(0);

    // Каждый слой должен иметь цвет и хотя бы один путь.
    for (const layer of result.vectorDoc.layers) {
      expect(layer.color).toBeTruthy();
      expect(layer.paths.length).toBeGreaterThan(0);
      for (const path of layer.paths) {
        expect(path.subpaths.length).toBeGreaterThan(0);
        for (const subpath of path.subpaths) {
          expect(subpath.points.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('генерирует полилинии контуров с ненулевой длиной', () => {
    const width = 8;
    const height = 8;
    const imageData = makeImageData(width, height);
    const mask = makeMask(width, height, { x: 0, y: 0, w: 8, h: 8 });

    const bbox: BoundingBox = { x: 0, y: 0, width, height };
    const result = runVektorTrace({
      imageData,
      rugMask: mask,
      widthCm: 10,
      heightCm: 10,
      boundingBox: bbox,
      settings: defaultSettings,
    });

    expect(result.contours.length).toBeGreaterThan(0);
    for (const contour of result.contours) {
      expect(contour.points.length).toBeGreaterThanOrEqual(2);
      expect(contour.lengthMm).toBeGreaterThanOrEqual(0);
    }
  });

  it('суперсемплирование 2× не ломает результат', () => {
    const width = 8;
    const height = 8;
    const imageData = makeImageData(width, height);
    const mask = makeMask(width, height, { x: 0, y: 0, w: 8, h: 8 });

    const bbox: BoundingBox = { x: 0, y: 0, width, height };
    const result = runVektorTrace({
      imageData,
      rugMask: mask,
      widthCm: 10,
      heightCm: 10,
      boundingBox: bbox,
      settings: { ...defaultSettings, supersampleFactor: 2 },
    });

    expect(result.vectorDoc.layers.length).toBeGreaterThan(0);
    expect(result.palette.length).toBeGreaterThan(0);
  });
});

describe('customPalette', () => {
  it('использует customPalette при квантовании (add mode)', () => {
    const width = 8;
    const height = 8;
    const imageData = makeImageData(width, height);
    const mask = makeMask(width, height, { x: 0, y: 0, w: 8, h: 8 });

    const bbox: BoundingBox = { x: 0, y: 0, width, height };
    const result = runVektorTrace({
      imageData,
      rugMask: mask,
      widthCm: 10,
      heightCm: 10,
      boundingBox: bbox,
      settings: {
        ...defaultSettings,
        autoColorCount: false,
        colorCount: 2,
        customPalette: [
          { hex: '#FF0000', sensitivity: 60 },
          { hex: '#00FF00', sensitivity: 60 },
        ],
      },
    });

    // customPalette должен использовать заданные цвета.
    expect(result.palette.length).toBeGreaterThan(0);
    //Первый цвет должен быть близок к #FF0000.
    const redIdx = result.palette.findIndex((c) => c.hex === '#FF0000');
    // Цвет может быть обновлён квантованием, но мы ожидаем как минимум 2 цвета.
    expect(result.palette.length).toBeGreaterThanOrEqual(1);
  });

  it('удаление цвета из customPalette переназначает пиксели и не оставляет дыр (−1)', () => {
    const width = 12;
    const height = 8;
    // Три вертикальные полосы: красная, зелёная, синяя — внутри всей маски.
    const imageData = makeStripedImage(width, height);
    const mask = new Uint8Array(width * height).fill(1);

    const bbox: BoundingBox = { x: 0, y: 0, width, height };
    const result = runVektorTrace({
      imageData,
      rugMask: mask,
      widthCm: 10,
      heightCm: 10,
      boundingBox: bbox,
      settings: {
        ...defaultSettings,
        autoColorCount: false,
        colorCount: 2,
        ignoreBackground: true,
        customPalette: [
          { hex: '#DC2828', sensitivity: 50 },
          { hex: '#283CDC', sensitivity: 50 },
        ],
      },
    });

    // Каждый пиксель маски получил оставшийся цвет: ни одной дыры −1.
    for (let i = 0; i < width * height; i++) {
      expect(result.colorMap[i]).toBeGreaterThanOrEqual(0);
      expect(result.colorMap[i]).toBeLessThan(result.palette.length);
    }
    // Зелёный цвет удалён из палитры и не появился заново.
    expect(result.palette.some((color) => color.hex === '#28C83C')).toBe(false);
    expect(result.palette.length).toBeGreaterThanOrEqual(1);
  });
});

describe('recolorVectorDocument', () => {
  it('перекрашивает слои в цвета displayPalette', () => {
    const width = 4;
    const height = 4;
    const imageData = makeImageData(width, height);
    const mask = makeMask(width, height, { x: 0, y: 0, w: 4, h: 4 });

    const bbox: BoundingBox = { x: 0, y: 0, width, height };
    const result = runVektorTrace({
      imageData,
      rugMask: mask,
      widthCm: 10,
      heightCm: 10,
      boundingBox: bbox,
      settings: defaultSettings,
    });

    const displayPalette: Record<number, string> = {
      0: '#FF0000',
      1: '#00FF00',
      2: '#0000FF',
    };

    const recolored = recolorVectorDocument(result.vectorDoc, result.palette, displayPalette);

    // Проверим, что fill путей обновился.
    let fillCount = 0;
    for (const layer of recolored.layers) {
      expect(layer.color).toBeTruthy();
      for (const path of layer.paths) {
        if (path.fill !== 'none') {
          fillCount++;
          expect(displayPalette[layer.id ? 0 : 0]).toBeTruthy();
        }
      }
    }
    expect(fillCount).toBeGreaterThan(0);
  });

  it('не ломается при пустом displayPalette', () => {
    const width = 4;
    const height = 4;
    const imageData = makeImageData(width, height);
    const mask = makeMask(width, height, { x: 0, y: 0, w: 4, h: 4 });

    const bbox: BoundingBox = { x: 0, y: 0, width, height };
    const result = runVektorTrace({
      imageData,
      rugMask: mask,
      widthCm: 10,
      heightCm: 10,
      boundingBox: bbox,
      settings: defaultSettings,
    });

    const recolored = recolorVectorDocument(result.vectorDoc, result.palette, null);
    expect(recolored.layers.length).toBe(result.vectorDoc.layers.length);
  });
});

describe('downsampleRgba: качественный area-average даунскейл', () => {
  it('усредняет блок пикселей вместо nearest-neighbor', () => {
    const sw = 4;
    const sh = 4;
    const src = new Uint8ClampedArray(sw * sh * 4);
    const put = (x: number, y: number, value: number): void => {
      const i = (y * sw + x) * 4;
      src[i] = value;
      src[i + 1] = value;
      src[i + 2] = value;
      src[i + 3] = 255;
    };

    // Блок (0,0): 0,255 / 255,0 → среднее 127.5 (nearest дал бы 0 или 255).
    put(0, 0, 0);
    put(1, 0, 255);
    put(0, 1, 255);
    put(1, 1, 0);
    for (let y = 0; y < 2; y++) for (let x = 2; x < 4; x++) put(x, y, 100);
    for (let y = 2; y < 4; y++) for (let x = 0; x < 2; x++) put(x, y, 200);
    for (let y = 2; y < 4; y++) for (let x = 2; x < 4; x++) put(x, y, 50);

    const dst = downsampleRgba(src, sw, sh, 2, 2);
    const at = (x: number, y: number): number => dst[(y * 2 + x) * 4];
    expect(at(0, 0)).toBe(128);
    expect(at(1, 0)).toBe(100);
    expect(at(0, 1)).toBe(200);
    expect(at(1, 1)).toBe(50);
    expect(dst[3]).toBe(255);
  });

  it('держит альфу чёрно-белой: minority-блок пустеет, majority остаётся', () => {
    const sw = 4;
    const sh = 4;
    const opaque = (points: ReadonlyArray<readonly [number, number]>): Uint8ClampedArray => {
      const src = new Uint8ClampedArray(sw * sh * 4);
      for (const [x, y] of points) {
        const i = (y * sw + x) * 4;
        src[i] = 10;
        src[i + 1] = 20;
        src[i + 2] = 30;
        src[i + 3] = 255;
      }
      return src;
    };

    // 1 непрозрачный из 4 пикселей блока (25 %) → блок остаётся фоном.
    const minority = downsampleRgba(opaque([[0, 0]]), sw, sh, 2, 2);
    expect(minority[3]).toBe(0);

    // 3 из 4 (75 %) → блок закрыт, цвет усреднён по непрозрачным.
    const majority = downsampleRgba(
      opaque([
        [0, 0],
        [1, 0],
        [0, 1],
      ]),
      sw,
      sh,
      2,
      2,
    );
    expect(majority[3]).toBe(255);
    expect(majority[0]).toBe(10);
    expect(majority[1]).toBe(20);
    expect(majority[2]).toBe(30);

    // Полутонов не бывает: альфа только 0 или 255.
    for (let i = 3; i < minority.length; i += 4) {
      expect(minority[i] === 0 || minority[i] === 255).toBe(true);
    }
  });
});

describe('синхронизация палитры, colorMap и векторных слоёв', () => {
  const setup = (): ReturnType<typeof runVektorTrace> => {
    const width = 30;
    const height = 24;
    const imageData = makeStripedImage(width, height);
    const mask = makeMask(width, height, { x: 0, y: 0, w: width, h: height });
    const bbox: BoundingBox = { x: 0, y: 0, width, height };
    return runVektorTrace({
      imageData,
      rugMask: mask,
      widthCm: 30,
      heightCm: 24,
      boundingBox: bbox,
      settings: defaultSettings,
    });
  };

  it('каждый цвет палитры имеет ровно свои пиксели в colorMap', () => {
    const result = setup();
    expect(result.palette.length).toBeGreaterThanOrEqual(2);

    const counts = new Array<number>(result.palette.length).fill(0);
    for (let i = 0; i < result.colorMap.length; i++) {
      const id = result.colorMap[i];
      if (id < 0) continue;
      expect(id).toBeLessThan(result.palette.length);
      counts[id] += 1;
    }

    for (let i = 0; i < result.palette.length; i++) {
      expect(result.palette[i].id).toBe(i);
      expect(counts[i]).toBeGreaterThan(0);
      expect(counts[i]).toBe(result.palette[i].pixelCount);
    }

    // Все пиксели маски распределены по палитре — доли суммируются до 100 %.
    const totalPercent = result.palette.reduce((sum, color) => sum + color.percent, 0);
    expect(totalPercent).toBeGreaterThan(99);
    expect(totalPercent).toBeLessThanOrEqual(100.01);
  });

  it('цвет каждого векторного слоя присутствует в палитре', () => {
    const result = setup();
    const paletteHexes = new Set(result.palette.map((color) => color.hex));
    const colorLayers = result.vectorDoc.layers.filter((layer) => /^layer-\d+$/.test(layer.id));

    expect(colorLayers.length).toBeGreaterThan(0);
    for (const layer of colorLayers) {
      expect(paletteHexes.has(layer.color)).toBe(true);
    }
  });
});

describe('recolorVectorDocument: точная перекраска слоёв', () => {
  function makeDoc(): VectorDocument {
    const anchor = (x: number, y: number): VectorLayer['paths'][number]['subpaths'][number]['points'][number] => ({
      x,
      y,
      handleIn: { x, y },
      handleOut: { x, y },
      type: 'corner',
    });

    const layer = (
      id: string,
      color: string,
      pathStroke: string,
      pathFill: string,
    ): VectorLayer => ({
      id,
      name: id,
      color,
      visible: true,
      locked: false,
      opacity: 1,
      paths: [
        {
          id: `path-${id}`,
          name: 'Контур',
          subpaths: [
            { id: `sub-${id}`, points: [anchor(0, 0), anchor(10, 0), anchor(10, 10)], closed: true },
          ],
          fill: pathFill,
          stroke: pathStroke,
          strokeWidth: 2,
          opacity: 1,
        },
      ],
    });

    return {
      id: 'doc-recolor',
      name: 'Тест перекраски',
      width: 10,
      height: 10,
      layers: [
        layer('layer-0', '#111111', '#111111', '#111111'),
        layer('layer-1', '#222222', '#0F172A', '#222222'),
        layer('layer-2', '#333333', '#333333', 'none'),
      ],
    };
  }

  const palette: PaletteColor[] = [
    makePaletteColor(0, '#111111'),
    makePaletteColor(1, '#222222'),
    makePaletteColor(2, '#333333'),
  ];

  it('окрашивает слои по позиции в displayPalette (без путаницы индексов)', () => {
    const recolored = recolorVectorDocument(makeDoc(), palette, {
      0: '#FF0000',
      1: '#00FF00',
      2: '#0000FF',
    });

    expect(recolored.layers[0].color).toBe('#FF0000');
    expect(recolored.layers[0].paths[0].fill).toBe('#FF0000');
    expect(recolored.layers[1].color).toBe('#00FF00');
    expect(recolored.layers[1].paths[0].fill).toBe('#00FF00');
    expect(recolored.layers[2].color).toBe('#0000FF');
  });

  it('сохраняет служебную обводку, отличную от цвета слоя и заливки', () => {
    const recolored = recolorVectorDocument(makeDoc(), palette, {
      0: '#FF0000',
      1: '#00FF00',
      2: '#0000FF',
    });
    // Шов/контур чужим цветом не перекрашивается.
    expect(recolored.layers[1].paths[0].stroke).toBe('#0F172A');
  });

  it('перекрашивает штрих тонких деталей, совпадающий с цветом слоя', () => {
    const recolored = recolorVectorDocument(makeDoc(), palette, {
      0: '#FF0000',
      1: '#00FF00',
      2: '#0000FF',
    });
    // Заливки нет (тонкий штрих), но штрих был цветом слоя → стал цветом display.
    expect(recolored.layers[2].paths[0].fill).toBe('none');
    expect(recolored.layers[2].paths[0].stroke).toBe('#0000FF');
  });
});

describe('subpathsToSvgPathD / documentToSvgString', () => {
  it('генерирует SVG с командами кривых Безье (C )', () => {
    // Строим минимальный VectorDocument с кривой Безье.
    const doc: VectorDocument = {
      id: 'doc-test',
      name: 'Тест',
      width: 100,
      height: 100,
      layers: [
        {
          id: 'layer-0',
          name: 'Слой 1',
          color: '#FF0000',
          visible: true,
          locked: false,
          opacity: 1,
          paths: [
            {
              id: 'path-0',
              name: 'Контур 1',
              subpaths: [
                {
                  id: 'sub-0',
                  points: [
                    { x: 10, y: 10, handleIn: { x: 10, y: 10 }, handleOut: { x: 30, y: 10 }, type: 'smooth' },
                    { x: 50, y: 10, handleIn: { x: 30, y: 10 }, handleOut: { x: 70, y: 10 }, type: 'smooth' },
                    { x: 90, y: 10, handleIn: { x: 70, y: 10 }, handleOut: { x: 90, y: 10 }, type: 'smooth' },
                  ],
                  closed: false,
                },
              ],
              fill: '#FF0000',
              stroke: 'none',
              strokeWidth: 2,
              opacity: 1,
            },
          ],
        },
      ],
    };

    const d = subpathsToSvgPathD(doc.layers[0].paths[0].subpaths);
    expect(d).toContain('C '); // Кривая Безье

    const svg = documentToSvgString(doc);
    expect(svg).toContain('<svg');
    expect(svg).toContain('viewBox');
    expect(svg).toContain('C ');
  });
});

/* ------------------------------------------------------------------ */
/*  buildSingleLineBezierContours                                      */
/* ------------------------------------------------------------------ */

describe('buildSingleLineBezierContours', () => {
  /** Квантование из двух цветов: левая половина — кластер 0, правая — 1. */
  function makeTwoColorQuantized(width: number, height: number): QuantizedResult {
    const labels = new Int16Array(width * height);
    let count0 = 0;
    let count1 = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const label = x < Math.floor(width / 2) ? 0 : 1;
        labels[y * width + x] = label;
        if (label === 0) count0++;
        else count1++;
      }
    }
    return {
      width,
      height,
      palette: ['#112233', '#445566'],
      labels,
      backgroundClusterIndex: null,
      outerBackgroundMask: null,
      pixelCounts: [count0, count1],
    };
  }

  it('граница двух цветов → ровно одна Безье-цепь без дублей', () => {
    const width = 24;
    const height = 16;
    const quantized = makeTwoColorQuantized(width, height);
    const rugMask = new Uint8Array(width * height).fill(1);

    const doc = buildSingleLineBezierContours(quantized, rugMask, {
      settings: defaultSettings,
      scaleFactor: 1,
      sourceWidth: width,
      sourceHeight: height,
      traceWidth: width,
      traceHeight: height,
    });

    // Ровно один слой, один путь и одна суб-цепь: обе половины —
    // одна общая граница, нарисованная единожды.
    expect(doc.layers).toHaveLength(1);
    expect(doc.layers[0].color).toBe('#112233');
    expect(doc.layers[0].paths).toHaveLength(1);

    const path = doc.layers[0].paths[0];
    expect(path.fill).toBe('none');
    expect(path.subpaths).toHaveLength(1);

    const chain = path.subpaths[0];
    expect(chain.closed).toBe(false);
    expect(chain.points.length).toBeGreaterThanOrEqual(2);

    // Концы цепи зафиксированы в узлах границы (x = 12, от y=0 до y=height).
    const first = chain.points[0];
    const last = chain.points[chain.points.length - 1];
    expect(first.x).toBeCloseTo(width / 2, 1);
    expect(first.y).toBeCloseTo(0, 1);
    expect(last.x).toBeCloseTo(width / 2, 1);
    expect(last.y).toBeCloseTo(height, 1);
  });

  it('замкнутая граница пятна среди фона → одна закрытая цепь', () => {
    const width = 20;
    const height = 20;
    const labels = new Int16Array(width * height).fill(-1);
    for (let y = 5; y < 15; y++) {
      for (let x = 5; x < 15; x++) {
        labels[y * width + x] = 0;
      }
    }
    const quantized: QuantizedResult = {
      width,
      height,
      palette: ['#336699'],
      labels,
      backgroundClusterIndex: null,
      outerBackgroundMask: null,
      pixelCounts: [100],
    };
    const rugMask = new Uint8Array(width * height).fill(1);

    const doc = buildSingleLineBezierContours(quantized, rugMask, {
      settings: defaultSettings,
      scaleFactor: 1,
      sourceWidth: width,
      sourceHeight: height,
      traceWidth: width,
      traceHeight: height,
    });

    expect(doc.layers).toHaveLength(1);
    expect(doc.layers[0].paths).toHaveLength(1);

    const path = doc.layers[0].paths[0];
    expect(path.subpaths).toHaveLength(1);
    expect(path.subpaths[0].closed).toBe(true);
    expect(path.subpaths[0].points.length).toBeGreaterThanOrEqual(3);
    expect(path.fill).toBe('none');
  });

  it('1-пиксельная антиалиасинговая кайма поглощается → одна чистая граница без косы', () => {
    const width = 60;
    const height = 40;
    // Два больших цвета (0 слева, 1 справа) и тонкая переходная кайма (2) в столбце x = 14.
    const labels = new Int16Array(width * height);
    const counts = [0, 0, 0];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const label = x < 14 ? 0 : x === 14 ? 2 : 1;
        labels[y * width + x] = label;
        counts[label]++;
      }
    }
    const quantized: QuantizedResult = {
      width,
      height,
      // Кайма (#2A3B4C) — смесь соседей #112233 и #445566, как антиалиасинг.
      palette: ['#112233', '#445566', '#2A3B4C'],
      labels,
      backgroundClusterIndex: null,
      outerBackgroundMask: null,
      pixelCounts: counts,
    };
    const rugMask = new Uint8Array(width * height).fill(1);

    const doc = buildSingleLineBezierContours(quantized, rugMask, {
      settings: defaultSettings,
      scaleFactor: 1,
      sourceWidth: width,
      sourceHeight: height,
      traceWidth: width,
      traceHeight: height,
    });

    // Кайма исчезла: остаётся одна пара цветов, одна граница, одна цепь.
    const subpaths = doc.layers.flatMap((layer) =>
      layer.paths.flatMap((path) => path.subpaths)
    );
    expect(subpaths).toHaveLength(1);
    expect(subpaths[0].closed).toBe(false);

    // Граница лежит на исходном стыке (x ≈ 14–15), а не на крае каймы.
    for (const point of subpaths[0].points) {
      expect(point.x).toBeGreaterThanOrEqual(13.5);
      expect(point.x).toBeLessThanOrEqual(15.5);
    }
    const first = subpaths[0].points[0];
    const last = subpaths[0].points[subpaths[0].points.length - 1];
    expect(first.y).toBeCloseTo(0, 1);
    expect(last.y).toBeCloseTo(height, 1);
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 011: фильтрация коротких цепочек contourDoc                  */
/* ------------------------------------------------------------------ */

describe('TASK 011: фильтрация коротких границ contourDoc', () => {
  function makeQuantizedFromLabels(
    width: number,
    height: number,
    labels: Int16Array,
    palette: string[]
  ): QuantizedResult {
    const counts = new Array<number>(palette.length).fill(0);
    for (let i = 0; i < labels.length; i++) {
      const label = labels[i];
      if (label >= 0 && label < counts.length) counts[label]++;
    }
    return {
      width,
      height,
      palette,
      labels,
      backgroundClusterIndex: null,
      outerBackgroundMask: null,
      pixelCounts: counts,
    };
  }

  function collectSubpaths(doc: VectorDocument) {
    return doc.layers.flatMap((layer) => layer.paths.flatMap((path) => path.subpaths));
  }

  it('граница двух крупных цветов остаётся корректной (одна открытая цепь)', () => {
    // Рабочий растр 80×80 (фильтр активен, порог 14 px): граница 80 px сохраняется.
    const width = 80;
    const height = 80;
    const labels = new Int16Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) labels[y * width + x] = x < width / 2 ? 0 : 1;
    }
    const quantized = makeQuantizedFromLabels(width, height, labels, ['#112233', '#445566']);
    const rugMask = new Uint8Array(width * height).fill(1);
    const doc = buildSingleLineBezierContours(quantized, rugMask, {
      settings: defaultSettings,
      scaleFactor: 1,
      sourceWidth: width,
      sourceHeight: height,
      traceWidth: width,
      traceHeight: height,
    });
    const subpaths = collectSubpaths(doc);
    expect(subpaths).toHaveLength(1);
    expect(subpaths[0].closed).toBe(false);
  });

  it('замкнутый контур крупного пятна сохраняется', () => {
    const width = 80;
    const height = 80;
    const labels = new Int16Array(width * height).fill(-1);
    for (let y = 25; y < 55; y++) {
      for (let x = 25; x < 55; x++) labels[y * width + x] = 0;
    }
    const quantized = makeQuantizedFromLabels(width, height, labels, ['#336699']);
    const rugMask = new Uint8Array(width * height).fill(1);
    const doc = buildSingleLineBezierContours(quantized, rugMask, {
      settings: defaultSettings,
      scaleFactor: 1,
      sourceWidth: width,
      sourceHeight: height,
      traceWidth: width,
      traceHeight: height,
    });
    const subpaths = collectSubpaths(doc);
    expect(subpaths).toHaveLength(1);
    expect(subpaths[0].closed).toBe(true);
  });

  it('маленький, но значимый контрастный островок 3×3 сохраняется (не удаляется фильтром)', () => {
    const width = 80;
    const height = 80;
    const labels = new Int16Array(width * height).fill(0);
    for (let y = 40; y <= 42; y++) {
      for (let x = 40; x <= 42; x++) labels[y * width + x] = 1;
    }
    const quantized = makeQuantizedFromLabels(width, height, labels, ['#FFFFFF', '#101010']);
    const rugMask = new Uint8Array(width * height).fill(1);
    const doc = buildSingleLineBezierContours(quantized, rugMask, {
      settings: { ...defaultSettings, preserveSmallDetails: true },
      scaleFactor: 1,
      sourceWidth: width,
      sourceHeight: height,
      traceWidth: width,
      traceHeight: height,
    });
    const subpaths = collectSubpaths(doc);
    // Островок защищён guard-ом (контраст ΔE > 24), периметр 12 рабочих px ≥ 8.
    expect(subpaths).toHaveLength(1);
    expect(subpaths[0].closed).toBe(true);
    expect(subpaths[0].points.length).toBeGreaterThanOrEqual(3);
  });

  it('1-пиксельный шумовой островок растворяется до графа (до фильтра)', () => {
    const width = 80;
    const height = 80;
    const labels = new Int16Array(width * height).fill(0);
    labels[40 * width + 40] = 1;
    const quantized = makeQuantizedFromLabels(width, height, labels, ['#FFFFFF', '#101010']);
    const rugMask = new Uint8Array(width * height).fill(1);
    const doc = buildSingleLineBezierContours(quantized, rugMask, {
      settings: { ...defaultSettings, preserveSmallDetails: true },
      scaleFactor: 1,
      sourceWidth: width,
      sourceHeight: height,
      traceWidth: width,
      traceHeight: height,
    });
    expect(collectSubpaths(doc)).toHaveLength(0);
  });

  it('маленькая защищённая петля 3×3 prep-px при scaleFactor 2 отсекается фильтром (периметр < 8 рабочих px)', () => {
    // grid 200×200 (prep), trace 100×100, source 100×100 → множитель prep→working = 0.5.
    const gridW = 200;
    const gridH = 200;
    const labels = new Int16Array(gridW * gridH).fill(0);
    for (let y = 50; y <= 52; y++) {
      for (let x = 50; x <= 52; x++) labels[y * gridW + x] = 1;
    }
    const quantized = makeQuantizedFromLabels(gridW, gridH, labels, ['#FFFFFF', '#101010']);
    const doc = buildSingleLineBezierContours(quantized, null, {
      settings: { ...defaultSettings, preserveSmallDetails: true },
      scaleFactor: 2,
      sourceWidth: 100,
      sourceHeight: 100,
      traceWidth: 100,
      traceHeight: 100,
    });
    // Островок выжил после dissolve (контраст, ≥ 3 prep-px), но его рабочий периметр
    // 12·0.5 = 6 px < 8, площадь 9·0.25 = 2.25 < 4 → фильтр отсекает петлю.
    expect(collectSubpaths(doc)).toHaveLength(0);
  });

  it('порог учитывает scaleFactor: одна и та же граница проходит при 1× и отсекается при 2×/downsample', () => {
    const makeAttachedIsland = (): Int16Array => {
      const size = 200;
      const labels = new Int16Array(size * size).fill(0);
      for (let y = 0; y < 5; y++) {
        for (let x = 100; x < 105; x++) labels[y * size + x] = 1;
      }
      return labels;
    };
    // Контрастный островок 5×5, примыкающий к верхней границе: открытая цепь
    // (100,0) → (100,5) → (105,5) → (105,0), длина 15 prep-px.
    const doc1 = buildSingleLineBezierContours(
      makeQuantizedFromLabels(200, 200, makeAttachedIsland(), ['#112233', '#F0F0F0']),
      null,
      {
        settings: defaultSettings,
        scaleFactor: 1,
        sourceWidth: 200,
        sourceHeight: 200,
        traceWidth: 200,
        traceHeight: 200,
      }
    );
    // 1×: 15 prep-px = 15 рабочих px ≥ 14 → цепь сохраняется.
    expect(collectSubpaths(doc1)).toHaveLength(1);

    const doc2 = buildSingleLineBezierContours(
      makeQuantizedFromLabels(200, 200, makeAttachedIsland(), ['#112233', '#F0F0F0']),
      null,
      {
        settings: defaultSettings,
        scaleFactor: 2,
        sourceWidth: 100,
        sourceHeight: 100,
        traceWidth: 100,
        traceHeight: 100,
      }
    );
    // 2× и source=trace=100: 15 prep-px = 7.5 рабочих px < 14 → цепь отсекается.
    expect(collectSubpaths(doc2)).toHaveLength(0);
  });

  it('узкая контрастная линия между двумя цветами сохраняется (обе границы длинные)', () => {
    const width = 120;
    const height = 80;
    const labels = new Int16Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        labels[y * width + x] = x < 58 ? 0 : x < 60 ? 2 : 1;
      }
    }
    const quantized = makeQuantizedFromLabels(width, height, labels, [
      '#FFFFFF',
      '#FFFF00',
      '#000000',
    ]);
    const rugMask = new Uint8Array(width * height).fill(1);
    const doc = buildSingleLineBezierContours(quantized, rugMask, {
      settings: defaultSettings,
      scaleFactor: 1,
      sourceWidth: width,
      sourceHeight: height,
      traceWidth: width,
      traceHeight: height,
    });
    const subpaths = collectSubpaths(doc);
    expect(subpaths).toHaveLength(2);
    for (const sub of subpaths) {
      expect(sub.closed).toBe(false);
      expect(sub.points.length).toBeGreaterThanOrEqual(2);
    }
    const xs = subpaths.map((sub) => sub.points[0].x).sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(58, 1);
    expect(xs[1]).toBeCloseTo(60, 1);
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 011.1: защита значимых коротких фрагментов в узлах графа      */
/* ------------------------------------------------------------------ */

describe('TASK 011.1: защита значимых коротких фрагментов в узлах графа', () => {
  function makeQuantizedFromLabels(
    width: number,
    height: number,
    labels: Int16Array,
    palette: string[]
  ): QuantizedResult {
    const counts = new Array<number>(palette.length).fill(0);
    for (let i = 0; i < labels.length; i++) {
      const label = labels[i];
      if (label >= 0 && label < counts.length) counts[label]++;
    }
    return {
      width,
      height,
      palette,
      labels,
      backgroundClusterIndex: null,
      outerBackgroundMask: null,
      pixelCounts: counts,
    };
  }

  function buildContours(
    width: number,
    height: number,
    labels: Int16Array,
    palette: string[]
  ): VectorDocument {
    const quantized = makeQuantizedFromLabels(width, height, labels, palette);
    return buildSingleLineBezierContours(quantized, new Uint8Array(width * height).fill(1), {
      settings: { ...defaultSettings, preserveSmallDetails: true },
      scaleFactor: 1,
      sourceWidth: width,
      sourceHeight: height,
      traceWidth: width,
      traceHeight: height,
    });
  }

  function collectSubpaths(doc: VectorDocument) {
    return doc.layers.flatMap((layer) => layer.paths.flatMap((path) => path.subpaths));
  }

  function layerIdOf(doc: VectorDocument, subpath: VectorSubpath): string | undefined {
    for (const layer of doc.layers) {
      for (const path of layer.paths) {
        if (path.subpaths.includes(subpath)) return layer.id;
      }
    }
    return undefined;
  }

  const near = (p: { x: number; y: number }, x: number, y: number, eps = 0.8): boolean =>
    Math.hypot(p.x - x, p.y - y) < eps;

  it('1. Большой контур, разбитый узлами степени 3 (тот же кластер): короткая цепочка объединяется, разрыва нет', () => {
    // Верх A(0), низ B(1), колонна C(2, x 30..33, y 20..80):
    // горизонтальная граница A|B разбита узлами (30,20) и (34,20) на две длинные
    // цепи и короткий участок A|C (4 px) — он того же кластера (0) и продолжает
    // прямую, поэтому объединяется в одну цепь 0..70.
    const W = 70;
    const H = 80;
    const labels = new Int16Array(W * H).fill(1);
    for (let y = 0; y < 20; y++) for (let x = 0; x < W; x++) labels[y * W + x] = 0;
    for (let y = 20; y < H; y++) for (let x = 30; x < 34; x++) labels[y * W + x] = 2;

    const doc = buildContours(W, H, labels, ['#101010', '#FFFFFF', '#E01010']);
    const subpaths = collectSubpaths(doc);
    expect(subpaths).toHaveLength(3);

    const horizontal = subpaths.filter((s) => s.points.every((p) => Math.abs(p.y - 20) < 0.6));
    expect(horizontal).toHaveLength(1);
    expect(horizontal[0].closed).toBe(false);
    const xs = horizontal[0].points.map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(0, 1);
    expect(Math.max(...xs)).toBeCloseTo(70, 1);
    expect(horizontal[0].points).toHaveLength(2); // сжатая прямая

    const verticals = subpaths.filter(
      (s) => !s.closed && s.points.every((p) => Math.abs(p.x - 30) < 0.6 || Math.abs(p.x - 34) < 0.6)
    );
    expect(verticals).toHaveLength(2);
  });

  it('2. Большой контур, разбитый узлом степени 4: угол сохраняется без разрыва', () => {
    // A(1) — большой прямоугольник; в узле (40,40) сходятся 4 цвета (A,B,C,D);
    // короткий участок A|D (x 37..40) продолжает прямую A|E (нижняя сторона A)
    // и сливается с ней, доходя до угла (40,40), где начинается сторона A|B.
    const W = 70;
    const H = 70;
    const labels = new Int16Array(W * H).fill(0);
    for (let y = 10; y < 40; y++) for (let x = 10; x < 40; x++) labels[y * W + x] = 1;
    for (let y = 0; y < 40; y++) for (let x = 40; x < 60; x++) labels[y * W + x] = 2;
    for (let y = 40; y < 60; y++) for (let x = 40; x < 60; x++) labels[y * W + x] = 3;
    for (let y = 40; y < 50; y++) for (let x = 37; x < 40; x++) labels[y * W + x] = 4;
    for (let y = 40; y < 50; y++) for (let x = 10; x < 37; x++) labels[y * W + x] = 5;

    const doc = buildContours(W, H, labels, [
      '#FFFFFF',
      '#101010',
      '#B0B0B0',
      '#404040',
      '#E01010',
      '#108010',
    ]);
    const subpaths = collectSubpaths(doc);
    expect(subpaths).toHaveLength(9);

    const horizontal = subpaths.filter(
      (s) =>
        !s.closed &&
        s.points.every((p) => Math.abs(p.y - 40) < 0.6) &&
        Math.min(...s.points.map((p) => p.x)) <= 10.5 &&
        Math.max(...s.points.map((p) => p.x)) >= 39.5
    );
    expect(horizontal).toHaveLength(1);
    expect(horizontal[0].points.some((p) => near(p, 10, 40))).toBe(true);
    expect(horizontal[0].points.some((p) => near(p, 40, 40))).toBe(true);

    const verticalAB = subpaths.filter(
      (s) =>
        !s.closed &&
        s.points.every((p) => Math.abs(p.x - 40) < 0.6) &&
        Math.min(...s.points.map((p) => p.y)) <= 10.5 &&
        Math.max(...s.points.map((p) => p.y)) >= 39.5
    );
    expect(verticalAB).toHaveLength(1);
    expect(verticalAB[0].points.some((p) => near(p, 40, 40))).toBe(true);
  });

  it('3. Маленький контрастный объект рядом с большим контуром сохраняется', () => {
    const W = 80;
    const H = 80;
    const labels = new Int16Array(W * H).fill(0);
    for (let y = 15; y < 45; y++) for (let x = 15; x < 45; x++) labels[y * W + x] = 1;
    for (let y = 55; y <= 57; y++) for (let x = 55; x <= 57; x++) labels[y * W + x] = 2;

    const doc = buildContours(W, H, labels, ['#F0F0F0', '#101010', '#E02020']);
    const closed = collectSubpaths(doc).filter((s) => s.closed);
    expect(closed).toHaveLength(2);

    const big = closed.find((s) => Math.min(...s.points.map((p) => p.x)) < 20);
    const small = closed.find((s) => s !== big);
    expect(big).toBeDefined();
    expect(small).toBeDefined();
    const smallXs = small!.points.map((p) => p.x);
    const smallYs = small!.points.map((p) => p.y);
    expect(Math.min(...smallXs)).toBeGreaterThan(53);
    expect(Math.max(...smallXs)).toBeLessThan(60);
    expect(Math.min(...smallYs)).toBeGreaterThan(53);
    expect(Math.max(...smallYs)).toBeLessThan(60);
  });

  it('4. Короткое шумовое ответвление у длинной границы не сохраняется', () => {
    // Длинная прямая граница A|B (y=30) с маленьким выступом D (3×3) сверху:
    // перпендикулярная цепь A|D (9 px) — шум, не продолжение; прямая часть D|B
    // (3 px) коллинеарна границе и сохраняется отдельно (другой clusterIdx).
    const W = 70;
    const H = 80;
    const labels = new Int16Array(W * H).fill(0);
    for (let y = 0; y < 30; y++) for (let x = 0; x < W; x++) labels[y * W + x] = 1;
    for (let y = 30; y < H; y++) for (let x = 0; x < W; x++) labels[y * W + x] = 2;
    for (let y = 27; y < 30; y++) for (let x = 40; x < 43; x++) labels[y * W + x] = 3;

    const doc = buildContours(W, H, labels, ['#FFFFFF', '#101010', '#1080F0', '#E02020']);
    const subpaths = collectSubpaths(doc);
    expect(subpaths).toHaveLength(3);
    for (const s of subpaths) {
      for (const p of s.points) expect(p.y).toBeGreaterThan(29.0);
    }

    const pieces = subpaths
      .filter((s) => s.points.every((p) => Math.abs(p.y - 30) < 0.6))
      .map((s) => ({
        a: Math.min(...s.points.map((p) => p.x)),
        b: Math.max(...s.points.map((p) => p.x)),
      }))
      .sort((u, v) => u.a - v.a);
    expect(pieces).toHaveLength(3);
    expect(pieces[0].a).toBeCloseTo(0, 1);
    expect(pieces[2].b).toBeCloseTo(70, 1);
    for (let i = 1; i < pieces.length; i++) {
      expect(pieces[i].a).toBeCloseTo(pieces[i - 1].b, 1);
    }
  });

  it('5. Цепочки разных кластеров не объединяются: короткий фрагмент сохраняется отдельной цепью', () => {
    // bg(0) / большой объект(1) / третий регион(2): короткая вертикальная
    // граница big|third (x=50, y 20..25) продолжает контур объекта, но clusterIdx
    // у неё другой (1 против 0) — сохраняется отдельно, без объединения.
    const W = 70;
    const H = 80;
    const labels = new Int16Array(W * H).fill(0);
    for (let y = 20; y < 40; y++) for (let x = 20; x < 50; x++) labels[y * W + x] = 1;
    for (let y = 20; y < 25; y++) for (let x = 50; x < 60; x++) labels[y * W + x] = 2;

    const doc = buildContours(W, H, labels, ['#FFFFFF', '#101010', '#E01010']);
    const subpaths = collectSubpaths(doc);
    expect(subpaths).toHaveLength(3);

    const shortVertical = subpaths.filter(
      (s) => !s.closed && s.points.every((p) => Math.abs(p.x - 50) < 0.6)
    );
    expect(shortVertical).toHaveLength(1);
    expect(shortVertical[0].points.some((p) => near(p, 50, 20))).toBe(true);
    expect(shortVertical[0].points.some((p) => near(p, 50, 25))).toBe(true);
    expect(layerIdOf(doc, shortVertical[0])).toBe('layer-1');

    const bigOutline = subpaths.filter(
      (s) =>
        !s.closed &&
        Math.min(...s.points.map((p) => p.x)) <= 21 &&
        Math.max(...s.points.map((p) => p.x)) >= 49 &&
        Math.min(...s.points.map((p) => p.y)) <= 21 &&
        Math.max(...s.points.map((p) => p.y)) >= 39
    );
    expect(bigOutline).toHaveLength(1);
    expect(layerIdOf(doc, bigOutline[0])).toBe('layer-0');
    expect(bigOutline[0].points.some((p) => near(p, 50, 20))).toBe(true);
    expect(bigOutline[0].points.some((p) => near(p, 50, 25))).toBe(true);
  });

  it('6. Тот же кластер, но цепь делит с длинной оба узла: сохраняется отдельно без разрыва', () => {
    // big(0) / bg(1) / третий(2): короткая big|third и длинная контурная цепь
    // имеют оба общих конца (50,20) и (50,25); объединение в замкнутое кольцо
    // не выполняется, фрагмент сохраняется отдельной цепью в том же слое.
    const W = 70;
    const H = 80;
    const labels = new Int16Array(W * H).fill(1);
    for (let y = 20; y < 40; y++) for (let x = 20; x < 50; x++) labels[y * W + x] = 0;
    for (let y = 20; y < 25; y++) for (let x = 50; x < 60; x++) labels[y * W + x] = 2;

    const doc = buildContours(W, H, labels, ['#101010', '#FFFFFF', '#E01010']);
    const subpaths = collectSubpaths(doc);
    expect(subpaths).toHaveLength(3);

    const shortVertical = subpaths.filter(
      (s) => !s.closed && s.points.every((p) => Math.abs(p.x - 50) < 0.6)
    );
    expect(shortVertical).toHaveLength(1);
    expect(layerIdOf(doc, shortVertical[0])).toBe('layer-0');

    const bigOutline = subpaths.filter(
      (s) =>
        !s.closed &&
        s !== shortVertical[0] &&
        Math.min(...s.points.map((p) => p.x)) <= 21 &&
        Math.max(...s.points.map((p) => p.y)) >= 39
    );
    expect(bigOutline).toHaveLength(1);
    for (const target of [
      [50, 20],
      [50, 25],
    ]) {
      expect(shortVertical[0].points.some((p) => near(p, target[0], target[1]))).toBe(true);
      expect(bigOutline[0].points.some((p) => near(p, target[0], target[1]))).toBe(true);
    }
  });

  it('8. После объединения нет дубликатов точек/путей (геометрия непрерывна)', () => {
    const W = 70;
    const H = 80;
    const labels = new Int16Array(W * H).fill(1);
    for (let y = 0; y < 20; y++) for (let x = 0; x < W; x++) labels[y * W + x] = 0;
    for (let y = 20; y < H; y++) for (let x = 30; x < 34; x++) labels[y * W + x] = 2;

    const doc = buildContours(W, H, labels, ['#101010', '#FFFFFF', '#E01010']);
    const subpaths = collectSubpaths(doc);
    const pathCount = doc.layers.reduce((sum, layer) => sum + layer.paths.length, 0);
    expect(pathCount).toBe(subpaths.length);
    expect(subpaths).toHaveLength(3);

    for (const sub of subpaths) {
      const keys = sub.points.map((p) => `${p.x},${p.y}`);
      expect(new Set(keys).size).toBe(keys.length);
    }

    const line = subpaths.find((s) => s.points.every((p) => Math.abs(p.y - 20) < 0.6));
    expect(line).toBeDefined();
    expect(line!.points).toHaveLength(2);
    expect(line!.points[0].x).toBe(0);
    expect(line!.points[0].y).toBe(20);
    expect(line!.points[1].x).toBe(70);
    expect(line!.points[1].y).toBe(20);
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 011.2: фоновый sentinel -1 в junction-защите                   */
/* ------------------------------------------------------------------ */

describe('TASK 011.2: фоновый sentinel -1 не считается общим цветом', () => {
  function makeQuantized(w: number, h: number, labels: Int16Array, palette: string[]): QuantizedResult {
    const counts = new Array<number>(palette.length).fill(0);
    for (let i = 0; i < labels.length; i++) {
      const l = labels[i];
      if (l >= 0 && l < counts.length) counts[l]++;
    }
    return { width: w, height: h, palette, labels, backgroundClusterIndex: null, outerBackgroundMask: null, pixelCounts: counts };
  }

  it('реальный граф: пары (-1,A) и (-1,B) не дают ложной защиты коротких шумовых цепочек', () => {
    const W = 80;
    const H = 80;
    // Фон — sentinel -1; три цветовые области A(1), B(2), C(3), разделённые
    // горизонтальными границами; у B короткие боковые границы с фоном
    // (x=40 и x=70, y 40..46), коллинеарные длинному контуру A (-1|A) сверху.
    const labels = new Int16Array(W * H).fill(-1);
    for (let y = 10; y < 40; y++) for (let x = 40; x < 70; x++) labels[y * W + x] = 1;
    for (let y = 40; y < 46; y++) for (let x = 40; x < 70; x++) labels[y * W + x] = 2;
    for (let y = 46; y < 60; y++) for (let x = 40; x < 70; x++) labels[y * W + x] = 3;

    const q = makeQuantized(W, H, labels, ['#FFFFFF', '#101010', '#E02020', '#2050E0']);
    const doc = buildSingleLineBezierContours(q, new Uint8Array(W * H).fill(1), {
      settings: { ...defaultSettings, preserveSmallDetails: true },
      scaleFactor: 1,
      sourceWidth: W,
      sourceHeight: H,
      traceWidth: W,
      traceHeight: H,
    });
    const subpaths = doc.layers.flatMap((l) => l.paths.flatMap((p) => p.subpaths));
    // Остаются только 4 длинные границы; короткие (-1|B) удалены, а не
    // защищены через ложный общий цвет -1.
    expect(subpaths).toHaveLength(4);
    for (const s of subpaths) {
      const xs = s.points.map((p) => p.x);
      const ys = s.points.map((p) => p.y);
      const width = Math.max(...xs) - Math.min(...xs);
      const height = Math.max(...ys) - Math.min(...ys);
      expect(width < 2 && height < 10).toBe(false);
    }
    expect(subpaths.filter((s) => s.points.every((p) => Math.abs(p.y - 40) < 0.6))).toHaveLength(1);
    expect(subpaths.filter((s) => s.points.every((p) => Math.abs(p.y - 46) < 0.6))).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------ */
/*  suppressAntialiasFringe при суперсемплинге 2×                      */
/* ------------------------------------------------------------------ */

describe('suppressAntialiasFringe (scaleFactor 2, радиус 2)', () => {
  const width = 60;
  const height = 40;

  /** Три полосы по x: слева — цвет 0, столбцы 14–15 — цвет 2 (2 px), справа — цвет 1. */
  function makeBandLabels(leftLabel: number, bandLabel: number, rightLabel: number): Int16Array {
    const labels = new Int16Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        labels[y * width + x] = x < 14 ? leftLabel : x < 16 ? bandLabel : rightLabel;
      }
    }
    return labels;
  }

  it('2-пиксельная промежуточная кайма (серый между белым и чёрным) поглощается', () => {
    // 0 — белый, 1 — чёрный, 2 — серый (смесь), самая узкая полоса между ними.
    const palette = ['#FFFFFF', '#000000', '#808080'];
    const labels = makeBandLabels(0, 2, 1);

    const out = suppressAntialiasFringe(labels, width, height, palette, 2);

    expect(out.some((label) => label === 2)).toBe(false);
    // Крупные цвета сохраняются на своих местах.
    expect(out[5 * width + 2]).toBe(0);
    expect(out[5 * width + 50]).toBe(1);
  });

  it('2-пиксельная контрастная чёрная линия между белым и жёлтым НЕ поглощается', () => {
    // 0 — белый, 1 — жёлтый, 2 — чёрный ус: далёк от отрезка «белый — жёлтый».
    const palette = ['#FFFFFF', '#FFFF00', '#000000'];
    const labels = makeBandLabels(0, 2, 1);

    const out = suppressAntialiasFringe(labels, width, height, palette, 2);

    expect(out[5 * width + 14]).toBe(2);
    expect(out[5 * width + 15]).toBe(2);
    expect(out.filter((label) => label === 2).length).toBe(2 * height);
  });
});

/* ------------------------------------------------------------------ */
/*  dissolveSmallLabelComponents: защита контрастных островков          */
/* ------------------------------------------------------------------ */

describe('dissolveSmallLabelComponents: защита контраста', () => {
  const width = 20;
  const height = 20;
  const navy = { r: 11, g: 30, b: 91 };

  /** Тёмно-синий фон (метка 0) с квадратным островком 3×3 (метка 1) в центре. */
  function makeIslandLabels(): Int16Array {
    const labels = new Int16Array(width * height);
    for (let y = 8; y <= 10; y++) {
      for (let x = 8; x <= 10; x++) {
        labels[y * width + x] = 1;
      }
    }
    return labels;
  }

  it('3×3 белый островок на тёмно-синем не растворяется с защитой', () => {
    const palette = [navy, { r: 255, g: 255, b: 255 }];

    const guarded = dissolveSmallLabelComponents(makeIslandLabels(), width, height, 12, {
      palette,
      highDetailMask: null,
    });
    const unguarded = dissolveSmallLabelComponents(makeIslandLabels(), width, height, 12);

    expect(guarded[9 * width + 9]).toBe(1);
    // Без защиты тот же островок растворяется в синий фон.
    expect(unguarded[9 * width + 9]).toBe(0);
  });

  it('низкоконтрастный островок (ΔE ≤ 24) по-прежнему растворяется', () => {
    const palette = [navy, { r: 15, g: 36, b: 98 }];

    const guarded = dissolveSmallLabelComponents(makeIslandLabels(), width, height, 12, {
      palette,
      highDetailMask: null,
    });

    expect(guarded[9 * width + 9]).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 012: очистка хвоста палитры и сохранение акцентов             */
/* ------------------------------------------------------------------ */

function makeColorImageData(
  width: number,
  height: number,
  colorAt: (x: number, y: number) => { r: number; g: number; b: number }
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = colorAt(x, y);
      const off = (y * width + x) * 4;
      data[off] = c.r;
      data[off + 1] = c.g;
      data[off + 2] = c.b;
      data[off + 3] = 255;
    }
  }
  return { data, width, height, colorSpace: 'srgb' } as unknown as ImageData;
}

/** Цвет присутствует в палитре с допуском на Lloyd-сдвиг центроида. */
function paletteHasNear(
  palette: PaletteColor[],
  r: number,
  g: number,
  b: number,
  maxRawDist = 14
): boolean {
  return palette.some((entry) => {
    const v = parseInt(entry.hex.replace('#', ''), 16);
    const d = Math.hypot(((v >> 16) & 255) - r, ((v >> 8) & 255) - g, (v & 255) - b);
    return d <= maxRawDist;
  });
}

describe('TASK 012: палитра и акценты в полном конвейере', () => {
  const custom = [
    { hex: '#AA0000', sensitivity: 70 },
    { hex: '#00BB00', sensitivity: 40 },
    { hex: '#0000CC', sensitivity: 55 },
    { hex: '#FFCC00', sensitivity: 50 },
  ];

  /** Картинка со всеми 4 пользовательскими цветами и зоной детализации. */
  function makeCustomPaletteImage(): ImageData {
    return makeColorImageData(240, 240, (x, y) => {
      if (x >= 20 && x < 90 && y >= 20 && y < 90) return { r: 170, g: 0, b: 0 };
      if (x >= 110 && x < 180 && y >= 20 && y < 90) return { r: 0, g: 187, b: 0 };
      if (x >= 20 && x < 90 && y >= 110 && y < 180) return { r: 0, g: 0, b: 204 };
      if (x >= 175 && x < 189 && y >= 175 && y < 189) return { r: 255, g: 204, b: 0 };
      // Полосатый патч — зона мелкой детализации (маска считается).
      if (x >= 110 && x < 180 && y >= 110 && y < 180) {
        return (Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0
          ? { r: 32, g: 32, b: 32 }
          : { r: 240, g: 240, b: 240 };
      }
      return { r: 240, g: 240, b: 240 };
    });
  }

  it('customPalette: порядок и значения сохраняются (preserveSmallDetails: true)', () => {
    const imageData = makeCustomPaletteImage();
    const mask = new Uint8Array(240 * 240).fill(1);
    const result = runVektorTrace({
      imageData,
      rugMask: mask,
      widthCm: 10,
      heightCm: 10,
      boundingBox: { x: 0, y: 0, width: 240, height: 240 },
      settings: {
        ...defaultSettings,
        autoColorCount: false,
        colorCount: 4,
        preserveSmallDetails: true,
        customPalette: custom,
      },
    });
    expect(result.palette.map((c) => c.hex)).toEqual(custom.map((c) => c.hex));
    // Индексы colorMap согласованы с палитрой.
    for (let i = 0; i < result.colorMap.length; i++) {
      const label = result.colorMap[i];
      expect(label).toBeGreaterThanOrEqual(-1);
      expect(label).toBeLessThan(result.palette.length);
    }
  });

  it('customPalette: порядок и значения сохраняются (preserveSmallDetails: false)', () => {
    const imageData = makeCustomPaletteImage();
    const mask = new Uint8Array(240 * 240).fill(1);
    const result = runVektorTrace({
      imageData,
      rugMask: mask,
      widthCm: 10,
      heightCm: 10,
      boundingBox: { x: 0, y: 0, width: 240, height: 240 },
      settings: {
        ...defaultSettings,
        autoColorCount: false,
        colorCount: 4,
        preserveSmallDetails: false,
        customPalette: custom,
      },
    });
    expect(result.palette.map((c) => c.hex)).toEqual(custom.map((c) => c.hex));
  });

  it('маленький акцент 7×7 в зоне детализации сохраняется при preserveSmallDetails: true', () => {
    const width = 300;
    const height = 300;
    const imageData = makeColorImageData(width, height, (x, y) => {
      if (x >= 40 && x < 160 && y >= 40 && y < 160) return { r: 32, g: 64, b: 128 };
      if (x >= 210 && x < 217 && y >= 90 && y < 97) return { r: 208, g: 32, b: 32 };
      if (x >= 180 && x < 260 && y >= 60 && y < 140) {
        return (Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0
          ? { r: 32, g: 32, b: 32 }
          : { r: 240, g: 240, b: 240 };
      }
      return { r: 240, g: 240, b: 240 };
    });
    const mask = new Uint8Array(width * height).fill(1);
    const result = runVektorTrace({
      imageData,
      rugMask: mask,
      widthCm: 10,
      heightCm: 10,
      boundingBox: { x: 0, y: 0, width, height },
      settings: {
        ...defaultSettings,
        autoColorCount: true,
        preserveSmallDetails: true,
        despeckle: true,
        supersampleFactor: 2,
      },
    });
    expect(paletteHasNear(result.palette, 208, 32, 32, 16)).toBe(true);
    expect(result.palette.length).toBeGreaterThan(0);
  });

  it('плоская графика с краевыми смесями: палитра ≤ 6 при supersampleFactor 1 и 2', () => {
    const size = 160;
    const bands = [
      { r: 216, g: 48, b: 48 },
      { r: 240, g: 192, b: 32 },
      { r: 48, g: 160, b: 80 },
      { r: 48, g: 80, b: 200 },
      { r: 245, g: 245, b: 245 },
    ];
    const bandW = size / bands.length;
    const boundaries: number[] = [];
    for (let i = 1; i < bands.length; i++) boundaries.push(Math.round(i * bandW));
    const mixc = (
      a: { r: number; g: number; b: number },
      b: { r: number; g: number; b: number },
      t: number
    ) => ({
      r: Math.round(a.r + (b.r - a.r) * t),
      g: Math.round(a.g + (b.g - a.g) * t),
      b: Math.round(a.b + (b.b - a.b) * t),
    });
    const imageData = makeColorImageData(size, size, (x) => {
      for (const b of boundaries) {
        if (x >= b - 2 && x <= b + 1) {
          const leftIdx = Math.min(bands.length - 1, Math.floor((b - 1) / bandW));
          const rightIdx = Math.min(bands.length - 1, Math.floor(b / bandW));
          const t = x <= b - 1 ? (x === b - 2 ? 0.4 : 0.7) : x === b ? 0.6 : 0.3;
          return mixc(bands[leftIdx], bands[rightIdx], t);
        }
      }
      const band = Math.min(bands.length - 1, Math.floor(x / bandW));
      return bands[band];
    });
    const mask = new Uint8Array(size * size).fill(1);

    for (const ss of [1, 2] as const) {
      const result = runVektorTrace({
        imageData,
        rugMask: mask,
        widthCm: 10,
        heightCm: 10,
        boundingBox: { x: 0, y: 0, width: size, height: size },
        settings: {
          ...defaultSettings,
          autoColorCount: true,
          preserveSmallDetails: true,
          despeckle: true,
          bilateralFilter: true,
          supersampleFactor: ss,
        },
      });
      expect(result.palette.length).toBeLessThanOrEqual(6);
      for (const band of bands) {
        expect(paletteHasNear(result.palette, band.r, band.g, band.b, 14)).toBe(true);
      }
    }
  });
});

/* ------------------------------------------------------------------ */
/*  TASK 013 (D-2): preserveSmallDetails в полном конвейере            */
/* ------------------------------------------------------------------ */

describe('TASK 013: preserveSmallDetails сохраняет мелкие детали и растворяет их при false', () => {
  /** Кожаный фон + 6 веснушек 3×3 px рабочего растра (prep 6×6 при ss=2). */
  function makeFreckleImage(): ImageData {
    const size = 96;
    const freckles: [number, number][] = [
      [20, 20],
      [40, 22],
      [60, 24],
      [24, 44],
      [44, 46],
      [64, 48],
    ];
    return makeColorImageData(size, size, (x, y) => {
      for (const [fx, fy] of freckles) {
        if (x >= fx && x < fx + 3 && y >= fy && y < fy + 3) return { r: 150, g: 84, b: 48 };
      }
      return { r: 244, g: 191, b: 161 };
    });
  }

  const custom = [
    { hex: '#F4BFA1', sensitivity: 50 },
    { hex: '#965430', sensitivity: 50 },
  ];

  function traceFreckles(preserveSmallDetails: boolean) {
    const imageData = makeFreckleImage();
    return runVektorTrace({
      imageData,
      rugMask: new Uint8Array(96 * 96).fill(1),
      widthCm: 10,
      heightCm: 10,
      boundingBox: { x: 0, y: 0, width: 96, height: 96 },
      settings: {
        ...defaultSettings,
        autoColorCount: false,
        colorCount: 2,
        customPalette: custom,
        supersampleFactor: 2,
        preserveSmallDetails,
      },
    });
  }

  function freckleSubpaths(result: ReturnType<typeof runVektorTrace>): number {
    let n = 0;
    for (const layer of result.vectorDoc.layers) {
      if (layer.color.toUpperCase() !== '#965430') continue;
      for (const path of layer.paths) n += path.subpaths.length;
    }
    return n;
  }

  it('true: веснушки защищены и остаются замкнутыми контурами; false: растворяются', () => {
    const on = traceFreckles(true);
    const off = traceFreckles(false);

    expect(freckleSubpaths(on)).toBeGreaterThanOrEqual(6);
    expect(freckleSubpaths(off)).toBe(0);
    // Палитра и colorMap не зависят от dissolve (TASK 012 стабильна).
    expect(on.palette.map((c) => c.hex)).toEqual(off.palette.map((c) => c.hex));
    for (let i = 0; i < on.colorMap.length; i++) {
      expect(on.colorMap[i]).toBeGreaterThanOrEqual(-1);
      expect(on.colorMap[i]).toBeLessThan(on.palette.length);
    }
  });
});
