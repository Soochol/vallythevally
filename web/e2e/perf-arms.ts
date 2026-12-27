import { existsSync } from "node:fs";
import path from "node:path";
import type { BrowserContext, CDPSession, Page } from "@playwright/test";
import { APP_ORIGIN } from "./fixtures/direct-app";

export const STATIC_DIR = path.resolve(process.env.VALLY_E2E_STATIC_DIR ?? "dist");
const BEFORE_DIR = process.env.VALLY_PERF_BEFORE_DIR;
const AFTER_DIR = process.env.VALLY_PERF_AFTER_DIR;
export const ARM_DIRS = BEFORE_DIR && AFTER_DIR ? [BEFORE_DIR, AFTER_DIR, AFTER_DIR, BEFORE_DIR] : [STATIC_DIR];

export async function serveBuild(page: Page, directory: string): Promise<void> {
  await page.route((url) => url.origin === APP_ORIGIN && !/^\/(?:api|v1)\//.test(url.pathname), (route) => {
    const file = path.join(directory, new URL(route.request().url()).pathname);
    return route.fulfill({ path: path.extname(file) !== "" && existsSync(file) ? file : path.join(directory, "index.html") });
  });
}

const PARTS = { task: "TaskDuration", script: "ScriptDuration", style: "RecalcStyleDuration", layout: "LayoutDuration" } as const;
export type Cost = Record<keyof typeof PARTS, number>;

export function eachPart(value: (part: keyof typeof PARTS) => number): Cost {
  return { task: value("task"), script: value("script"), style: value("style"), layout: value("layout") };
}

export async function mainThreadMs(session: CDPSession): Promise<Cost> {
  const { metrics } = await session.send("Performance.getMetrics");
  return eachPart((part) => metrics.find((metric) => metric.name === PARTS[part])!.value * 1000);
}

export async function alternate(measure: readonly (() => Promise<number>)[], rounds: number, warmup: number): Promise<number[][]> {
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

export const report = (id: string, arms: readonly (readonly number[])[]) => console.log(`PERF_SCREEN ${JSON.stringify({ id, arms })}`);

export interface Opening {
  readonly url: string;
  readonly ready: string;
  readonly text?: string;
  readonly clicks?: readonly string[];
}

export async function openUntilDrawn(context: BrowserContext, directory: string, { url, ready, text = "", clicks = [] }: Opening, timeout = 0): Promise<{ page: Page; elapsed: number }> {
  const page = await context.newPage();
  await serveBuild(page, directory);
  await page.addInitScript(({ selector, wanted, targets }) => {
    const pending = [...targets];
    const isDrawn = (element: Element) => element.getClientRects().length > 0 && element.textContent!.includes(wanted);
    const watch = () => {
      const target = pending[0] === undefined ? null : document.querySelector<HTMLElement>(pending[0]);
      if (target) { pending.shift(); target.click(); }
      if (pending.length > 0 || ![...document.querySelectorAll(selector)].some(isDrawn)) { requestAnimationFrame(watch); return; }
      requestAnimationFrame(() => requestAnimationFrame(() => performance.mark("perf-ready")));
    };
    requestAnimationFrame(watch);
  }, { selector: ready, wanted: text, targets: clicks });
  await page.goto(url);
  await page.waitForFunction(() => performance.getEntriesByName("perf-ready").length > 0, undefined, { timeout });
  const elapsed = await page.evaluate(() => performance.getEntriesByName("perf-ready")[0]!.startTime);
  return { page, elapsed };
}
