import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { BrowserContext, CDPSession, Page } from "@playwright/test";
import { indexSourceMap, summarizeProfile, type CpuProfile, type SourceMapIndex } from "../dev/cpuProfile";
import type { Bar } from "../src/api/generated/Bar";
import { installChartProbe, nextChartFrame } from "./chart-probe";
import { DEFAULT_LAYOUT_ID, expect, test, type Scenario } from "./harness";

const STATIC_DIR = path.resolve(process.env.VALLY_E2E_STATIC_DIR ?? "dist");
const BEFORE_DIR = process.env.VALLY_PERF_BEFORE_DIR;
const AFTER_DIR = process.env.VALLY_PERF_AFTER_DIR;
const ARM_DIRS = BEFORE_DIR && AFTER_DIR ? [BEFORE_DIR, AFTER_DIR, AFTER_DIR, BEFORE_DIR] : [STATIC_DIR];
const PROFILING = process.env.VALLY_PERF_PROFILE === "1";

const WARMUP_ROUNDS = 2;
const ROUNDS = 10;
const STEPS = 12;
const OPEN_ROUNDS = 7;
const LAST_BAR = Date.parse("2026-11-06T15:19:00+09:00") / 1000;

const SCENES = [
  { id: "bars500", bars: 500, shown: 400, windows: 1 },
  { id: "bars5000", bars: 5000, shown: 1000, windows: 1 },
  { id: "windows8", bars: 500, shown: 120, windows: 8 },
] as const;
const ACTS = ["hover", "drag", "zoom"] as const;
const OPENINGS = [
  { id: "market", url: "/", ready: "[data-testid=logged-in-home] .rv-plot" },
  { id: "chart", url: "/chart", ready: '[data-bar-count]:not([data-bar-count="0"])' },
] as const;

type Scene = (typeof SCENES)[number];
type Act = (typeof ACTS)[number];

test.use({ viewport: { width: 1440, height: 900 } });

function minuteHistory(count: number): Bar[] {
  let seed = 20_261_106;
  const random = () => (seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0) / 2 ** 32;
  let close = 20_000;
  return Array.from({ length: count }, (_, index) => {
    const open = close;
    close = Math.max(1000, Math.round(open * (1 + (random() - 0.5) * 0.01)));
    return { t: LAST_BAR - (count - 1 - index) * 60, o: open, h: Math.max(open, close) + Math.round(random() * 40), l: Math.min(open, close) - Math.round(random() * 40), c: close, v: 1_000 + Math.round(random() * 50_000) };
  });
}

function seedCharts(scenario: Scenario, scene: Scene): void {
  const history = minuteHistory(scene.bars);
  scenario.on("/api/bars", (request) => {
    const query = new URL(request.url()).searchParams;
    const first = query.get("before") === null;
    return { body: { symbol: query.get("symbol"), venue: "combined", period: query.get("period"), bars: first ? history.slice(0, -1) : [], current: first ? history.at(-1) : null, nextBefore: null, seq: null } };
  });
  const indicators = [5, 20, 60].map((period, index) => ({ id: `ma${period}`, spec: { kind: "ma" as const, period, method: "sma" as const }, panel: "price", visible: true, style: { colors: [`ind-${index + 1}`], width: 1 } }));
  const chartSettings = { v: 1, style: "candle", scale: "normal", compare: [], panels: [], indicators };
  const ids = Array.from({ length: scene.windows }, (_, index) => `cell-${index}`);
  const columns = Math.min(4, scene.windows);
  const rows = Math.ceil(scene.windows / columns);
  const rects = Object.fromEntries(ids.map((id, index) => [id, { x: (index % columns) / columns, y: Math.floor(index / columns) / rows, w: 1 / columns, h: 1 / rows }]));
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: ids.map((id) => ({ id, link: null, kind: "chart" as const, symbol: "005930", venue: "combined" as const, period: "1m" as const, chartSettings })),
    placement: { v: 1, dock: null, canvas: { rects, order: ids } },
  });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
}

async function serveBuild(page: Page, directory: string): Promise<void> {
  await page.route((url) => !/^\/(?:api|v1)\//.test(url.pathname), (route) => {
    const file = path.join(directory, new URL(route.request().url()).pathname);
    return route.fulfill({ path: path.extname(file) !== "" && existsSync(file) ? file : path.join(directory, "index.html") });
  });
}

const PARTS = { task: "TaskDuration", script: "ScriptDuration", style: "RecalcStyleDuration", layout: "LayoutDuration" } as const;
type Cost = Record<keyof typeof PARTS, number>;

function eachPart(value: (part: keyof typeof PARTS) => number): Cost {
  return { task: value("task"), script: value("script"), style: value("style"), layout: value("layout") };
}

async function mainThreadMs(session: CDPSession): Promise<Cost> {
  const { metrics } = await session.send("Performance.getMetrics");
  return eachPart((part) => metrics.find((metric) => metric.name === PARTS[part])!.value * 1000);
}

