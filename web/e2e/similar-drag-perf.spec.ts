import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import type { IChartApi, ISeriesApi, Time } from "lightweight-charts";
import type { Bar } from "../src/api/generated/Bar";
import type { PatternBar } from "../src/api/generated/PatternBar";
import type { PatternMatchItem } from "../src/api/generated/PatternMatchItem";
import type { PatternSimilarResponse } from "../src/api/generated/PatternSimilarResponse";
import { indexSourceMap, summarizeProfile, type CpuProfile, type SourceMapIndex } from "../dev/cpuProfile";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, test, withFirstChart, type Scenario } from "./harness";

const BAR_COUNT = 6000;
const LAST_DAY = "2026-11-06";
const CHART_CODE = "005930";
const MATCH_COUNT = 8;
const CHOSEN_ROW = 2;
const WARMUP_MS = 1000;
const DRAG_MS = 3000;
const SWEEPS_PER_SECOND = 1;
const MAX_SWEEP_PX = 120;
const SAMPLING_INTERVAL_US = 100;
const FRAME_BUDGET_MS = 0.5;
const LONG_FRAME_MS = 25;
const PATTERN_CODE = /^src\/(features\/similar\/|stores\/similar)/;
const OUTPUT_DIR = process.env.VALLY_PERF_OUT_DIR ?? path.resolve(process.cwd(), "../target/similar-drag-perf");
const DIST_DIR = process.env.VALLY_E2E_STATIC_DIR ?? path.resolve(process.cwd(), "dist");

interface FrameCapture {
  readonly frames: readonly number[];
  readonly fromMin: number;
  readonly fromMax: number;
  readonly toMin: number;
  readonly toMax: number;
}

interface PerfHarness {
  readonly charts: readonly IChartApi[];
  perfHarnessReleaseMapHook(): void;
  perfHarnessSelectChart(cellElement: Element): boolean;
  perfHarnessVisibleRange(): { from: number; to: number } | null;
  perfHarnessNextFrame(): Promise<void>;
  perfHarnessStartCapture(): void;
  perfHarnessStopCapture(): FrameCapture;
}

declare global {
  interface Window {
    perfHarness: PerfHarness;
  }
}

function installPerfHarness() {
  const charts: IChartApi[] = [];
  const seen = new WeakSet<object>();
  const originalSet = Map.prototype.set;
  let selected: IChartApi | null = null;
  let capturing = false;
  let frames: number[] = [];
  let fromMin = Infinity;
  let fromMax = -Infinity;
  let toMin = Infinity;
  let toMax = -Infinity;
  let waiters: (() => void)[] = [];

  const isCandlestickSeries = (key: unknown): key is ISeriesApi<"Candlestick", Time> =>
    typeof key === "object" && key !== null && "seriesType" in key && typeof key.seriesType === "function" && "attachPrimitive" in key && typeof key.attachPrimitive === "function" && key.seriesType() === "Candlestick";

  Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
    if (isCandlestickSeries(key) && !seen.has(key)) {
      seen.add(key);
      setTimeout(() => key.attachPrimitive({ attached: ({ chart }) => { if (!charts.includes(chart)) charts.push(chart); } }), 0);
    }
    return originalSet.call(this, key, value);
  };

  const perfHarnessTick = (now: number) => {
    if (capturing) {
      frames.push(now);
      const range = selected?.timeScale().getVisibleLogicalRange();
      if (range) {
        fromMin = Math.min(fromMin, range.from);
        fromMax = Math.max(fromMax, range.from);
        toMin = Math.min(toMin, range.to);
        toMax = Math.max(toMax, range.to);
      }
    }
    const ready = waiters;
    waiters = [];
    for (const resolve of ready) resolve();
    requestAnimationFrame(perfHarnessTick);
  };
  requestAnimationFrame(perfHarnessTick);

  window.perfHarness = {
    charts,
    perfHarnessReleaseMapHook() {
      Map.prototype.set = originalSet;
    },
    perfHarnessSelectChart(cellElement) {
      selected = charts.find((chart) => cellElement.contains(chart.chartElement())) ?? null;
      return selected !== null;
    },
    perfHarnessVisibleRange() {
      return selected?.timeScale().getVisibleLogicalRange() ?? null;
    },
    perfHarnessNextFrame() {
      return new Promise<void>((resolve) => waiters.push(resolve));
    },
    perfHarnessStartCapture() {
      frames = [];
      fromMin = Infinity;
      fromMax = -Infinity;
      toMin = Infinity;
      toMax = -Infinity;
      capturing = true;
    },
    perfHarnessStopCapture() {
      capturing = false;
      return { frames, fromMin, fromMax, toMin, toMax };
    },
  };
}

