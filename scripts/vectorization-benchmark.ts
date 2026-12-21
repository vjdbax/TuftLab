/**
 * Раннер воспроизводимого benchmark векторизации (TASK 008).
 *
 * Запуск:  npm run benchmark -- [опции]
 *   --out <dir>      каталог результатов (по умолчанию benchmark-results)
 *   --images <dir>   локальная папка своих PNG (дополнение к синтетическим)
 *   --capture        сохранить промежуточные диагностические изображения (PNG)
 *   --help           справка
 *
 * Настройки трассировки фиксированы (DEFAULT_TRACE_SETTINGS, записываются
 * в отчёт). Изображения в Git не коммитятся: и синтетические создаются
 * на лету, и результаты пишутся в игнорируемый каталог.
 *
 * Ограничение: декодируются только 8-битные non-interlaced PNG;
 * JPEG и прочие форматы не поддерживаются (см. docs/vectorization-diagnostics.md).
 */
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { decodePng, encodePng } from './lib/png';
import {
  runBenchmarkSuite,
  type BenchmarkCaseInput,
  type BenchmarkReport,
} from '../src/engine/vektor/diagnostics/benchmarkCore';
import { BENCHMARK_SYNTHETIC_IMAGES } from '../src/engine/vektor/diagnostics/syntheticImages';
import type { DiagnosticImage } from '../src/engine/vektor/diagnostics/types';

interface CliOptions {
  outDir: string;
  imagesDir: string | null;
  capture: boolean;
  help: boolean;
}

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    outDir: 'benchmark-results',
    imagesDir: null,
    capture: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--capture') {
      options.capture = true;
    } else if (arg === '--out') {
      const value = argv[++i];
      if (!value) throw new Error('--out требует значение');
      options.outDir = value;
    } else if (arg === '--images') {
      const value = argv[++i];
      if (!value) throw new Error('--images требует значение');
      options.imagesDir = value;
    } else {
      throw new Error(`неизвестная опция: ${arg}`);
    }
  }
  return options;
}

const HELP = `TuftLab — benchmark векторизации (TASK 008)

Использование:
  npm run benchmark -- [опции]

Опции:
  --out <dir>      каталог результатов (по умолчанию benchmark-results)
  --images <dir>   локальная папка со своими PNG (8 бит, non-interlaced)
  --capture        сохранить промежуточные изображения конвейера (PNG)
  --help, -h       показать эту справку

Настройки трассировки фиксированы и записываются в report.json.
JPEG и 16-битные/interlaced PNG не поддерживаются.
`;

