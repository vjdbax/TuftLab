# Диагностика и benchmark векторизации (TASK 008)

Документ описывает отключаемую по умолчанию диагностику конвейера
`runVektorTrace`, воспроизводимый benchmark по 7 категориям изображений,
промежуточные диагностические изображения и результаты контрольного прогона.

Диагностика **не меняет** результат трассировки: при выключенном режиме
конвейер выполняет только проверки `diag?.` (одна инструкция на точку
инструментирования), математика, пороги, сглаживание, квантование, топология,
thin-detail и production-пресеты не затронуты. Это подтверждается
parity-тестом (см. §6).

---

## 1. Как включить

```ts
import { runVektorTrace } from '@/engine/vektorBridge';
import { createVectorizationDiagnostics } from '@/engine/vektor/diagnostics/collector';

const diagnostics = createVectorizationDiagnostics({
  captureImages: false, // true — дополнительно захватить 9 промежуточных изображений
});

const result = runVektorTrace({ ...options, diagnostics });

const report = diagnostics.report;   // VectorizationReport | null
const images = diagnostics.images;  // DiagnosticImage[] (пусто без captureImages)
```

Без параметра `diagnostics` вызов работает ровно как раньше и возвращает
прежний результат (`traceWorker.ts` и UI его не передают).

Коллектор сам финализируется внутри `runVektorTrace` (вызовом
`complete(context)`), наружу попадает готовый `VectorizationReport`.
Крупные промежуточные ссылки (сырые цепочки, тонкие штрихи) очищаются после
финализации — утечек буферов нет.

---

## 2. Группы метрик

### A. Contours — `report.vectorDoc` / `report.contourDoc` (`DocumentMetrics`)

Обе группы считаются для двух документов: основной (`vectorDoc`, заливки
слоёв) и контурный (`contourVectorDoc`, единые границы цветов).

- количество слоёв / путей / subpath'ов, замкнутые и открытые;
- всего узлов (anchor points) и всего сегментов Безье
  (замкнутый subpath → `n` сегментов, открытый → `n−1`);
- статистика числа узлов на subpath (`min/p50/p95/max/avg`);
- длины контуров (px, дискретизация 12 отсчётов на сегмент), гистограмма
  по ведрам `[0–4, 4–20, 20–80, 80–320, 320–1280, >1280]`;
- короткие контуры (длина < 4 px), bbox;
- аномалии (`GeometryAnomalies`): нулевые сегменты, повторяющиеся подряд
  точки, не-числовые координаты, пустые subpath'ы, вырожденные subpath'ы;
- полные дубликаты subpath'ов (канонический ключ: округление 1 px +
  ротация замкнутого контура).

### B. Colors — `report.colors` (`ColorMetrics`)

- `inputUniqueColors` — уникальных непрозрачных RGB на входе;
- `quantizedPaletteSize` / `usedClusterCount` — палитра квантования и
  кластеры с ненулевой площадью;
- `paletteSize` — цветов в итоговой палитре рабочего растра;
- на кластер (`ClusterMetrics`): площадь и доля в prep-растре и в рабочем
  растре, число связных компонент и число «маленьких островков»
  (компоненты < 4 px);
- `droppedClusters` — кластеры квантования, не перешедшие в итоговую
  палитру (причина: `background` / `zeroMaskPixels`);
- `paletteColorsWithoutLayers` — цвета палитры, не породившие ни одного
  слоя `vectorDoc`;
- `componentSizeStats`, `componentTotal`, `tinyComponentTotal`.

Связные компоненты — 4-связный BFS по `colorMap`, один проход
(метки `id` используются и для метрик, и для изображения `components`).

### C. Details — `report.details` (`DetailMetrics`)

- ячейки high-detail маски на входном и prep-растре;
- тонкие штрихи: число, точки, сегменты;
- компоненты до и после thin-detail прохода, число изменённых пикселей
  (`pixelsChangedByThinPass`, `pixelsChangedByDissolve`);
- сырые цепочки границ: число и суммарное число точек.

### D. Layers / topology — `report.layers`, `report.consistency`

- `LayerTopologyMetrics`: слои, слои без путей, слои с невалидной
  геометрией, слои с некорректным цветом, пути/subpath'ы, «отверстия»
  (замкнутый subpath внутри другого того же пути), число disconnected
  компонент;