const kstDateOf = (t: number): string => new Date((t + 9 * 3600) * 1000).toISOString().slice(0, 10);

function weekdayHistory(): Bar[] {
  const times: number[] = [];
  for (let day = Date.parse(`${LAST_DAY}T00:00:00+09:00`) / 1000; times.length < BAR_COUNT; day -= 86_400) {
    const weekday = new Date((day + 9 * 3600) * 1000).getUTCDay();
    if (weekday !== 0 && weekday !== 6) times.push(day);
  }
  times.reverse();
  let seed = 20_261_106;
  const random = () => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return seed / 2 ** 32;
  };
  let close = 20_000;
  return times.map((t) => {
    const open = close;
    close = Math.max(1000, Math.round(open * (1 + (random() - 0.5) * 0.04)));
    return { t, o: open, h: Math.max(open, close) + Math.round(random() * 200), l: Math.min(open, close) - Math.round(random() * 200), c: close, v: 1_000_000 + Math.round(random() * 500_000) };
  });
}

const patternBarOf = (bar: Bar): PatternBar => ({ date: kstDateOf(bar.t), open: bar.o, high: bar.h, low: bar.l, close: bar.c, volume: bar.v, ma5: bar.c, ma20: bar.c, ma60: bar.c, atr20: 400, vma20: bar.v });

function pastCaseRanges(history: readonly Bar[]): { startIdx: number; endIdx: number }[] {
  return Array.from({ length: MATCH_COUNT }, (_, order) => {
    const endIdx = history.length - 1 - 200 * (order + 1);
    return { startIdx: endIdx - 4, endIdx };
  });
}

function matchOf(history: readonly Bar[], range: { startIdx: number; endIdx: number }, order: number): PatternMatchItem {
  const bars = history.slice(range.startIdx, range.endIdx + 1).map(patternBarOf);
  const score = 90 - order * 2;
  return {
    code: CHART_CODE,
    name: "삼성전자",
    start: kstDateOf(history[range.startIdx]!.t),
    end: kstDateOf(history[range.endIdx]!.t),
    score,
    components: { body: score, tail: score - 2, gap: score - 4, maPosition: null, volume: null },
    dtwShift: 0,
    dirMismatches: 0,
    frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
    bars,
    coreStartIndex: 0,
  };
}

function similarResponseOf(history: readonly Bar[], matches: PatternMatchItem[]): PatternSimilarResponse {
  const recent = history.slice(-5).map(patternBarOf);
  return {
    generation: 31,
    lastDay: LAST_DAY,
    reference: {
      code: CHART_CODE,
      name: "삼성전자",
      start: recent[0]!.date,
      end: recent[4]!.date,
      barCount: 5,
      frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
      features: recent.map(() => ({ body: 0.5, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0.2, ma5Dist: 0.3, ma20Dist: 1.5, dir: "up" as const })),
      bars: recent,
      coreStartIndex: 0,
    },
    scanned: { total: 22_224, passedFrame: 420, aboveMinScore: matches.length },
    matches,
    elapsedMs: 4,
    cached: false,
  };
}

function serveScenario(scenario: Scenario, history: readonly Bar[], matches: PatternMatchItem[]) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { link: "a", symbol: CHART_CODE, venue: "combined", period: "D" }) });
  scenario.on((url) => url.pathname === "/api/bars", (request) => {
    const before = new URL(request.url()).searchParams.get("before");
    return { body: { symbol: CHART_CODE, venue: "combined", period: "D", bars: before === null ? history : [], current: null, nextBefore: null, seq: null } };
  });
  scenario.on("/api/patterns/similar", () => ({ body: similarResponseOf(history, matches) }));
}