/** Загружает PNG из папки; ошибки декодирования не прерывают прогон. */
function loadLocalCases(imagesDir: string): BenchmarkCaseInput[] {
  const cases: BenchmarkCaseInput[] = [];
  let entries: string[];
  try {
    entries = readdirSync(imagesDir);
  } catch (err) {
    throw new Error(
      `не удалось прочитать папку --images: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  const pngFiles = entries
    .filter((name) => name.toLowerCase().endsWith('.png'))
    .sort((a, b) => a.localeCompare(b));

  for (const name of pngFiles) {
    const filePath = join(imagesDir, name);
    const id = `local-${name.replace(/\.png$/i, '')}`;
    const stat = statSync(filePath);
    if (!stat.isFile()) continue;
    try {
      const bytes = readFileSync(filePath);
      const decoded = decodePng(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      cases.push({
        id,
        label: `Локальный PNG: ${name}`,
        category: 'local',
        image: decoded,
      });
    } catch (err) {
      cases.push({
        id,
        label: `Локальный PNG: ${name}`,
        category: 'local',
        image: { width: 0, height: 0, data: new Uint8ClampedArray(0) },
        invalidImageError: `декодирование PNG: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
  return cases;
}

function buildCases(options: CliOptions): BenchmarkCaseInput[] {
  const synthetic: BenchmarkCaseInput[] = BENCHMARK_SYNTHETIC_IMAGES.map((definition) => ({
    id: definition.id,
    label: definition.label,
    category: definition.category,
    image: definition.create(),
  }));
  const local = options.imagesDir ? loadLocalCases(resolve(options.imagesDir)) : [];
  return [...synthetic, ...local];
}

function pad(value: string, width: number): string {
  return value.length >= width ? value.slice(0, width) : value.padEnd(width);
}

function padStart(value: string, width: number): string {
  return value.length >= width ? value.slice(0, width) : value.padStart(width);
}

function printSummary(report: BenchmarkReport, outDir: string, capture: boolean): void {
  console.log('');
  console.log(`Benchmark векторизации — ${report.startedAtIso}`);
  console.log(
    `Среда: node ${report.environment.node ?? '?'} · ${report.environment.platform}/${report.environment.arch} · ` +
      `за ${Math.round(report.durationMs)} мс`
  );
  console.log(
    `Настройки: colorCount=${report.settings.colorCount} auto=${String(report.settings.autoColorCount)} ` +
      `ss=${report.settings.supersampleFactor} curve=${report.settings.curveMode} ` +
      `topology=${report.settings.topologyMode} maxDim=${report.settings.maxTraceDimension}`
  );
  console.log('');
  console.log(
    `${pad('Кейс', 26)} ${pad('Статус', 7)} ${padStart('мс', 8)} ${padStart('Цвета', 6)} ` +
      `${padStart('Контуры', 8)} ${padStart('Узлы', 7)} ${padStart('Слои', 5)} ${padStart('Комп.', 6)} ${padStart('Память МБ', 10)}`
  );
  console.log('-'.repeat(90));
  for (const testCase of report.cases) {
    if (!testCase.ok) {
      console.log(
        `${pad(testCase.id, 26)} ${pad('ОШИБКА', 7)} ${(testCase.error ?? '').slice(0, 60)}`
      );
      continue;
    }
    const r = testCase.report;
    console.log(
      `${pad(testCase.id, 26)} ${pad('ok', 7)} ${padStart(String(Math.round(testCase.traceMs ?? 0)), 8)} ` +
        `${padStart(String(r?.colors.paletteSize ?? '-'), 6)} ` +
        `${padStart(String(r?.vectorDoc.subpathCount ?? '-'), 8)} ` +
        `${padStart(String(r?.vectorDoc.anchorTotal ?? '-'), 7)} ` +
        `${padStart(String(r?.vectorDoc.layerCount ?? '-'), 5)} ` +
        `${padStart(String(r?.colors.componentTotal ?? '-'), 6)} ` +
        `${padStart(String(testCase.memory?.rssMb ?? '-'), 10)}`
    );
  }
  const failed = report.cases.filter((c) => !c.ok).length;
  console.log('-'.repeat(90));
  console.log(`Итого: ${report.cases.length} кейсов, ошибок: ${failed}`);
  console.log(`Отчёт: ${join(outDir, 'report.json')}`);
  if (capture) console.log(`Изображения: ${join(outDir, 'images')}`);
}

function main(): number {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Ошибка: ${err instanceof Error ? err.message : String(err)}`);
    console.error(HELP);
    return 2;
  }
  if (options.help) {
    console.log(HELP);
    return 0;
  }

  const outDir = resolve(options.outDir);
  mkdirSync(outDir, { recursive: true });

  const cases = buildCases(options);
  if (cases.length === 0) {
    console.error('Нет изображений для прогона.');
    return 2;
  }

  const imagesDirPath = join(outDir, 'images');
  if (options.capture) mkdirSync(imagesDirPath, { recursive: true });

  const writeImage = (caseId: string, image: DiagnosticImage): void => {
    const caseDir = join(imagesDirPath, caseId);
    mkdirSync(caseDir, { recursive: true });
    const png = encodePng(image.width, image.height, image.data);
    writeFileSync(join(caseDir, `${image.name}.png`), png);
  };

  const report = runBenchmarkSuite(cases, {
    captureImages: options.capture,
    onImages: options.capture
      ? (caseId, images) => {
          for (const image of images) writeImage(caseId, image);
        }
      : undefined,
    measureMemory: () => {
      const usage = process.memoryUsage();
      return {
        heapUsedMb: usage.heapUsed / (1024 * 1024),
        rssMb: usage.rss / (1024 * 1024),
      };
    },
  });

  const reportPath = join(outDir, 'report.json');
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

  printSummary(report, outDir, options.capture);
  return report.cases.some((c) => !c.ok) ? 1 : 0;
}

process.exitCode = main();