- `ConsistencyMetrics`: согласованность `palette` / `colorMap` /
  `vectorDoc` / `contourVectorDoc` / `contours` — валидность индексов
  colorMap, использование всех цветов палитры, присутствие цветов слоёв
  в палитре, порядок слоёв vs палитра, число полилиний контуров,
  `mappedClusterCount`.

### E. Speed — `report.timings`, `report.raster`

12 значений в миллисекундах (exclusive-учёт, вложенные стадии вычтены
из родительских, поэтому сумма ≈ total):

`inputPrep`, `highDetailAnalysis`, `downsample`, `preprocess`,
`colorCountEstimation`, `quantization`, `thinDetailExtraction`,
`smallComponentProcessing`, `contourExtraction`, `bezierFit`,
`documentAssembly`, `total`.

`bezierFit` всегда вложен в `contourExtraction` или `documentAssembly`.
Остаток (100 % − сумма стадий) — недокументированный «клей» между
стадиями (сборка настроек, палитры, colorMap, полилиний).

`report.raster` — размеры входа / трассировки / prep-раста,
`supersampleFactor`, запрошенное и фактическое число цветов, число
пикселей ковра. `report.totalMs` — wall-clock только pipeline (между
`beginRun` и `endRun`); время `runVektorTrace` целиком (включая подсчёт
метрик) — `traceMs` в отчёте benchmark. Память — только достоверно:
RSS/heapUsed процесса в отчёте benchmark, без forced GC.

---

## 3. Промежуточные изображения

Режим отдельный и по умолчанию выключен: `captureImages: true` или
`--capture` в раннере. Изображения не копируют буферы: `original` и
`preprocessed` — ссылки на существующие буферы pipeline, производные
растр создаются одним проходом только при включённом захвате.

| # | Имя | Содержание |
|---|-----|-----------|
| 1 | `original` | исходный вход (ссылка, до rugMask-копии) |
| 2 | `preprocessed` | растр после bilateral + суперсемплирования |
| 3 | `quantized` | labels → цвета палитры (prep-растр) |
| 4 | `labelMap` | уникальный цвет на каждый ярлык квантования |
| 5 | `components` | визуализация связных компонент по colorMap |
| 6 | `rawContours` | сырые цепочки границ до Безье |
| 7 | `bezier` | итоговая векторизация Безье (штриховка путей) |
| 8 | `thinDetails` | извлечённые тонкие штрихи (если были) |
| 9 | `layerComposition` | композиция слоёв vectorDoc (заливка + обводка) |

Без `captureImages` ни один буфер не удерживается.

---

## 4. Benchmark

### Запуск

```bash
npm run benchmark                      # 7 синтетических категорий
npm run benchmark -- --capture         # + сохранить 9 изображений на кейс
npm run benchmark -- --images <папка>  # + свои PNG из локальной папки
npm run benchmark -- --out <папка>     # каталог результатов (по умолчанию benchmark-results)
npm run benchmark -- --help
```

Выход: `report.json` (структурированный отчёт со всеми метриками,
настройками и средой), опционально `images/<кейс>/<этап>.png`, сводная
таблица в stdout. Код возврата 1, если есть ошибочные кейсы.

### Категории

Обязательные 7 категорий (детерминированные синтетические генераторы,
`src/engine/vektor/diagnostics/syntheticImages.ts`, seeded PRNG):

| id | Категория |
|----|-----------|
| `cartoon-face` | cartoon / illustration |
| `portrait-soft` | portrait |
| `logo-flat` | logo |
| `detailed-illustration` | detailed illustration |
| `line-art` | line art |
| `gradient-soft` | gradient / soft colors |
| `complex-composition` | complex composition |

Ограничение: файлы `SAMPLE_ASSETS` из `src/engine/vektor/presets.ts`
(`/assets/aistudio/*`) **в репозитории отсутствуют**, поэтому в benchmark
они не используются — вместо них синтетические генераторы и локальная
папка PNG через `--images`.

### Воспроизводимость

- настройки фиксированы: `DEFAULT_TRACE_SETTINGS` копируется в отчёт
  (`report.settings`), production-пресеты и UI-настройки не меняются;
- синтетические изображения детерминированы (seeded PRNG, тест
  детерминизма);
