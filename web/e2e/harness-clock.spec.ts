import type { Page } from "@playwright/test";
import { expect, fixedWait, installPausedClock, pauseClock, test } from "./harness";

test.use({ clockStart: "20261109100000" });

const BUSY_MS = 1_500;
const BLANK_PAGE = "data:text/html,<title>clock</title>";

const wallMs = (page: Page) => page.evaluate(() => Date.now());
const wallAheadOfTicks = () => Date.now() - performance.now();
const busy = (page: Page) => fixedWait(page, BUSY_MS, "바쁜 PC에서 시계를 멈추는 두 호출 사이에 흐르는 시간을 흉내 낸다");

async function expectStopped(page: Page) {
  const stopped = await wallMs(page);
  await busy(page);
  expect(await wallMs(page)).toBe(stopped);
  await page.clock.runFor(1_000);
  expect(await wallMs(page)).toBe(stopped + 1_000);
}

test("시각을 읽고 멈추기까지 오래 걸려도 흐르던 시계가 멈추고 벽시계와 performance.now의 차이가 그대로다", async ({ page, scenario }) => {
  await page.clock.install({ time: scenario.now });
  await page.goto(BLANK_PAGE);
  const evaluate = page.evaluate.bind(page);
  page.evaluate = (async (...args: Parameters<typeof evaluate>) => {
    const result = await evaluate(...args);
    await busy(page);
    return result;
  }) as typeof page.evaluate;
  const before = await evaluate(wallAheadOfTicks);
  await pauseClock(page);
  page.evaluate = evaluate;
  expect(Math.abs(await page.evaluate(wallAheadOfTicks) - before)).toBeLessThanOrEqual(1);
  await expectStopped(page);
});

test("화면을 열기 전 시계를 정하고 멈추기까지 오래 걸려도 정한 시각에 멈춘 채 열린다", async ({ page, scenario }) => {
  for (const method of ["install", "setFixedTime"] as const) {
    const set = page.clock[method].bind(page.clock) as (value: never) => Promise<void>;
    page.clock[method] = async (value: unknown) => {
      await set(value as never);
      await busy(page);
    };
  }
  await installPausedClock(page, scenario.now);
  await page.goto(BLANK_PAGE);
  expect(await wallMs(page)).toBe(scenario.now);
  await expectStopped(page);
});
