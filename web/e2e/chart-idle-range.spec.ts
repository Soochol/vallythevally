import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { JumpBarsPage } from "../src/api/generated/JumpBarsPage";
import type { Period } from "../src/api/generated/Period";
import { defaultChartSettings } from "../src/chart/settings";
import { installChartProbe } from "./chart-probe";
import { openAdd } from "./indicator-ui";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, openChart, pollSaved, SEARCH_BUTTON_TITLE, test, withFirstChart, type Scenario } from "./harness";

type Idle = { period: Extract<Period, "1m" | "D">; visibleBars: number | null; open: "layout" | "pick"; sessionEnd?: number };
type LiveFrame = { bar: Bar; type?: "bar" | "confirmed" };
type Context = { page: Page; scenario: Scenario; step: number; last: Bar; idle: Idle; symbol: string };
type Stimulus = { stepMs: number; newBars: boolean; frames: (ctx: Context) => LiveFrame[] };

const SYMBOL = "005930";
const PICKED = { code: "086520", query: "ㅇㅋㅍㄹ" };
const TICK_STEP_MS = 5_000;
const MINUTE_STEP_MS = 60_000;
const MINUTE = 60;
const IDLE_STEPS = 30;
const MOVE_STEP = 8;
const LATE_MOVE_STEP = 26;
const DAY = 86_400;
const OPEN = Date.parse("2026-11-02T09:00:00+09:00") / 1000;
const NOW = Date.parse("2026-11-09T10:00:00+09:00") / 1000;
const LATE_MORNING = Date.parse("2026-11-09T11:00:00+09:00") / 1000;
const PRICE_BELOW = 995_000;
const PRICE_ABOVE = 1_006_000;

function history(period: Idle["period"], sessionEnd: number): Bar[] {
  const bars: Bar[] = [];
  const price = (i: number) => PRICE_BELOW + ((i * 37) % 400);
  const push = (t: number) => {
    const i = bars.length;
    bars.push({ t, o: price(i), h: price(i) + 300, l: price(i) - 300, c: price(i + 1), v: 1000 + (i % 7) * 100 });
  };
  if (period === "1m") {
    for (let day = 0; day < 8; day++) {
      const base = OPEN + day * DAY;
      const minutes = base + 390 * 60 > sessionEnd ? (sessionEnd - base) / 60 + 1 : 390;
      for (let minute = 0; minute < minutes; minute++) push(base + minute * 60);
    }
  } else {
    for (let day = 0; day < 700; day++) {
      const t = Date.parse("2026-11-09T00:00:00+09:00") / 1000 - (699 - day) * DAY;
      const weekday = new Date((t + 9 * 3600) * 1000).getUTCDay();
      if (weekday !== 0 && weekday !== 6) push(t);
    }
  }
  return bars;
}

function pageBefore(all: Bar[], url: URL, before: number | null) {
  const limit = Number(url.searchParams.get("limit") ?? 500);
  const end = before === null ? all.length : all.findIndex((b) => b.t >= before);
  const start = Math.max(0, end - limit);
  const bars = all.slice(start, end);
  return { bars, nextBefore: start > 0 ? bars[0]!.t : null };
}

function serve(scenario: Scenario, all: Bar[], period: string) {
  scenario.on((url) => url.pathname === "/api/bars", (request) => {
    const url = new URL(request.url());
    const before = url.searchParams.get("before");
    const body: BarsPage = { symbol: url.searchParams.get("symbol")!, venue: null, period: period as never, ...pageBefore(all, url, before === null ? null : Number(before)), current: null, seq: null };
    return { body };
  });
  scenario.on((url) => url.pathname === "/api/bars/jump", (request) => {
    const url = new URL(request.url());
    const date = url.searchParams.get("date")!;
    const before = Number(url.searchParams.get("before") ?? Date.parse(date + "T00:00:00+09:00") / 1000 + DAY);
    const body: JumpBarsPage = { symbol: url.searchParams.get("symbol")!, venue: null, period: period as never, date, ...pageBefore(all, url, before), unadjustedDays: [] };
    return { body };
  });
}

const viewOf = (page: Page) => page.evaluate(() => {
  const scale = window.chartProbe.chart.timeScale();
  const range = scale.getVisibleLogicalRange()!;
  const bars = (window.chartProbe.main as unknown as { data(): { time: number }[] }).data();
  return { range, width: scale.width(), spacing: scale.options().barSpacing, series: bars.length, firstVisible: bars[Math.max(0, Math.ceil(range.from))]?.time ?? null, rightOffset: range.to - (bars.length - 1) };
});

type View = Awaited<ReturnType<typeof viewOf>>;
const windowOf = (view: View) => ({ span: Number((view.range.to - view.range.from).toFixed(3)), rightOffset: Number(view.rightOffset.toFixed(3)) });
const barsOnScreen = (view: View) => ({ firstVisible: view.firstVisible, ...windowOf(view) });