- структурные метрики детерминированы (тест §7.9); тайминги и память —
  по своей природе нет;
- кейсы идут последовательно, ошибка одного не прерывает прогон;
- изображения и результаты в Git не коммитятся (`benchmark-results/`
  в `.gitignore`).

### Ограничения формата

декодируются только 8-битные non-interlaced PNG (цветовые типы 0/2/3/4/6,
фильтры 0–4); JPEG, 16-битные и interlaced PNG не поддерживаются.

---

## 5. Результаты контрольного прогона

Среда: Windows x64, Node v22.18.0, 2026-12-21, `npm run benchmark -- --capture`.
Настройки: `colorCount=5 auto=true ss=2 curve=auto topology=cutout maxDim=640`.
7/7 кейсов без ошибок, суммарно ~36 с.

| Кейс | trace мс | Цвета in/quant/pal | Комп. (tiny) | Subpaths | Узлы | Слои | fit мс |
|------|---------:|-------------------:|-------------:|---------:|-----:|-----:|-------:|
| cartoon-face | 1 393 | 276 / 13 / 13 | 96 (77) | 29 | 261 | 9 | 157 |
| portrait-soft | 3 208 | 1 934 / 13 / 13 | 166 (126) | 52 | 505 | 13 | 477 |
| logo-flat | 3 718 | 5 / 13 / 9 | 24 (17) | 12 | 98 | 5 | 246 |
| detailed-illustration | 7 195 | 99 / 16 / 16 | 1 595 (1 222) | 941 | 4 804 | 16 | 1 855 |
| line-art | 5 088 | 2 / 6 / 5 | 2 661 (2 528) | 1 220 | 5 148 | 4 | 702 |
| gradient-soft | 1 953 | 1 648 / 5 / 5 | 28 (23) | 5 | 491 | 5 | 166 |
| complex-composition | 11 422 | 3 981 / 16 / 16 | 1 415 (720) | 831 | 6 687 | 16 | 5 419 |

Тайминги (мс), сумма стадий / total:

| Кейс | preprocess | quant | contour | bezierFit | assembly | sum/total |
|------|----------:|------:|--------:|----------:|---------:|----------:|
| cartoon-face | 185 | 125 | 68 | 157 | 8 | 1 234 / 1 305 (94 %) |
| complex-composition | 788 | 533 | 396 | 5 419 | 69 | 10 613 / 10 835 (98 %) |

Структурные факты прогона:

- `colorMapIndicesValid`, `paletteFullyUsedInColorMap`,
  `vectorDocLayerColorsInPalette` — true во всех 7 кейсах;
- `vectorDocLayerOrderMatchesPalette` — **false во всех 7 кейсах** (факт);
- дубликаты subpath'ов: detailed-illustration 61, line-art 39,
  complex-composition 10, остальные 0;
- вырожденные subpath'ы (замкнутые < 3 точек): detailed 155,
  line-art 127, complex 44, portrait 8, cartoon 4, logo/gradient 0;
- «отверстия»: line-art 389, detailed 299, complex 46, cartoon/portrait 7;
- цвета без слоя (`paletteColorsWithoutLayers`): cartoon 4, logo 4,
  line-art 1; отброшенные кластеры (`droppedClusters`): logo 4, line-art 1;
- нулевые сегменты, повторяющиеся точки, NaN-координаты, пустые
  subpath'ы — **0 во всех кейсах**;
- `bezierFit` — 12–50 % суммарного времени (максимум у complex:
  5 419 из 10 835 мс);
- подсчёт метрик (`complete()`) — ~5–6 % wall-clock `runVektorTrace`
  (например, cartoon: 1 393 − 1 305 = 88 мс).

Накладные расходы диагностики (чередующиеся прогоны одного кейса,
7 итераций): включённая диагностика против выключенной — **+1,9…+4,8 %**
(в пределах шума системы). При выключенной диагностике выполняются
только `diag?.`-проверки; результат идентичен (parity-тест), время
полного набора тестов до/после изменений — 15,9 с → 13,6 с (в пределах
шума).

---

## 6. Тесты

`src/engine/vektor/diagnostics/diagnostics.test.ts` — 10 обязательных
сценариев §7 (+ детерминизм генераторов):

1. parity: результат `runVektorTrace` с диагностикой совпадает с
   результатом без неё;
