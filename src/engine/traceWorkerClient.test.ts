/**
 * Тесты клиента воркера трассировки (src/engine/traceWorkerClient.ts).
 *
 * Проверяется главное: чередование `requestTrace` и `requestComplexity` в
 * одной очереди, отсутствие потерь и повторов `requestId` трассировки,
 * корректная отмена отложенного анализа и журнал задач с длительностями.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  TraceWorkerClient,
  type ComplexityJobInput,
  type TraceClientLogEntry,
  type TraceJobInput,
} from './traceWorkerClient';
import { DEFAULT_VEKTOR_TRACE_SETTINGS } from '../types';
import type { BoundingBox } from './imageMask';

const WIDTH = 24;
const HEIGHT = 20;

/** Эскиз из трёх вертикальных полос — кластеризация предсказуема. */
function makeStripedImage(): ImageData {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  const colors = [
    { r: 220, g: 40, b: 40 },
    { r: 40, g: 200, b: 60 },
    { r: 40, g: 60, b: 220 },
  ];
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const i = (y * WIDTH + x) * 4;
      const color = colors[Math.min(colors.length - 1, Math.floor((x / WIDTH) * colors.length))];
      data[i] = color.r;
      data[i + 1] = color.g;
      data[i + 2] = color.b;
      data[i + 3] = 255;
    }
  }
  return { data, width: WIDTH, height: HEIGHT, colorSpace: 'srgb' } as unknown as ImageData;
}

function makeMask(): Uint8Array {
  return new Uint8Array(WIDTH * HEIGHT).fill(1);
}

const BBOX: BoundingBox = { x: 0, y: 0, width: WIDTH, height: HEIGHT };

function makeTraceInput(): TraceJobInput {
  return {
    imageData: makeStripedImage(),
    rugMask: makeMask(),
    widthCm: 30,
    heightCm: 25,
    boundingBox: BBOX,
    settings: DEFAULT_VEKTOR_TRACE_SETTINGS,
    colorCount: 3,
    mergeThreshold: 0,
    baseMetrics: { totalMaskPixels: WIDTH * HEIGHT, cmPerPxX: 1, cmPerPxY: 1 },
  };
}

function makeComplexityInput(): ComplexityJobInput {
  const colorMap = new Int16Array(WIDTH * HEIGHT);
  for (let i = 0; i < colorMap.length; i++) colorMap[i] = i % 3;
  return {
    colorMap,
    rugMask: makeMask(),
    width: WIDTH,
    height: HEIGHT,
    widthCm: 30,
    heightCm: 25,
    boundingBox: BBOX,
    paletteColorCount: 3,
    totalContourMeters: 4.5,
    gunWidthMm: 5,
    minIslandAreaMm2: 120,
  };
}

const clients: TraceWorkerClient[] = [];

function createClient(log: (entry: TraceClientLogEntry) => void): TraceWorkerClient {
  const client = new TraceWorkerClient({ onLog: log });
  clients.push(client);
  return client;
}

afterEach(() => {
  while (clients.length > 0) clients.pop()?.dispose();
});

describe('TraceWorkerClient: очередь и счётчик requestId', () => {
  it('чередует requestTrace и requestComplexity без потери id трассировки', async () => {
    const client = createClient(() => undefined);

    const first = client.requestTrace(makeTraceInput());
    const analysis = client.requestComplexity(makeComplexityInput());
    const second = client.requestTrace(makeTraceInput());

    const [firstResult, analysisResult, secondResult] = await Promise.all([
      first,
      analysis,
      second,
    ]);

    // Свежая трассировка снимает отложенную сложность — она не выполняется.
    expect(firstResult.status).toBe('ok');
    expect(analysisResult.status).toBe('stale');
    expect(secondResult.status).toBe('ok');

    // id строго растут и никогда не переиспользуются: трассировки получают
    // 1 и 3, анализ сложности — 2 (один общий счётчик в клиенте).
    expect(firstResult.requestId).toBe(1);
    expect(analysisResult.requestId).toBe(2);
    expect(secondResult.requestId).toBe(3);
  });

  it('выполняет анализ сложности отдельно и отдаёт маски полного размера', async () => {
    const client = createClient(() => undefined);

    await client.requestTrace(makeTraceInput());
    const outcome = await client.requestComplexity(makeComplexityInput());

    expect(outcome.status).toBe('ok');
    if (outcome.status !== 'ok') return;
    expect(outcome.value.smallIslandMask.length).toBe(WIDTH * HEIGHT);
    expect(outcome.value.thinLineMask.length).toBe(WIDTH * HEIGHT);
    expect(outcome.value.complexityIndex).toBeGreaterThanOrEqual(1);
    expect(outcome.value.complexityIndex).toBeLessThanOrEqual(10);
  });

  it('пишет старт, финиш и длительность каждой задачи в журнал', async () => {
    const log: TraceClientLogEntry[] = [];
    const client = createClient((entry) => log.push(entry));

    await client.requestTrace(makeTraceInput());
    await client.requestComplexity(makeComplexityInput());

    const finished = log.filter((entry) => entry.message.includes('готово'));
    expect(finished).toHaveLength(2);
    expect(finished.every((entry) => typeof entry.durationMs === 'number')).toBe(true);
    expect(finished.every((entry) => entry.source === 'worker')).toBe(true);

    const started = log.filter((entry) => entry.message.includes('старт'));
    expect(started).toHaveLength(2);

    const queued = log.filter((entry) => entry.message.includes('поставлена в очередь'));
    expect(queued).toHaveLength(2);
  });

  it('замещает отложенный анализ сложности новым, а не теряет его', async () => {
    const log: TraceClientLogEntry[] = [];
    const client = createClient((entry) => log.push(entry));

    // Первая трассировка уже выполняется, поэтому оба анализа попадают в очередь.
    const trace = client.requestTrace(makeTraceInput());
    const first = client.requestComplexity(makeComplexityInput());
    const second = client.requestComplexity(makeComplexityInput());

    const [traceResult, firstResult, secondResult] = await Promise.all([trace, first, second]);
    expect(traceResult.status).toBe('ok');
    expect(firstResult.status).toBe('stale');
    expect(secondResult.status).toBe('ok');
    expect(
      log.some((entry) => entry.message.includes('анализ сложности') && entry.message.includes('отменена')),
    ).toBe(true);
  });
});
