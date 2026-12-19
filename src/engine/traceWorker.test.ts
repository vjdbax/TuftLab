/**
 * Тесты воркера трассировки (src/engine/traceWorker.ts): уменьшение растра
 * для анализа сложности, возвращение масок в полный размер и сам разбор
 * заданий `executeTraceWorkerRequest`.
 */
import { describe, expect, it } from 'vitest';
import {
  COMPLEXITY_MAX_DIM,
  downscaleForComplexity,
  executeTraceWorkerRequest,
  upscaleMask,
  type ComplexityJobRequest,
} from './traceWorker';

/** Задание анализа сложности на растр заданного размера. */
function makeComplexityRequest(width: number, height: number): ComplexityJobRequest {
  const colorMap = new Int16Array(width * height);
  const rugMask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      const inside = x > 2 && y > 2 && x < width - 3 && y < height - 3;
      rugMask[index] = inside ? 1 : 0;
      colorMap[index] = inside ? (x + y) % 4 : -1;
    }
  }
  return {
    type: 'complexity',
    requestId: 7,
    colorMap,
    rugMask,
    width,
    height,
    widthCm: 200,
    heightCm: 150,
    boundingBox: { x: 10, y: 20, width: width - 20, height: height - 40 },
    paletteColorCount: 4,
    totalContourMeters: 12,
    gunWidthMm: 5,
    minIslandAreaMm2: 120,
  };
}

describe('downscaleForComplexity: уменьшение до 480 px', () => {
  it('не трогает растр, который и так укладывается в лимит', () => {
    const request = makeComplexityRequest(300, 200);
    expect(downscaleForComplexity(request)).toBeNull();
    expect(480 * 480).toBeGreaterThan(300 * 200);
  });

  it('уменьшает большой растр по длинной стороне и масштабирует габариты', () => {
    const request = makeComplexityRequest(600, 400);
    const scaled = downscaleForComplexity(request);
    expect(scaled).not.toBeNull();
    if (!scaled) return;

    expect(scaled.width).toBeLessThanOrEqual(COMPLEXITY_MAX_DIM);
    expect(scaled.height).toBeLessThanOrEqual(COMPLEXITY_MAX_DIM);
    expect(scaled.colorMap.length).toBe(scaled.width * scaled.height);
    expect(scaled.rugMask.length).toBe(scaled.width * scaled.height);

    // Габариты пропорциональны растр 1000×1000 — физический масштаб (мм/px) сохраняется.
    const ratioX = scaled.width / request.width;
    const ratioY = scaled.height / request.height;
    expect(scaled.boundingBox).not.toBeNull();
    if (!scaled.boundingBox) return;
    expect(scaled.boundingBox.x).toBeCloseTo(10 * ratioX, 5);
    expect(scaled.boundingBox.y).toBeCloseTo(20 * ratioY, 5);
    expect(scaled.boundingBox.width).toBeCloseTo((request.width - 20) * ratioX, 5);
    expect(scaled.boundingBox.height).toBeCloseTo((request.height - 40) * ratioY, 5);

    // Фон и цвета не потеряны: фоновые пиксели остались фоном.
    expect(scaled.rugMask[0]).toBe(0);
    expect(scaled.colorMap[0]).toBe(-1);
    expect(Array.from(scaled.rugMask).some((value) => value === 1)).toBe(true);
  });

  it('уменьшает квадрат 1000×1000 ровно до лимита', () => {
    const scaled = downscaleForComplexity(makeComplexityRequest(1000, 1000));
    expect(scaled).not.toBeNull();
    if (!scaled) return;
    expect(scaled.width).toBe(COMPLEXITY_MAX_DIM);
    expect(scaled.height).toBe(COMPLEXITY_MAX_DIM);
  });
});

describe('upscaleMask: возврат масок в полный размер', () => {
  it('возвращает исходную маску, если размеры совпадают', () => {
    const mask = new Uint8Array([0, 1, 1, 0]);
    expect(upscaleMask(mask, 2, 2, 2, 2)).toBe(mask);
  });

  it('растягивает маску ближайшим соседом до width × height', () => {
    const small = new Uint8Array([1, 0, 0, 1]);
    const full = upscaleMask(small, 2, 2, 4, 4);
    expect(full.length).toBe(16);
    // Каждый пиксель малого растра покрывает блок 2×2 (сэмплинг по центру).
    expect(Array.from(full.slice(0, 8))).toEqual([1, 1, 0, 0, 1, 1, 0, 0]);
    expect(Array.from(full.slice(8))).toEqual([0, 0, 1, 1, 0, 0, 1, 1]);
    expect(Array.from(full).every((value) => value === 0 || value === 1)).toBe(true);
  });
});

describe('executeTraceWorkerRequest: задание complexity', () => {
  it('выполняет анализ на уменьшенном растре и отдаёт маски полного размера', () => {
    const request = makeComplexityRequest(600, 400);
    const started = Date.now();
    const response = executeTraceWorkerRequest(request);
    const elapsed = Date.now() - started;

    expect(response.type).toBe('complexity');
    expect(response.ok).toBe(true);
    if (!response.ok || response.type !== 'complexity') return;

    // Маски обязаны совпасть с пикселями холста — иначе оверлей не рисуется.
    expect(response.report.smallIslandMask.length).toBe(600 * 400);
    expect(response.report.thinLineMask.length).toBe(600 * 400);
    expect(response.report.complexityIndex).toBeGreaterThanOrEqual(1);
    expect(response.report.complexityIndex).toBeLessThanOrEqual(10);
    // Ловим грубые регрессии («секунды»), не упираясь в шум таймера.
    expect(elapsed).toBeLessThan(1000);
  });

  it('возвращает ошибку текстом, а не исключением', () => {
    const broken = makeComplexityRequest(60, 40);
    // Сломанные данные должны уйти в catch воркера, а не ронять приложение.
    broken.rugMask = null as unknown as Uint8Array;
    const response = executeTraceWorkerRequest(broken);
    expect(response.ok).toBe(false);
    if (response.ok || response.type !== 'complexity') return;
    expect(response.error.length).toBeGreaterThan(0);
  });
});