2. метрики на маленьком изображении: структура отчёта, размеры растров,
   тайминги (сумма стадий ≤ total), согласованность;
3. пустое (полностью прозрачное) изображение — без падений;
4. изображение одного цвета;
5. несколько связных компонент;
6. корректный подсчёт контуров/узлов/Bezé-сегментов — независимый
   пересчёт по документу сверяется с отчётом;
7. битые/пустые пути: `computeDocumentMetrics` и
   `computeLayerTopologyMetrics` не падают, аномалии фиксируются,
   битый контекст финализации отклоняется валидацией;
8. ошибка одного изображения не прерывает benchmark;
9. детерминизм структурных метрик;
10. промежуточные изображения захватываются только при `captureImages`.

`scripts/lib/png.test.ts` — 9 тестов кодека (round-trip, цветовые типы
0/2/3/4/6, фильтры 0–4, CRC32 против `node:zlib`, защита от битого входа).

Итого: `npm test` — 392 теста, 28 файлов.

---

## 7. Наблюдения: факты и гипотезы

Факты (воспроизводятся прогоном, подтверждены тестами):

- **F1.** Порядок слоёв `vectorDoc` не совпадает с порядком палитры ни в
  одном из 7 кейсов, хотя состав цветов совпадает (`vectorDocLayerColorsInPalette`
  = true).
- **F2.** Часть цветов палитры не породила ни одного слоя (cartoon 4/13,
  logo 4/9, line-art 1/5), при этом все цвета палитры присутствуют в
  `colorMap`.
- **F3.** В контурных документах есть полные дубликаты subpath'ов
  (61 / 39 / 10 в трёх самых сложных кейсах).
- **F4.** Доля «маленьких островков» (< 4 px) особенно высока у line-art
  (2 528 из 2 661 компоненты) и detailed-illustration (1 222 из 1 595).
- **F5.** `bezierFit` даёт до половины суммарного времени на сложных
  кейсах; подсчёт диагностических метрик — 5–6 % wall-clock.
- **F6.** Аномалии «нулевые сегменты / повторяющиеся точки / NaN» не
  встречаются; вырожденные и дубликаты — встречаются.

Гипотезы (требуют отдельной проверки, в scope TASK 008 не входят):

- **H1 (F1).** Слои сортируются по площади/порядку обхода, а не по
  индексу палитры — косметическое расхождение, а не потеря данных.
- **H2 (F2).** Цвета без слоя существуют в растре только в пикселях,
  отсеянных сборкой геометрии (min-area / антикайма), либо это цвета
  каймы между слоями.
- **H3 (F3).** Дубликаты порождаются слоевым рисованием, когда граница
  принадлежит двум соседним слоям; контурный документ (`contourDoc`)
  создавался для устранения этого эффекта — сравнение метрик
  `duplicateSubpaths` двух документов подтверждает/опровергает H3.
- **H4 (F4).** Тонкие линии после даунскейла и квантования распадаются
  на изолированные пиксельные компоненты; связано с thin-detail проходом
  (см. `pixelsChangedByThinPass`).

---

## 8. Изменения в коде

Новые модули:

- `src/engine/vektor/diagnostics/` — `types.ts`, `metrics.ts`
  (чистые функции), `collector.ts`, `images.ts`, `syntheticImages.ts`,
  `benchmarkCore.ts`, `diagnostics.test.ts`;
- `scripts/lib/png.ts` + `scripts/lib/png.test.ts` — PNG-кодек на
  `node:zlib` (без новых зависимостей);
- `scripts/vectorization-benchmark.ts` — CLI-раннер (`npm run benchmark`);
- `docs/vectorization-diagnostics.md` — этот документ.

Инструментированные файлы (только опциональные параметры и блоки
`diag?.`): `src/engine/vektor/trace.ts`, `src/engine/vektorBridge.ts`.

Конфигурация: `vitest.config.ts` (include `scripts/**/*.test.ts`),
`tsconfig.json` (include `scripts`), `package.json` (скрипт `benchmark`),
`.gitignore` (`benchmark-results/`).

Не менялись: `presets.ts`, `quantize.ts`, `preprocess.ts`,
`thinDetails.ts`, `detailGridAnalysis.ts`, `geometry.ts`,
`src/engine/vektor/types.ts`, UI, production-пресеты.