async function settled(page: Page) {
  await page.evaluate(async () => {
    let previous = "";
    let equal = 0;
    for (let i = 0; i < 120 && equal < 4; i++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const scale = window.chartProbe.chart.timeScale();
      const key = JSON.stringify([scale.getVisibleLogicalRange(), scale.options().barSpacing, scale.width()]);
      equal = key === previous ? equal + 1 : 0;
      previous = key;
    }
  });
}

async function openIdle(page: Page, scenario: Scenario, idle: Idle): Promise<string> {
  await page.clock.install({ time: scenario.now });
  await page.addInitScript(installChartProbe);
  serve(scenario, history(idle.period, idle.sessionEnd ?? NOW), idle.period);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: SYMBOL, venue: "combined", period: idle.period, chartSettings: { ...defaultChartSettings(idle.period), visibleBars: idle.visibleBars } }) });
  await openChart(page, "/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  let symbol = SYMBOL;
  if (idle.open === "pick") {
    await page.getByTitle(SEARCH_BUTTON_TITLE).click();
    const dialog = page.getByRole("dialog", { name: "종목 검색" });
    await dialog.getByRole("combobox", { name: "종목 검색" }).fill(PICKED.query);
    const option = dialog.getByRole("option").filter({ hasText: PICKED.code });
    await expect(option).toHaveAttribute("aria-disabled", "false");
    const firstPage = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/bars" && url.searchParams.get("symbol") === PICKED.code && !url.searchParams.has("before");
    });
    await option.click();
    await firstPage;
    await expect(cell(page)).toHaveAttribute("aria-label", /에코프로/);
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    symbol = PICKED.code;
  }
  await pollSaved(() => scenario.live.subscriptions().some((s) => s.symbol === symbol)).toBe(true);
  await settled(page);
  return symbol;
}

const tick = (last: Bar, step: number, close = last.c): Bar => ({ t: last.t, o: close, h: close + 100, l: close - 100, c: close + (step % 3) * 10, v: last.v + 1 });
const risen = (last: Bar, step: number): Bar => tick(last, step, step < MOVE_STEP ? PRICE_BELOW : PRICE_ABOVE);
const nextMinute = (last: Bar, step: number, close: number): LiveFrame[] => [{ bar: last, type: "confirmed" }, { bar: { ...tick(last, step, close), t: last.t + MINUTE } }];
const viUpdate = (scenario: Scenario, symbol: string, last: Bar) => scenario.live.emit({ type: "vi_update", state: { symbol, market: "krx", active: true, direction: null, triggerPrice: last.c, base: last.c, triggeredAt: last.t, releasedAt: null } });

const STIMULI: Record<string, Stimulus> = {
  "ticks": { stepMs: TICK_STEP_MS, newBars: false, frames: ({ last, step }) => [{ bar: tick(last, step) }] },
  "price rises": { stepMs: TICK_STEP_MS, newBars: false, frames: ({ last, step }) => [{ bar: risen(last, step) }] },
  "price rises, VI arrives": {
    stepMs: TICK_STEP_MS,
    newBars: false,
    frames: ({ last, step, scenario, symbol }) => {
      if (step === MOVE_STEP + 4) viUpdate(scenario, symbol, last);
      return [{ bar: risen(last, step) }];
    },
  },
  "next minute bar": { stepMs: TICK_STEP_MS, newBars: true, frames: ({ last, step }) => (step % 12 === 11 ? nextMinute(last, step, last.c) : [{ bar: tick(last, step) }]) },
  "thirty minute bars, price rises, VI arrives": {
    stepMs: MINUTE_STEP_MS,
    newBars: true,
    frames: ({ last, step, scenario, symbol }) => {
      if (step === IDLE_STEPS - 1) viUpdate(scenario, symbol, last);
      return nextMinute(last, step, step < LATE_MOVE_STEP ? PRICE_BELOW : PRICE_ABOVE);
    },
  },
};

async function idleFor(ctx: Omit<Context, "step" | "last">, stimulus: Stimulus) {
  const chart = chartOf(cell(ctx.page));
  for (let step = 0; step < IDLE_STEPS; step++) {
    await ctx.page.clock.fastForward(stimulus.stepMs);
    const last: Bar = { t: Number(await chart.getAttribute("data-last-bar-t")), o: 0, h: 0, l: 0, c: Number(await chart.getAttribute("data-last-close")), v: 0 };
    for (const frame of stimulus.frames({ ...ctx, step, last })) ctx.scenario.live.bar(ctx.symbol, frame.bar, frame.type);
  }
  await settled(ctx.page);
}

