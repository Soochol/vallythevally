import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { JumpBarsPage } from "../src/api/generated/JumpBarsPage";
import type { Period } from "../src/api/generated/Period";
import { defaultChartSettings } from "../src/chart/settings";
import type { StreamRef } from "../src/feed/protocol";
import { installChartProbe } from "./chart-probe";
import { FakeFeedHub, setVisible, showFeedHubMeta } from "./fixtures/feed-hub";
import { maintenanceReply } from "./fixtures/kiwoom-outage";
import { openAdd } from "./indicator-ui";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, openChart, pollSaved, SEARCH_BUTTON_TITLE, test, withFirstChart, type Scenario } from "./harness";
import { PHONE } from "./phone";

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

type Outage = { failing: "none" | "latest" | "older" };
type Serving = { bars?: Bar[]; outage?: Outage; subscribed?: () => boolean };

function serve(scenario: Scenario, all: Bar[], period: string, outage: Outage = { failing: "none" }) {
  scenario.on((url) => url.pathname === "/api/bars", (request) => {
    const url = new URL(request.url());
    const before = url.searchParams.get("before");
    if (outage.failing === (before === null ? "latest" : "older")) return maintenanceReply(null);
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

async function openIdle(page: Page, scenario: Scenario, idle: Idle, { bars = history(idle.period, idle.sessionEnd ?? NOW), outage, subscribed }: Serving = {}): Promise<string> {
  await page.clock.install({ time: scenario.now });
  await page.addInitScript(installChartProbe);
  serve(scenario, bars, idle.period, outage);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: SYMBOL, venue: "combined", period: idle.period, chartSettings: { ...defaultChartSettings(idle.period), visibleBars: idle.visibleBars } }) });
  await openChart(page, "/chart");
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
  await pollSaved(subscribed ?? (() => scenario.live.subscriptions().some((s) => s.symbol === symbol))).toBe(true);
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

async function clickIchimoku(page: Page) {
  const dialog = await openAdd(page);
  await dialog.getByRole("combobox", { name: "지표·비교 찾기" }).fill("일목균형표");
  await dialog.getByRole("option", { name: "일목균형표", exact: true }).click();
  await page.keyboard.press("Escape");
}

async function addIchimoku(page: Page) {
  await clickIchimoku(page);
  await expect(ichimokuRow(page)).toBeVisible();
}

