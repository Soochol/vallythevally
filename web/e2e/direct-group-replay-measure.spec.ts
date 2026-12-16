import os from "node:os";
import type { CDPSession, Page } from "@playwright/test";
import { expect, fixedWait } from "./harness";
import { test } from "./order-window";
import {
  barOf, clockOf, CLOCK_START, DENSE_SHAPE, generateDay, GROUP_A, GROUP_B, openPlan, playOf, secondOf, secOfDay, setSpeed, startTick, TWO_GROUPS,
} from "./group-replay-fixture";

test.use({ clockStart: CLOCK_START });

const LONG_TASK_FLOOR_MS = 50;
const MEASURE_MS = 10_000;
const WARMUP_MS = 1_000;
const IDLE_MS = 2_000;
const SPEED_LABEL = "10x";
const EXPECTED_ADVANCE_SEC = { min: 90, max: 115 };
const MAX_RATIO = 2;

interface Run {
  readonly groups: 1 | 2;
  readonly count: number;
  readonly sumMs: number;
  readonly blockingMs: number;
  readonly advanced: readonly number[];
  readonly taskSec: number;
  readonly scriptSec: number;
  readonly layoutSec: number;
  readonly frames: number;
}

interface MainThreadMetrics { readonly taskSec: number; readonly scriptSec: number; readonly layoutSec: number }

async function mainThreadMetrics(cdp: CDPSession): Promise<MainThreadMetrics> {
  const { metrics } = await cdp.send("Performance.getMetrics");
  const read = (name: string) => metrics.find((metric) => metric.name === name)?.value ?? 0;
  return { taskSec: read("TaskDuration"), scriptSec: read("ScriptDuration"), layoutSec: read("LayoutDuration") };
}

interface LongTaskRecord { readonly start: number; readonly duration: number }

async function installLongTaskObserver(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const store = window as unknown as { __longTasks: LongTaskRecord[]; __longTaskObserver: PerformanceObserver };
    store.__longTasks = [];
    store.__longTaskObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) store.__longTasks.push({ start: entry.startTime, duration: entry.duration });
    });
    store.__longTaskObserver.observe({ type: "longtask" });
    const counter = window as unknown as { __frames: number };
    counter.__frames = 0;
    const count = () => {
      counter.__frames += 1;
      requestAnimationFrame(count);
    };
    requestAnimationFrame(count);
  });
}

const framesOf = (page: Page) => page.evaluate(() => (window as unknown as { __frames: number }).__frames);

const replayCells = (groups: 1 | 2) => (groups === 1 ? ["cell-0"] : ["cell-0", "cell-1"]);

async function measureRun(page: Page, cdp: CDPSession, groups: 1 | 2): Promise<Run> {
  const cells = replayCells(groups);
  for (const id of cells) {
    await startTick(page, id, secOfDay(9, 0, 30));
    await setSpeed(page, id, SPEED_LABEL);
  }
  await fixedWait(page, WARMUP_MS, "10배속 재생이 자리 잡도록 데우는 시간");
  const before = await Promise.all(cells.map((id) => secondOf(clockOf(page, id))));
  const metricsBefore = await mainThreadMetrics(cdp);
  const framesBefore = await framesOf(page);
  const windowStart = await page.evaluate(() => performance.now());
  await fixedWait(page, MEASURE_MS, "10배속 재생 10초 동안 긴 작업을 모으는 측정 구간");
  const after = await Promise.all(cells.map((id) => secondOf(clockOf(page, id))));
  const windowEnd = await page.evaluate(() => performance.now());
  const metricsAfter = await mainThreadMetrics(cdp);
  const frames = await framesOf(page) - framesBefore;
  const tasks = await page.evaluate(() => {
    const store = window as unknown as { __longTasks: LongTaskRecord[]; __longTaskObserver: PerformanceObserver };
    for (const entry of store.__longTaskObserver.takeRecords()) store.__longTasks.push({ start: entry.startTime, duration: (entry as PerformanceEntry).duration });
    return store.__longTasks;
  });
  const inside = tasks.filter((task) => task.start >= windowStart && task.start <= windowEnd && task.duration > LONG_TASK_FLOOR_MS);
  const advanced = after.map((value, index) => value - before[index]!);
  for (const id of cells) await expect(playOf(page, id)).toHaveAttribute("data-playing", "true");
  for (const id of cells) await barOf(page, id).getByTestId("tick-replay-exit").click();
  for (const id of cells) await expect(barOf(page, id)).toHaveCount(0);
  return {
    groups,
    count: inside.length,
    sumMs: inside.reduce((sum, task) => sum + task.duration, 0),
    blockingMs: inside.reduce((sum, task) => sum + task.duration - LONG_TASK_FLOOR_MS, 0),
    advanced,
    taskSec: metricsAfter.taskSec - metricsBefore.taskSec,
    scriptSec: metricsAfter.scriptSec - metricsBefore.scriptSec,
    layoutSec: metricsAfter.layoutSec - metricsBefore.layoutSec,
    frames,
  };
}