const MINUTE_AUTO: Idle = { period: "1m", visibleBars: null, open: "pick" };
const CASES: readonly { idle: Idle; stimulus: keyof typeof STIMULI }[] = [
  { idle: MINUTE_AUTO, stimulus: "price rises, VI arrives" },
  { idle: { ...MINUTE_AUTO, visibleBars: 480 }, stimulus: "price rises, VI arrives" },
  { idle: { ...MINUTE_AUTO, open: "layout" }, stimulus: "price rises" },
  { idle: { ...MINUTE_AUTO, open: "layout", visibleBars: 480 }, stimulus: "price rises" },
  { idle: MINUTE_AUTO, stimulus: "next minute bar" },
  { idle: { ...MINUTE_AUTO, sessionEnd: LATE_MORNING }, stimulus: "thirty minute bars, price rises, VI arrives" },
  { idle: { ...MINUTE_AUTO, visibleBars: 120 }, stimulus: "price rises" },
  { idle: { period: "D", visibleBars: null, open: "pick" }, stimulus: "ticks" },
];

for (const { idle, stimulus: name } of CASES) {
  const stimulus = STIMULI[name]!;
  test("idle " + idle.open + " " + idle.period + " " + (idle.visibleBars ?? "auto") + ": " + name, async ({ page, scenario }) => {
    const symbol = await openIdle(page, scenario, idle);
    const before = await viewOf(page);
    await idleFor({ page, scenario, idle, symbol }, stimulus);
    const after = await viewOf(page);
    const shown = stimulus.newBars ? windowOf : barsOnScreen;
    expect(shown(after)).toEqual(shown(before));
  });
}

const PAST_DATE = "2026-11-05";
const LONGER_PRICE_SCALE = 1000;

test("idle jump 1m auto: longer price labels keep the axis width, VI arrives", async ({ page, scenario }) => {
  const symbol = await openIdle(page, scenario, { ...MINUTE_AUTO, open: "layout" });
  const frame = page.locator(".dock-group, .window-frame").filter({ has: cell(page) });
  await frame.locator("[data-jump-cal-trigger]").click();
  await page.getByRole("dialog", { name: "과거 날짜 선택", exact: true }).locator(`[data-date="${PAST_DATE}"]`).click();
  await expect(frame.locator("[data-jump-chip]")).toContainText(PAST_DATE);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.mouse.move(2, 2);
  await settled(page);
  const before = await viewOf(page);

  await page.evaluate((scale) => {
    window.chartProbe.main.applyOptions({ priceFormat: { type: "custom", minMove: 1, formatter: (price: number) => (Math.round(price) * scale).toLocaleString("ko-KR") } });
  }, LONGER_PRICE_SCALE);
  await page.clock.fastForward(TICK_STEP_MS);
  await settled(page);
  const chart = chartOf(cell(page));
  viUpdate(scenario, symbol, { t: Number(await chart.getAttribute("data-last-bar-t")), o: 0, h: 0, l: 0, c: Number(await chart.getAttribute("data-last-close")), v: 0 });
  await page.clock.fastForward(TICK_STEP_MS);
  await settled(page);

  const after = await viewOf(page);
  expect(after.width).toBe(before.width);
  expect(barsOnScreen(after)).toEqual(barsOnScreen(before));
});

const ichimokuRow = (page: Page) => page.locator("[data-indicator-row]").filter({ hasText: "일목균형표" });

async function toggleIchimoku(page: Page) {
  const dialog = await openAdd(page);
  await dialog.getByRole("combobox", { name: "지표·비교 찾기" }).fill("일목균형표");
  await dialog.getByRole("option", { name: "일목균형표", exact: true }).click();
  await page.keyboard.press("Escape");
}

async function addIchimoku(page: Page) {
  await toggleIchimoku(page);
  await expect(ichimokuRow(page)).toBeVisible();
}

async function removeIchimoku(page: Page) {
  await toggleIchimoku(page);
  await expect(ichimokuRow(page)).toHaveCount(0);
}

const SETTING_CHANGES: Record<string, (page: Page) => Promise<void>> = {
  "ichimoku added": addIchimoku,
  "ichimoku added, then removed": async (page) => {
    await addIchimoku(page);
    await settled(page);
    await removeIchimoku(page);
  },
};

for (const [change, apply] of Object.entries(SETTING_CHANGES)) {
  test("idle pick 1m auto: " + change + " after the first fit, then price rises, VI arrives", async ({ page, scenario }) => {
    const symbol = await openIdle(page, scenario, MINUTE_AUTO);
    const opened = await viewOf(page);
    await apply(page);
    await settled(page);
    expect(barsOnScreen(await viewOf(page))).toEqual(barsOnScreen(opened));
    await idleFor({ page, scenario, idle: MINUTE_AUTO, symbol }, STIMULI["price rises, VI arrives"]!);
    expect(barsOnScreen(await viewOf(page))).toEqual(barsOnScreen(opened));
  });
}