async function removeIchimoku(page: Page) {
  await ichimokuRow(page).hover();
  await ichimokuRow(page).getByRole("button", { name: /지우기$/ }).click();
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

type Placement = { from: number; to: number };

const PLACEMENTS: Record<string, (view: View) => Placement> = {
  "moved to the past": ({ range }) => ({ from: range.from - 60, to: range.to - 60 }),
  "zoomed in on the past": ({ series }) => ({ from: series - 200, to: series - 150 }),
  "zoomed in at the latest bar": ({ series, rightOffset }) => ({ from: series - 60, to: series - 1 + rightOffset }),
  "moved before the latest page": ({ range, series }) => ({ from: range.from - series, to: range.to - series }),
};

const latestPage = (page: Page, symbol: string) => page.waitForResponse((response) => {
  const url = new URL(response.url());
  return url.pathname === "/api/bars" && url.searchParams.get("symbol") === symbol && !url.searchParams.has("before") && url.searchParams.get("limit") !== "1";
});

function signalReload(scenario: Scenario, symbol: string) {
  const subscription = scenario.live.subscriptions().find((s) => s.symbol === symbol)!;
  scenario.live.emit({ type: "reload", sub: subscription.sub, seq: 1_000_000, reason: "gap_filled", from: null });
}

async function place(page: Page, rangeOf: (view: View) => Placement): Promise<View> {
  const opened = await viewOf(page);
  await page.evaluate((range) => window.chartProbe.chart.timeScale().setVisibleLogicalRange(range), rangeOf(opened));
  await page.clock.fastForward(TICK_STEP_MS);
  await settled(page);
  const placed = await viewOf(page);
  expect(barsOnScreen(placed)).not.toEqual(barsOnScreen(opened));
  return placed;
}

async function reloadBars(page: Page, scenario: Scenario, symbol: string) {
  const latest = latestPage(page, symbol);
  signalReload(scenario, symbol);
  await latest;
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.clock.fastForward(TICK_STEP_MS);
  await settled(page);
}

for (const [placement, rangeOf] of Object.entries(PLACEMENTS)) {
  test("bars reload after the user " + placement + " keeps the visible range", async ({ page, scenario }) => {
    const symbol = await openIdle(page, scenario, { ...MINUTE_AUTO, open: "layout" });
    const placed = await place(page, rangeOf);
    await reloadBars(page, scenario, symbol);
    expect(barsOnScreen(await viewOf(page))).toEqual(barsOnScreen(placed));
  });
}

const MISSED_MINUTES = 10;

for (const [placement, rangeOf] of Object.entries({ "left the first fit alone": null, "zoomed in at the latest bar": PLACEMENTS["zoomed in at the latest bar"]! })) {
  test("bars reload with missed minutes after the user " + placement + " follows the latest bar", async ({ page, scenario }) => {
    const bars = history("1m", NOW);
    const symbol = await openIdle(page, scenario, { ...MINUTE_AUTO, open: "layout" }, { bars });
    if (rangeOf !== null) await page.evaluate((range) => window.chartProbe.chart.timeScale().setVisibleLogicalRange(range), rangeOf(await viewOf(page)));
    await page.clock.fastForward(TICK_STEP_MS);
    await settled(page);
    const placed = await viewOf(page);
    const last = bars.at(-1)!;
    for (let minute = 1; minute <= MISSED_MINUTES; minute++) bars.push({ ...last, t: last.t + minute * MINUTE });
    await reloadBars(page, scenario, symbol);
    await expect(chartOf(cell(page))).toHaveAttribute("data-last-bar-t", String(last.t + MISSED_MINUTES * MINUTE));
    expect(windowOf(await viewOf(page))).toEqual(windowOf(placed));
  });
}

const FAILURES: readonly { failing: "latest" | "older"; placement: string }[] = [
  { failing: "latest", placement: "moved to the past" },
  { failing: "older", placement: "moved before the latest page" },
];

for (const { failing, placement } of FAILURES) {
  test("bars reload that fails on the " + failing + " page and is retried keeps the visible range", async ({ page, scenario }) => {
    const outage: Outage = { failing: "none" };
    const symbol = await openIdle(page, scenario, { ...MINUTE_AUTO, open: "layout" }, { outage });
    const placed = await place(page, PLACEMENTS[placement]!);
    outage.failing = failing;
    signalReload(scenario, symbol);
    const kept = cell(page).getByTestId("cell-kept-bars");
    await expect(kept).toBeVisible();
    await settled(page);
    expect(barsOnScreen(await viewOf(page))).toEqual(barsOnScreen(placed));

    outage.failing = "none";
    await kept.getByRole("button", { name: "다시 시도" }).click();
    await expect(kept).toHaveCount(0);
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await settled(page);
    expect(barsOnScreen(await viewOf(page))).toEqual(barsOnScreen(placed));
  });
}

const hubTest = test.extend<{ hub: FakeFeedHub }>({
  hub: async ({ context }, use) => {
    const hub = await FakeFeedHub.start();
    await showFeedHubMeta(context, hub.url);
    await hub.routeApi(context);
    await use(hub);
    await hub.close();
  },
});

const HUB_BARS: StreamRef = { channel: "bars", venue: "combined", symbol: SYMBOL };
const HIDDEN_MS = 50_000;

async function openHubChart(page: Page, scenario: Scenario, hub: FakeFeedHub, period: "1m" | "D") {
  const sent = (type: "subscribe" | "unsubscribe") => hub.messages().filter((m) => m.type === type && m.channel === "bars" && m.symbol === SYMBOL).length;
  await openIdle(page, scenario, { period, visibleBars: null, open: "layout" }, { subscribed: () => sent("subscribe") > 0 });
  const chart = chartOf(cell(page));
  const pushClose = (close: number) => hub.push(HUB_BARS, { channel: "bars", data: { coveredFromMs: (NOW - MINUTE) * 1000, bars: [{ startMs: NOW * 1000, open: close, high: close, low: close, close, volume: 1 }] } });
  pushClose(995_100);
  await expect(chart).toHaveAttribute("data-last-close", "995100");
  const placed = await place(page, PLACEMENTS["moved to the past"]!);
  return { sent, chart, pushClose, placed };
}

for (const period of ["1m", "D"] as const) {
  hubTest("tab hidden and shown keeps its " + period + " bars subscribed and the visible range", async ({ page, scenario, hub }) => {
    const { sent, chart, pushClose, placed } = await openHubChart(page, scenario, hub, period);

    await setVisible(page, false);
    await page.clock.fastForward(HIDDEN_MS);
    pushClose(995_200);
    await setVisible(page, true);
    await expect(chart).toHaveAttribute("data-last-close", "995200");
    expect(sent("subscribe")).toBe(1);
    expect(sent("unsubscribe")).toBe(0);
    await page.clock.fastForward(TICK_STEP_MS);
    await settled(page);
    expect(barsOnScreen(await viewOf(page))).toEqual(barsOnScreen(placed));
  });

  hubTest("tab hidden while the hub connection drops its " + period + " bars, then shown, keeps the visible range", async ({ page, scenario, hub }) => {
    const { chart, pushClose, placed } = await openHubChart(page, scenario, hub, period);

    await setVisible(page, false);
    await page.clock.fastForward(HIDDEN_MS);
    const latest = latestPage(page, SYMBOL);
    hub.epoch += 1;
    for (const connection of hub.open()) connection.close(1012, "restart");
    pushClose(995_200);
    await setVisible(page, true);
    await latest;
    await expect(chart).toHaveAttribute("data-last-close", "995200");
    await page.clock.fastForward(TICK_STEP_MS);
    await settled(page);
    expect(barsOnScreen(await viewOf(page))).toEqual(barsOnScreen(placed));
  });
}

test.describe("phone", () => {
  test.use({ ...PHONE });

  test("phone chart hidden and resumed keeps the visible range", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    await page.addInitScript(installChartProbe);
    serve(scenario, history("D", NOW), "D");
    await openChart(page, "/?screen=stock&code=" + SYMBOL);
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await settled(page);
    const placed = await place(page, PLACEMENTS["moved to the past"]!);
    const live = page.locator('[data-phone-live="true"]').filter({ has: cell(page) });
    await setVisible(page, false);
    await page.clock.fastForward(HIDDEN_MS);
    await expect(live).toHaveCount(0);
    const latest = latestPage(page, SYMBOL);
    await setVisible(page, true);
    await latest;
    await expect(live).toHaveCount(1);
    await page.clock.fastForward(TICK_STEP_MS);
    await settled(page);
    expect(barsOnScreen(await viewOf(page))).toEqual(barsOnScreen(placed));
  });
});