const describeRun = (run: Run) => `${run.groups}그룹: 50ms 초과 긴 작업 ${run.count}건, 합 ${run.sumMs.toFixed(0)}ms (차단 시간 ${run.blockingMs.toFixed(0)}ms), 재생 시각 진행 ${run.advanced.join("/")}초, 주 스레드 작업 ${run.taskSec.toFixed(2)}s (스크립트 ${run.scriptSec.toFixed(2)}s, 배치 ${run.layoutSec.toFixed(2)}s), 프레임 ${run.frames}개 (프레임당 작업 ${(run.taskSec * 1_000 / run.frames).toFixed(1)}ms)`;

test("두 그룹을 동시에 10배속으로 재생해도 50ms 넘는 긴 작업의 합이 한 그룹만 재생할 때의 2배 이하다 @measure", async ({ page, scenario }) => {
  await installLongTaskObserver(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const shape = { ...DENSE_SHAPE, tickMs: Number(process.env.GROUP_REPLAY_TICK_MS ?? DENSE_SHAPE.tickMs) };
  const dense = [generateDay(GROUP_A, shape), generateDay(GROUP_B, shape)];
  console.log(`MEASURE 합성 틱 간격 ${shape.tickMs}ms (초당 호가·체결 각 ${(1_000 / shape.tickMs).toFixed(1)}건)`);
  await openPlan(page, scenario, { ...TWO_GROUPS, days: dense });
  const idleBefore = await mainThreadMetrics(cdp);
  await fixedWait(page, IDLE_MS, "재생하지 않을 때 주 스레드가 얼마나 바쁜지 재는 기준 구간");
  const idleAfter = await mainThreadMetrics(cdp);
  console.log(`MEASURE 재생 없음 ${IDLE_MS / 1_000}초: 주 스레드 작업 ${(idleAfter.taskSec - idleBefore.taskSec).toFixed(2)}s (스크립트 ${(idleAfter.scriptSec - idleBefore.scriptSec).toFixed(2)}s, 배치 ${(idleAfter.layoutSec - idleBefore.layoutSec).toFixed(2)}s)`);
  const repeat = test.info().repeatEachIndex;
  const order: (1 | 2)[] = repeat % 2 === 0 ? [1, 2] : [2, 1];
  console.log(`MEASURE 부하 평균 ${os.loadavg().map((value) => value.toFixed(2)).join("/")}, 코어 ${os.cpus().length}, 반복 ${repeat}, 순서 ${order.join("→")}`);

  const runs = new Map<1 | 2, Run>();
  for (const groups of order) {
    const run = await measureRun(page, cdp, groups);
    runs.set(groups, run);
    console.log(`MEASURE ${describeRun(run)}`);
    for (const advance of run.advanced) {
      expect(advance, "재생이 약 100초 진행했는지").toBeGreaterThanOrEqual(EXPECTED_ADVANCE_SEC.min);
      expect(advance, "재생이 약 100초 진행했는지").toBeLessThanOrEqual(EXPECTED_ADVANCE_SEC.max);
    }
  }
  const one = runs.get(1)!;
  const two = runs.get(2)!;
  console.log(`MEASURE 비율 두 그룹/한 그룹 = ${one.sumMs === 0 ? "한 그룹 0ms" : (two.sumMs / one.sumMs).toFixed(2)} (한 그룹 ${one.sumMs.toFixed(0)}ms, 두 그룹 ${two.sumMs.toFixed(0)}ms)`);
  console.log(`MEASURE 주 스레드 작업 시간 비율 = ${(two.taskSec / one.taskSec).toFixed(2)}`);
  expect(two.sumMs).toBeLessThanOrEqual(MAX_RATIO * one.sumMs);
});