async function openSimilarWindow(page: Page) {
  await page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^유사 패턴/ }).click();
  await expect(page.getByTestId("similar-window")).toBeVisible();
}

const sourceMaps = new Map<string, SourceMapIndex | null>();

function sourceMapOf(scriptUrl: string): SourceMapIndex | null {
  if (sourceMaps.has(scriptUrl)) return sourceMaps.get(scriptUrl)!;
  const pathname = new URL(scriptUrl).pathname;
  let index: SourceMapIndex | null = null;
  if (pathname.startsWith("/assets/") && pathname.endsWith(".js")) {
    const mapFile = path.join(DIST_DIR, `${pathname}.map`);
    try {
      index = indexSourceMap(JSON.parse(readFileSync(mapFile, "utf8")));
    } catch (error) {
      throw new Error(`${mapFile}를 읽지 못했다. source map이 있는 빌드가 필요하다: python3 scripts/web.py e2e --grep @measure …(@measure 인수가 있으면 VALLY_E2E_SOURCEMAP=1로 빌드한다)`, { cause: error });
    }
  }
  sourceMaps.set(scriptUrl, index);
  return index;
}

const round = (value: number, digits = 3): number => Number(value.toFixed(digits));

function percentile(sorted: readonly number[], fraction: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0;
}

