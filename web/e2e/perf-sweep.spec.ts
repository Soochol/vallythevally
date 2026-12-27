import type { BrowserContext, Page, TestType } from "@playwright/test";
import { expect, type Scenario, test as plainTest } from "./harness";
import { test as orderTest } from "./order-window";
import { alternate, ARM_DIRS, mainThreadMs, openUntilDrawn, report } from "./perf-arms";
import screens from "./perf-screens.json" with { type: "json" };
import { SCENES, type ScreenId, type SweepScene } from "./perf-sweep-scenes";
import { PHONE } from "./phone";
import { CLOCK } from "./ui-audit-data";

const OPEN_ROUNDS = 7;
const SCROLL_ROUNDS = 10;
const WARMUP_ROUNDS = 2;
const STEPS_ONE_WAY = 3;
const TURNS = 4;
const WHEEL_PX = 120;
const MIN_WHEEL_PX = 40;
const DRAWN_TIMEOUT_MS = 15_000;
const DESKTOP = { viewport: { width: 1440, height: 900 } } as const;

interface Fixtures { readonly page: Page; readonly context: BrowserContext; readonly scenario: Scenario }
type SweepTest = TestType<Fixtures & { clockStart: string | null }, object>;

async function prepared({ page, context, scenario }: Fixtures, scene: SweepScene): Promise<void> {
  await page.close();
  await scene.prepare(scenario, context);
}

function reportClean(scenario: Scenario, id: string, costs: number[][]): void {
  expect(scenario.recordedFailures(), "합성 자료에 없는 요청").toEqual([]);
  report(id, costs);
}

async function openOnce(context: BrowserContext, directory: string, scene: SweepScene): Promise<number> {
  const { page, elapsed } = await openUntilDrawn(context, directory, scene, DRAWN_TIMEOUT_MS);
  await page.close();
  return elapsed;
}

async function openScroller(context: BrowserContext, directory: string, scene: SweepScene, selector: string): Promise<() => Promise<number>> {
  const { page } = await openUntilDrawn(context, directory, scene, DRAWN_TIMEOUT_MS);
  const scroller = page.locator(selector).first();
  const readRoom = () => scroller.evaluate((element) => element.scrollHeight - element.clientHeight);
  await expect.poll(readRoom, `${selector}에 스크롤할 자료가 모자란다`).toBeGreaterThanOrEqual(STEPS_ONE_WAY * MIN_WHEEL_PX);
  const room = await readRoom();
  const top = await scroller.evaluate((element) => element.scrollTop);
  const wheel = Math.min(WHEEL_PX, Math.floor(room / STEPS_ONE_WAY));
  const first = top + wheel * STEPS_ONE_WAY <= room ? 1 : -1;
  const box = (await scroller.boundingBox())!;
  const session = await context.newCDPSession(page);
  await session.send("Performance.enable");
  const scrollOnce = async (direction: number) => {
    const ended = await scroller.evaluateHandle((element) => ({ done: new Promise<void>((resolve) => element.addEventListener("scrollend", () => requestAnimationFrame(() => resolve()), { once: true })) }));
    await page.mouse.wheel(0, direction * wheel);
    await ended.evaluate(({ done }) => done);
  };
  return async () => {
    await page.bringToFront();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const before = await mainThreadMs(session);
    for (let turn = 0; turn < TURNS; turn++) for (let step = 0; step < STEPS_ONE_WAY; step++) await scrollOnce(turn % 2 === 0 ? first : -first);
    const after = await mainThreadMs(session);
    return (after.task - before.task) / (TURNS * STEPS_ONE_WAY);
  };
}

for (const id of Object.keys(SCENES) as ScreenId[]) {
  const scene: SweepScene = SCENES[id];
  const test = (scene.rig === "order" ? orderTest : plainTest) as unknown as SweepTest;

  test.describe(() => {
    test.use({ ...("phone" in screens.screens[id] ? PHONE : DESKTOP), clockStart: scene.clockStart ?? CLOCK });

    test(`sweep-screen-${id}-open 자료가 그려질 때까지의 시간 @measure`, async ({ page, context, scenario }) => {
      await prepared({ page, context, scenario }, scene);
      const costs = await alternate(ARM_DIRS.map((directory) => () => openOnce(context, directory, scene)), OPEN_ROUNDS, 1);
      reportClean(scenario, `sweep-screen-${id}-open`, costs);
    });

    const { scroll } = scene;
    if (scroll === undefined) return;
    test(`sweep-screen-${id}-scroll 스크롤 한 번의 메인 스레드 시간 @measure`, async ({ page, context, scenario }) => {
      await prepared({ page, context, scenario }, scene);
      const arms: (() => Promise<number>)[] = [];
      for (const directory of ARM_DIRS) arms.push(await openScroller(context, directory, scene, scroll));
      reportClean(scenario, `sweep-screen-${id}-scroll`, await alternate(arms, SCROLL_ROUNDS, WARMUP_ROUNDS));
    });
  });
}
