import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { CDPSession, Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import { barTimes, cell, chartOf, DEFAULT_LAYOUT_ID, expect, openChart, test, withFirstChart, type Scenario } from "./harness";

test.use({ clockStart: "20261109100030", viewport: { width: 1280, height: 800 } });

const SAMPLES = 100;
const STEP_PX = 6;
const SWEEP_STEPS = 10;
const OUTPUT_DIR = process.env.EVIDENCE_DIR ?? path.resolve(process.cwd(), "../target/indicator-scrub-perf");

const line = (id: string, spec: object, color: string, panel = "price") => ({ id, spec, panel, visible: true, style: { colors: [color], width: 1 } });
const INDICATORS = [
  ...[5, 20, 60, 120].map((period, i) => line(`m${period}`, { kind: "ma", method: "sma", period }, `ind-${i + 1}`)),
  line("bb", { kind: "bollinger", period: 20, k: 2 }, "ind-6"),
  line("rsi", { kind: "rsi", period: 14, signal: null }, "ind-7", "p2"),
];

interface Sample { readonly dataMs: number; readonly paintMs: number }

declare global {
  interface Window {
    scrubProbe: { arm(points: number): void; sample(): Promise<Sample> };
  }
}

function installScrubProbe() {
  let expected = 0;
  let movedAt: number | null = null;
  let waiting = false;
  let settle: ((sample: Sample) => void) | null = null;
  let done: Promise<Sample> = new Promise(() => {});
  const originalSet = Map.prototype.set;
  const wrapped = new WeakSet<object>();

  const valuedPoints = (data: readonly unknown[]) => data.reduce<number>((count, point) => count + (typeof point === "object" && point !== null && "value" in point && typeof point.value === "number" ? 1 : 0), 0);

  Map.prototype.set = function (key: unknown, value: unknown) {
    if (typeof key === "object" && key !== null && "seriesType" in key && "setData" in key && !wrapped.has(key)) {
      wrapped.add(key);
      const series = key as { setData(data: readonly unknown[]): void };
      const setData = series.setData;
      series.setData = function (data: readonly unknown[]) {
        setData.call(this, data);
        if (!waiting || movedAt === null || valuedPoints(data) !== expected) return;
        waiting = false;
        const dataAt = performance.now();
        const from = movedAt!;
        const resolve = settle!;
        requestAnimationFrame(() => resolve({ dataMs: dataAt - from, paintMs: performance.now() - from }));
      };
    }
    return originalSet.call(this, key, value);
  };
  addEventListener("pointermove", () => { if (waiting && movedAt === null) movedAt = performance.now(); }, true);

  window.scrubProbe = {
    arm(points) {
      expected = points;
      movedAt = null;
      done = new Promise((resolve) => { settle = resolve; });
      waiting = true;
    },
    sample: () => done,
  };
}

function seed(scenario: Scenario) {
  const current: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const { id, name, sync, placement, revision } = current;
  const chartSettings = { v: 2, style: "candle", scale: "normal", indicators: INDICATORS, compare: [], panels: [{ id: "p2", stretch: 1 }] };
  scenario.documents.saveLayout({ id, name, sync, placement, revision: revision + 1, windows: withFirstChart(current, { symbol: "005930", venue: "combined", period: "D", chartSettings }) });
}

const METRICS = ["TaskDuration", "ScriptDuration", "LayoutDuration", "RecalcStyleDuration"] as const;
type Metric = (typeof METRICS)[number];

async function metrics(session: CDPSession): Promise<Record<Metric, number>> {
  const { metrics: all } = await session.send("Performance.getMetrics");
  return Object.fromEntries(METRICS.map((name) => [name, all.find((item) => item.name === name)!.value * 1000])) as Record<Metric, number>;
}

function summarize(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => Number(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!.toFixed(2));
  return { samples: sorted.length, median: at(0.5), p95: at(0.95), min: at(0), max: at(1) };
}

const settled = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

test("@measure 일봉 500봉 이상에서 이동평균 숫자를 끄는 동안 값이 한 번 바뀌는 시간을 잰다", async ({ page, scenario }) => {
  seed(scenario);
  await page.addInitScript(installScrubProbe);
  await openChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const bars = (await barTimes(chartOf(cell(page)))).count;
  expect(bars).toBeGreaterThanOrEqual(500);

  const number = page.locator('[data-indicator-group-item="m20"]');
  const box = (await number.boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + STEP_PX, from.y);
  await expect(number).toHaveText("21");
  await page.waitForFunction(() => document.querySelector("[data-scrubbing]") !== null);
  await settled(page);

  const main: Record<Metric, number[]> = { TaskDuration: [], ScriptDuration: [], LayoutDuration: [], RecalcStyleDuration: [] };
  const toData: number[] = [];
  const toPaint: number[] = [];
  let step = 1;
  let direction = 1;
  for (let i = 0; i < SAMPLES; i++) {
    if (step + direction > SWEEP_STEPS || step + direction < 1) direction = -direction;
    step += direction;
    const period = 20 + step;
    await page.evaluate((points) => window.scrubProbe.arm(points), bars - period + 1);
    const before = await metrics(session);
    await page.mouse.move(from.x + step * STEP_PX, from.y);
    const sample = await page.evaluate(() => window.scrubProbe.sample());
    await settled(page);
    const after = await metrics(session);
    for (const name of METRICS) main[name].push(after[name] - before[name]);
    toData.push(sample.dataMs);
    toPaint.push(sample.paintMs);
  }
  await page.mouse.up();

  const idle: number[] = [];
  for (let i = 0; i < SAMPLES; i++) {
    const before = await metrics(session);
    await page.evaluate(() => {});
    await settled(page);
    idle.push((await metrics(session)).TaskDuration - before.TaskDuration);
  }

  const result = {
    bars,
    indicators: INDICATORS.map((item) => item.spec),
    mainThreadMs: Object.fromEntries(METRICS.map((name) => [name, summarize(main[name])])),
    idleMainThreadMs: summarize(idle),
    pointerMoveToSeriesDataMs: summarize(toData),
    pointerMoveToPaintedFrameMs: summarize(toPaint),
  };
  mkdirSync(OUTPUT_DIR, { recursive: true });
  writeFileSync(path.join(OUTPUT_DIR, `${process.env.SCRUB_PERF_LABEL ?? "scrub-perf"}.json`), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
});