test("유사 패턴 사례를 띄운 6,000봉 일봉 차트를 3초간 끄는 프레임당 스크립트 시간 @measure", async ({ page, scenario }) => {
  const history = weekdayHistory();
  const ranges = pastCaseRanges(history);
  const matches = ranges.map((range, order) => matchOf(history, range, order));
  const chosen = ranges[CHOSEN_ROW]!;
  serveScenario(scenario, history, matches);

  await page.addInitScript(installPerfHarness);
  await page.goto("/");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", String(BAR_COUNT));
  await expect.poll(() => page.evaluate(() => window.perfHarness.charts.length)).toBeGreaterThan(0);
  await page.evaluate(() => window.perfHarness.perfHarnessReleaseMapHook());
  expect(await cell(page).evaluate((element) => window.perfHarness.perfHarnessSelectChart(element))).toBe(true);

  await openSimilarWindow(page);
  await page.getByTestId("similar-empty-recent-5").click();
  const rows = page.getByTestId("similar-match-row");
  await expect(rows).toHaveCount(MATCH_COUNT);
  await rows.nth(CHOSEN_ROW).click();
  await expect(rows.nth(CHOSEN_ROW)).toHaveAttribute("aria-selected", "true");
  await expect
    .poll(async () => {
      const range = await page.evaluate(() => window.perfHarness.perfHarnessVisibleRange());
      return range !== null && range.from <= chosen.startIdx && range.to >= chosen.endIdx;
    })
    .toBe(true);

  const grab = await cell(page).evaluate((element) => {
    const box = element.getBoundingClientRect();
    for (const fraction of [0.5, 0.4, 0.6, 0.3, 0.7]) {
      const x = box.left + box.width * fraction;
      const y = box.top + box.height * 0.45;
      const hit = document.elementFromPoint(x, y);
      if (hit && element.contains(hit)) return { x, y, width: box.width };
    }
    return null;
  });
  if (!grab) throw new Error("차트 칸 안에서 끌 수 있는 지점을 찾지 못했다");
  const amplitude = Math.min(MAX_SWEEP_PX, grab.width * 0.1);
  await page.screenshot({ path: path.join(OUTPUT_DIR, "before-drag.png") });

  const dragFor = async (durationMs: number) => {
    const startedAt = Date.now();
    for (let elapsed = 0; elapsed < durationMs; elapsed = Date.now() - startedAt) {
      await page.mouse.move(grab.x + amplitude * Math.sin((elapsed / 1000) * 2 * Math.PI * SWEEPS_PER_SECOND), grab.y);
      await page.evaluate(() => window.perfHarness.perfHarnessNextFrame());
    }
  };

  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await dragFor(WARMUP_MS);

  const session = await page.context().newCDPSession(page);
  await session.send("Profiler.enable");
  await session.send("Profiler.setSamplingInterval", { interval: SAMPLING_INTERVAL_US });
  await page.evaluate(() => window.perfHarness.perfHarnessStartCapture());
  await session.send("Profiler.start");
  await dragFor(DRAG_MS);
  const { profile } = await session.send("Profiler.stop");
  const capture = await page.evaluate(() => window.perfHarness.perfHarnessStopCapture());
  await page.mouse.up();

  const cpuProfile: CpuProfile = { nodes: profile.nodes, samples: profile.samples ?? [], timeDeltas: profile.timeDeltas ?? [] };
  const summary = summarizeProfile(cpuProfile, {
    isPatternCode: (file) => PATTERN_CODE.test(file),
    isHarnessFrame: (frame) => frame.functionName.startsWith("perfHarness"),
    loadSourceMap: sourceMapOf,
  });

  const frameCount = capture.frames.length;
  const intervals = capture.frames.slice(1).map((time, index) => time - capture.frames[index]!).sort((left, right) => left - right);
  const perFrame = (ms: number) => round(ms / frameCount);
  const costOf = (entry: (typeof summary.topFunctions)[number]) => ({ function: entry.name, file: `${entry.file}:${entry.line}`, ownMsPerFrame: perFrame(entry.ownMs), inclusiveMsPerFrame: perFrame(entry.inclusiveMs) });
  const result = {
    scenario: { barCount: BAR_COUNT, dragMs: DRAG_MS, sweepsPerSecond: SWEEPS_PER_SECOND, sweepPx: round(amplitude, 1), samplingIntervalUs: SAMPLING_INTERVAL_US, caseEndIndex: chosen.endIdx },
    frames: { count: frameCount, longFrames: intervals.filter((interval) => interval > LONG_FRAME_MS).length, intervalP50Ms: round(percentile(intervals, 0.5), 1), intervalP95Ms: round(percentile(intervals, 0.95), 1) },
    viewport: { fromMin: round(capture.fromMin, 1), fromMax: round(capture.fromMax, 1), toMin: round(capture.toMin, 1), toMax: round(capture.toMax, 1), caseStartIndex: chosen.startIdx, caseEndIndex: chosen.endIdx },
    scriptMsPerFrame: { all: perFrame(summary.scriptMs), similarInclusive: perFrame(summary.similarInclusiveMs), similarOwn: perFrame(summary.similarOwnMs), similarSelf: perFrame(summary.similarSelfMs) },
    attributedShare: round(summary.attributedShare),
    similarFunctions: summary.similarFunctions.slice(0, 8).map(costOf),
    topFunctions: summary.topFunctions.map(costOf),
  };

  mkdirSync(OUTPUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  writeFileSync(path.join(OUTPUT_DIR, `similar-drag-${stamp}.json`), JSON.stringify(result, null, 2));
  writeFileSync(path.join(OUTPUT_DIR, `similar-drag-${stamp}.cpuprofile`), JSON.stringify(profile));
  console.log(`similar-drag-perf ${JSON.stringify(result.frames)} scriptMsPerFrame=${JSON.stringify(result.scriptMsPerFrame)} budget(similarInclusive<=${FRAME_BUDGET_MS})=${result.scriptMsPerFrame.similarInclusive <= FRAME_BUDGET_MS}`);
  console.log(`similar-drag-perf top similar: ${JSON.stringify(result.similarFunctions.slice(0, 5))}`);

  expect(frameCount).toBeGreaterThan(30);
  expect(capture.toMax - capture.toMin, "끌기로 보이는 범위가 움직여야 한다").toBeGreaterThan(4);
  expect(capture.fromMax, "끄는 동안 사례 첫 봉이 화면 안에 있어야 한다").toBeLessThanOrEqual(chosen.startIdx);
  expect(capture.toMin, "끄는 동안 사례 끝 봉이 화면 안에 있어야 한다").toBeGreaterThanOrEqual(chosen.endIdx);
  expect(summary.attributedShare, "스크립트 시간의 절반 이상이 원래 소스 파일로 귀속돼야 한다").toBeGreaterThan(0.5);
});