async function openCharts(context: BrowserContext, directory: string, scene: Scene) {
  const page = await context.newPage();
  await serveBuild(page, directory);
  await page.addInitScript(installChartProbe);
  await page.goto("/chart");
  await expect(page.locator(`[data-bar-count="${scene.bars}"]`)).toHaveCount(scene.windows);
  await expect.poll(() => page.evaluate(() => window.chartProbes?.length ?? 0)).toBe(scene.windows);
  await page.evaluate(({ bars, shown }) => { for (const { chart } of window.chartProbes) chart.timeScale().setVisibleLogicalRange({ from: bars - shown, to: bars }); }, scene);
  const plot = (await page.locator("[data-bar-count]").first().boundingBox())!;
  const center = { x: plot.x + plot.width / 2, y: plot.y + plot.height * 0.4 };
  const session = await context.newCDPSession(page);
  await session.send("Performance.enable");
  const act = async (kind: Act) => {
    for (let step = 0; step < STEPS; step++) {
      if (kind === "zoom") await page.mouse.wheel(0, step % 2 === 0 ? 60 : -60);
      else await page.mouse.move(center.x + plot.width * 0.05 * Math.sin(step / 2), center.y);
      await nextChartFrame(page);
    }
  };
  const costPerStep = async (kind: Act): Promise<Cost> => {
    await page.bringToFront();
    await page.mouse.move(center.x, center.y);
    if (kind === "drag") await page.mouse.down();
    await nextChartFrame(page);
    const before = await mainThreadMs(session);
    await act(kind);
    const after = await mainThreadMs(session);
    if (kind === "drag") await page.mouse.up();
    return eachPart((part) => (after[part] - before[part]) / STEPS);
  };
  return { page, session, costPerStep };
}

async function alternate(measure: readonly (() => Promise<number>)[], rounds: number, warmup: number): Promise<number[][]> {
  const costs: number[][] = measure.map(() => []);
  for (let round = 0; round < warmup + rounds; round++) {
    const order = measure.map((_, index) => index);
    if (round % 2 === 1) order.reverse();
    for (const index of order) {
      const cost = await measure[index]!();
      if (round >= warmup) costs[index]!.push(Number(cost.toFixed(3)));
    }
  }
  return costs;
}

const report = (id: string, arms: readonly (readonly number[])[]) => console.log(`PERF_SCREEN ${JSON.stringify({ id, arms })}`);

for (const scene of SCENES) for (const kind of ACTS) {
  test(`chart-${kind}-${scene.id} 동작 한 번의 메인 스레드 시간 @measure`, async ({ page, context, scenario }) => {
    await page.close();
    seedCharts(scenario, scene);
    const arms: Awaited<ReturnType<typeof openCharts>>[] = [];
    for (const directory of ARM_DIRS) arms.push(await openCharts(context, directory, scene));
    if (PROFILING) {
      await reportProfile(arms[0]!, kind);
      return;
    }
    const costs = await alternate(arms.map((arm) => async () => (await arm.costPerStep(kind)).task), ROUNDS, WARMUP_ROUNDS);
    report(`chart-${kind}-${scene.id}`, costs);
  });
}

for (const opening of OPENINGS) {
  test(`open-${opening.id} 주소를 열고 내용이 그려질 때까지의 시간 @measure`, async ({ page, context }) => {
    await page.close();
    const costs = await alternate(ARM_DIRS.map((directory) => () => openOnce(context, directory, opening.url, opening.ready)), OPEN_ROUNDS, 1);
    report(`open-${opening.id}`, costs);
  });
}

async function openOnce(context: BrowserContext, directory: string, url: string, ready: string): Promise<number> {
  const page = await context.newPage();
  await serveBuild(page, directory);
  await page.addInitScript((selector) => {
    const watch = () => {
      if (!document.querySelector(selector)) { requestAnimationFrame(watch); return; }
      requestAnimationFrame(() => requestAnimationFrame(() => performance.mark("perf-ready")));
    };
    requestAnimationFrame(watch);
  }, ready);
  await page.goto(url);
  await page.waitForFunction(() => performance.getEntriesByName("perf-ready").length > 0);
  const elapsed = await page.evaluate(() => performance.getEntriesByName("perf-ready")[0]!.startTime);
  await page.close();
  return elapsed;
}

async function reportProfile({ session, costPerStep }: Awaited<ReturnType<typeof openCharts>>, kind: Act): Promise<void> {
  const costs: Cost[] = [];
  for (let round = 0; round < WARMUP_ROUNDS + ROUNDS; round++) costs.push(await costPerStep(kind));
  const middle = eachPart((part) => costs.slice(WARMUP_ROUNDS).map((cost) => cost[part]).sort((a, b) => a - b)[ROUNDS / 2]!);
  await session.send("Profiler.enable");
  await session.send("Profiler.start");
  for (let round = 0; round < ROUNDS; round++) await costPerStep(kind);
  const { profile } = await session.send("Profiler.stop");
  reportFunctions(profile as CpuProfile, ROUNDS * STEPS, middle);
}

function reportFunctions(profile: CpuProfile, steps: number, parts: Cost): void {
  const maps = new Map<string, SourceMapIndex | null>();
  const loadSourceMap = (url: string): SourceMapIndex | null => {
    if (!url.startsWith("http")) return null;
    if (!maps.has(url)) {
      const file = path.join(STATIC_DIR, `${new URL(url).pathname}.map`);
      maps.set(url, existsSync(file) ? indexSourceMap(JSON.parse(readFileSync(file, "utf8"))) : null);
    }
    return maps.get(url)!;
  };
  const { scriptMs, topFunctions } = summarizeProfile(profile, { isPatternCode: () => false, isHarnessFrame: ({ url, functionName }) => url === "" && functionName === "evaluate", loadSourceMap });
  console.log(`PERF_PROFILE ${JSON.stringify({ scriptMsPerStep: scriptMs / steps, parts, functions: topFunctions.slice(0, 10).map(({ name, file, line, ownMs }) => ({ name, file, line, msPerStep: ownMs / steps })) })}`);
}
