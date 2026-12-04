import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BookReplayMeta } from "../src/api/generated/BookReplayMeta";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { toChartTime } from "../src/chart/time";
import { encodeHogaSpan } from "../src/features/replay-core/hogaDecode";
import { installChartProbe } from "./chart-probe";
import { CONNECTED_KIWOOM, DEFAULT_SYSTEM_SETTINGS } from "./fixtures/scenario";
import { cell, DEFAULT_LAYOUT_ID, expect, type Scenario, test } from "./harness";
import { PHONE_LANDSCAPE } from "./phone";

test.use({ clockStart: "20261126140000", viewport: { width: 1440, height: 900 } });

const CODE = "005930";
const DATE = "20261125";
const MIDNIGHT = Date.parse("2026-11-25T00:00:00+09:00") / 1000;
const M540 = 540 * 60_000;
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: 25 };

const at = (hour: number, minute: number, second = 0) => MIDNIGHT + hour * 3600 + minute * 60 + second;

const BARS_1M: Bar[] = [
  { t: at(9, 0), o: 71_000, h: 71_200, l: 70_900, c: 71_100, v: 900 },
  { t: at(9, 1), o: 71_100, h: 71_400, l: 71_000, c: 71_300, v: 550 },
  { t: at(9, 2), o: 71_300, h: 71_500, l: 71_200, c: 71_400, v: 450 },
  { t: at(9, 3), o: 71_400, h: 71_600, l: 71_300, c: 71_500, v: 500 },
];

const REPLAY_META: BookReplayMeta = {
  symbol: CODE,
  date: DATE,
  coverage: "collected",
  resolution: "tick",
  spanMinutes: 5,
  previousClose: 70_000,
  covered: [[540, 545]],
  gapsMs: [],
  spans: [{ startMinute: 540, bookRows: 2, tradeRows: 2, programRows: 0 }],
  minutes: [
    {
      minute: 540,
      open: 71_000,
      high: 71_200,
      low: 71_000,
      close: 71_200,
      volume: 900,
      cumVol: 900,
      cumVal: 71_000 * 100 + 71_200 * 800,
      cumBuyQty: 900,
      cumSellQty: 0,
      dayOpen: 71_000,
      dayHigh: 71_200,
      dayLow: 71_000,
      totalAsk: 7_600,
      totalBid: 4_200,
      programNetQty: null,
      programNetAmtMillion: null,
      singlePrice: false,
    },
    {
      minute: 541,
      open: 71_200,
      high: 71_400,
      low: 71_100,
      close: 71_300,
      volume: 550,
      cumVol: 1_450,
      cumVal: 71_000 * 100 + 71_200 * 800 + 71_300 * 550,
      cumBuyQty: 1_200,
      cumSellQty: 250,
      dayOpen: 71_000,
      dayHigh: 71_400,
      dayLow: 71_000,
      totalAsk: 7_800,
      totalBid: 4_700,
      programNetQty: null,
      programNetAmtMillion: null,
      singlePrice: false,
    },
    {
      minute: 542,
      open: 71_300,
      high: 71_500,
      low: 71_200,
      close: 71_400,
      volume: 450,
      cumVol: 1_900,
      cumVal: 71_000 * 100 + 71_200 * 800 + 71_300 * 550 + 71_400 * 450,
      cumBuyQty: 1_650,
      cumSellQty: 250,
      dayOpen: 71_000,
      dayHigh: 71_500,
      dayLow: 71_000,
      totalAsk: 7_900,
      totalBid: 4_800,
      programNetQty: null,
      programNetAmtMillion: null,
      singlePrice: false,
    },
  ],
};

const SPAN_540_BYTES = new Uint8Array(
  encodeHogaSpan({
    date: 20261125,
    startMinute: 540,
    lengthMinutes: 5,
    symbol: `${CODE}_AL`,
    streams: [
      {
        kind: "book",
        columns: {
          recv_ms: [M540, M540 + 125_000],
          t_s: [32_400, 32_525],
          ask_px1: [71_100, 71_400],
          ask_px2: [71_200, 71_500],
          ask_px3: [71_300, 71_600],
          ask_px4: [71_400, 71_700],
          bid_px1: [71_000, 71_300],
          bid_px2: [70_900, 71_200],
          bid_px3: [70_800, 71_100],
          bid_px4: [70_700, 71_000],
          ask_qty1: [1_000, 1_200],
          ask_qty2: [1_200, 1_100],
          ask_qty3: [900, 900],
          ask_qty4: [4_500, 4_500],
          bid_qty1: [1_400, 1_700],
          bid_qty2: [1_100, 1_100],
          bid_qty3: [800, 800],
          bid_qty4: [900, 900],
          ask_total: [7_600, 8_100],
          bid_total: [4_200, 5_100],
        },
      },
      {
        kind: "trades",
        columns: {
          recv_ms: [M540 + 15_000, M540 + 130_000],
          t_s: [32_415, 32_530],
          price: [71_000, 71_400],
          qty: [100, 300],
          venue: [1, 1],
        },
      },
    ],
  }),
);

function seedReplayScenario(
  scenario: Scenario,
  options?: { archive?: boolean; mock?: boolean; crowded?: boolean; withGap?: boolean },
) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = options?.crowded
    ? {
      ...SETTINGS,
      indicators: [
        { id: "ma-20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } },
        { id: "ma-60", spec: { kind: "ma", method: "sma", period: 60 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } },
      ],
    }
    : SETTINGS;
  const windows: LayoutWindow[] = options?.crowded
    ? [
      { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings },
      { id: "cell-1", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings: SETTINGS },
    ]
    : [
      { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings },
    ];
  scenario.documents.saveLayout({
    ...layout,
    name: options?.crowded ? "가".repeat(20) : layout.name,
    windows,
    placement: options?.crowded
      ? {
        v: 1,
        dock: null,
        canvas: {
          rects: {
            "cell-0": { x: 0.04, y: 0.04, w: 0.55, h: 0.54 },
            "cell-1": { x: 0.22, y: 0.18, w: 0.55, h: 0.54 },
          },
          order: ["cell-1", "cell-0"],
        },
      }
      : { v: 1, dock: { root: { kind: "group", id: "g-chart", tabs: ["cell-0"], active: "cell-0" }, floats: [] }, canvas: null },
    revision: layout.revision + 1,
  });
  if (options?.crowded) {
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), layoutMode: "canvas" });
  }

  if (options?.mock) {
    scenario.live.kiwoomLink = { ...CONNECTED_KIWOOM, environment: "mock" };
    scenario.reply((url) => url.pathname === "/api/system/settings", {
      body: { ...DEFAULT_SYSTEM_SETTINGS, environment: "mock" },
    });
  }

  const covered: [number, number][] = options?.withGap ? [[540, 545], [550, 555]] : [[540, 545]];
  const meta: BookReplayMeta = {
    ...REPLAY_META,
    covered,
    ...(options?.archive ? { venueScope: "krx_archive" as const } : {}),
  };
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  scenario.reply(`/api/symbols/${CODE}/book-replay/days`, { body: { symbol: CODE, days: [DATE] } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay`, {
    body: {
      symbol: CODE,
      date: DATE,
      coverage: "collected",
      previousClose: 70_000,
      covered,
      books: [],
      trades: [],
      ...(options?.archive ? { venueScope: "krx_archive" as const } : {}),
    },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay/meta` && url.searchParams.get("date") === DATE, {
    body: meta,
  });
  scenario.reply(
    (url) => url.pathname === `/api/symbols/${CODE}/book-replay/span` && url.searchParams.get("date") === DATE && url.searchParams.get("startMinute") === "540",
    { body: SPAN_540_BYTES },
  );
  scenario.reply(
    (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === CODE && url.searchParams.get("period") !== "D" && !url.searchParams.has("before"),
    { body: { symbol: CODE, venue: "combined", period: "1m", bars: BARS_1M, current: null, nextBefore: at(8, 55), seq: null } },
  );
  scenario.reply(
    (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === CODE && url.searchParams.has("before"),
    { body: { symbol: CODE, venue: "combined", period: "1m", bars: [], current: null, nextBefore: at(8, 55), seq: null } },
  );
}

async function hoverCollectedBar(page: Page, unixTime: number) {
  const pos = await page.evaluate((t) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
    if (!probe) throw new Error("차트 프로브가 없습니다");
    const x = probe.chart.timeScale().timeToCoordinate(t);
    const box = probe.chart.chartElement().getBoundingClientRect();
    if (x === null || x < 0 || x > probe.chart.timeScale().width()) throw new Error("봉이 차트 화면 밖입니다");
    return { x: box.x + x, y: box.y + box.height * 0.5 };
  }, toChartTime(unixTime));
  await page.mouse.move(pos.x, pos.y);
  return pos;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(installChartProbe);
});

async function measureMorphGeometry(page: Page) {
  return page.evaluate(() => {
    const morph = document.querySelector<HTMLElement>(".desktop-topbar .replay-morph");
    const play = document.querySelector<HTMLElement>('.desktop-topbar [data-testid="tick-replay-play"]');
    if (!morph || !play) throw new Error("복기 툴바 요소를 찾을 수 없습니다");
    const mr = morph.getBoundingClientRect();
    const pr = play.getBoundingClientRect();
    return {
      morphW: mr.width,
      playX: pr.left,
      runningAnimations: morph.getAnimations().filter((a) => a.playState === "running").length,
    };
  });
}

test("상단 바 호가 복기 버튼이 컴팩트 고정폭 통합 툴바로 모핑하고 검색창 유지·0px 변동·배속 휠·설정 팝오버·Esc 분리·reducedMotion을 지킨다", async ({ page, scenario }) => {
  seedReplayScenario(scenario);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const bar = page.getByRole("toolbar", { name: "차트 도구 막대" });
  const slot = bar.locator(".topbar-search-slot");
  const replay = slot.getByRole("button", { name: "호가 복기", exact: true });
  const morphToolbar = slot.getByRole("toolbar", { name: "호가 복기 툴바" });
  const search = slot.locator(".shell-search");
  const clock = slot.getByTestId("topbar-clock");

  await expect(replay).toBeVisible();
  await expect(replay).toHaveText("호가 복기");
  await expect(replay).toHaveAttribute("title", "호가 복기");
  await expect(replay).toHaveAttribute("aria-pressed", "false");
  await expect(morphToolbar).toHaveCount(0);

  const replayBox = (await replay.boundingBox())!;
  const searchBox = (await search.boundingBox())!;
  expect(replayBox.x + replayBox.width).toBeLessThanOrEqual(searchBox.x);
  expect(searchBox.x - (replayBox.x + replayBox.width)).toBeLessThanOrEqual(16);
  expect(Math.abs((replayBox.y + replayBox.height / 2) - (searchBox.y + searchBox.height / 2))).toBeLessThanOrEqual(2);

  const idleStyle = await replay.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      animationName: cs.animationName,
      borderTopWidth: cs.borderTopWidth,
      borderBottomWidth: cs.borderBottomWidth,
      borderTopColor: cs.borderTopColor,
    };
  });
  expect(idleStyle.animationName).toBe("none");
  expect(idleStyle.borderTopWidth).toBe("1px");
  expect(idleStyle.borderBottomWidth).toBe("1px");
  expect(idleStyle.borderTopColor).not.toBe("rgba(0, 0, 0, 0)");

  await replay.click();
  await expect(morphToolbar).toBeVisible();
  await expect(morphToolbar).toHaveAttribute("data-mode", "explore");
  await expect(morphToolbar).toBeFocused();
  await expect(clock).toBeHidden();
  await expect.poll(() => clock.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
  await expect(search).toBeVisible();
  await expect.poll(() => search.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(140);
  await expect.poll(async () => (await measureMorphGeometry(page)).runningAnimations).toBe(0);

  const baseline = await measureMorphGeometry(page);
  expect(Math.round(baseline.morphW)).toBe(400);
  const assertZeroDelta = async (label: string) => {
    const now = await measureMorphGeometry(page);
    expect(Math.abs(now.morphW - baseline.morphW), `${label}: morphW`).toBeLessThan(0.5);
    expect(Math.abs(now.playX - baseline.playX), `${label}: playX`).toBeLessThan(0.5);
  };

  await expect(morphToolbar.getByTestId("replay-mode-explore")).toBeVisible();
  await expect(morphToolbar.getByTestId("tick-replay-play")).toBeDisabled();
  await expect(morphToolbar.getByTestId("tick-replay-step-prev")).toBeVisible();
  await expect(morphToolbar.getByTestId("tick-replay-step-prev")).toBeDisabled();
  await expect(morphToolbar.getByTestId("tick-replay-step-next")).toBeVisible();
  await expect(morphToolbar.getByTestId("tick-replay-step-next")).toBeDisabled();
  await expect(morphToolbar.getByTestId("explore-replay-guide")).toHaveText("차트 시점 가리키기");
  await expect(morphToolbar.getByTestId("tick-replay-clock")).toHaveText("--:--:--");
  await expect(morphToolbar.getByTestId("tick-replay-session")).toHaveText("탐색");
  await expect(morphToolbar.getByTestId("tick-replay-speed-trigger")).toBeVisible();
  await expect(morphToolbar.getByTestId("tick-replay-option-dot")).toHaveCount(0);

  await page.keyboard.press("Space");
  await expect(morphToolbar).toHaveAttribute("data-mode", "explore");
  await expect(replay).toHaveCount(0);

  await search.click();
  const searchDialog = page.getByRole("dialog", { name: "종목 검색" });
  await expect(searchDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(searchDialog).toBeHidden();
  await expect(morphToolbar).toHaveAttribute("data-mode", "explore");
  await morphToolbar.focus();

  await hoverCollectedBar(page, at(9, 2));
  await expect(morphToolbar.getByTestId("tick-replay-play")).toBeEnabled();
  await expect(morphToolbar.getByTestId("explore-replay-ready")).toHaveText("Space · 틱 재생");
  await expect(morphToolbar.getByTestId("tick-replay-clock")).toHaveText("09:02:00.000");
  await expect(morphToolbar.getByTestId("tick-replay-session")).toHaveText("선택됨");
  await assertZeroDelta("explore picked");

  await page.keyboard.press("Space");
  await expect(morphToolbar).toHaveAttribute("data-mode", "tick");
  await expect(morphToolbar).toBeFocused();
  await expect(morphToolbar.getByTestId("tick-replay-buffering")).toHaveCount(0);
  await expect(morphToolbar.getByTestId("tick-replay-play")).toBeVisible();
  await expect(morphToolbar.getByTestId("tick-replay-clock")).toBeVisible();
  await expect(morphToolbar.getByRole("slider", { name: "재생 시각 스크러버" })).toBeVisible();
  await expect(morphToolbar.getByTestId("tick-replay-speed-trigger")).toBeVisible();
  await expect(search).toBeVisible();
  await expect.poll(() => search.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(140);
  await expect(clock).toBeHidden();
  await assertZeroDelta("tick playing");

  await page.keyboard.press("Space");
  await expect(morphToolbar.getByTestId("tick-replay-play")).toHaveAttribute("data-playing", "false");
  await assertZeroDelta("tick paused");

  const trigger = morphToolbar.getByTestId("tick-replay-speed-trigger");
  const triggerBox = (await trigger.boundingBox())!;
  await page.mouse.move(triggerBox.x + triggerBox.width / 2, triggerBox.y + triggerBox.height / 2);
  await page.mouse.wheel(0, -100);
  await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("2x");
  await page.mouse.wheel(0, 100);
  await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("1x");
  await assertZeroDelta("wheel speed step");

  await trigger.click();
  const popover = page.getByTestId("tick-replay-settings-popover");
  await expect(popover).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");

  await popover.getByRole("button", { name: "10x", exact: true }).click();
  await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("10x");
  await popover.getByTestId("tick-replay-skip-idle").click();
  await expect(popover.getByTestId("tick-replay-skip-idle")).toHaveAttribute("aria-pressed", "true");
  await expect(morphToolbar.getByTestId("tick-replay-option-dot")).toBeVisible();
  await assertZeroDelta("skip idle on");

  await popover.getByTestId("tick-replay-mode-switch").getByRole("radio", { name: "틱 기준", exact: true }).click();
  await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("5틱/s");
  await expect(morphToolbar.getByTestId("tick-replay-option-dot")).toHaveCount(0);
  await popover.getByRole("button", { name: "15틱/s", exact: true }).click();
  await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("15틱/s");
  await popover.getByTestId("tick-replay-filter").getByRole("radio", { name: "체결", exact: true }).click();
  await expect(morphToolbar.getByTestId("tick-replay-option-dot")).toBeVisible();
  await expect(cell(page)).toHaveAttribute("aria-label", / 1분$/);
  await assertZeroDelta("tick mode & filter");

  await page.keyboard.press("KeyM");
  await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("10x");
  const skipIdleBtn = popover.getByTestId("tick-replay-skip-idle");
  await skipIdleBtn.focus();
  await page.keyboard.press("Space");
  await expect(skipIdleBtn).toHaveAttribute("aria-pressed", "false");
  await expect(morphToolbar.getByTestId("tick-replay-play")).toHaveAttribute("data-playing", "false");
  await page.keyboard.press("KeyM");
  await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("15틱/s");
  await page.keyboard.press("KeyM");
  await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("10x");
  await page.keyboard.press("KeyM");
  await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("15틱/s");

  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
  await expect(morphToolbar).toHaveAttribute("data-mode", "tick");

  await page.keyboard.press("KeyM");
  await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("10x");
  await page.keyboard.press("ArrowDown");
  await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("5x");
  await page.keyboard.press("ArrowUp");
  await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("10x");
  await assertZeroDelta("keyboard speed & mode");

  await morphToolbar.getByTestId("tick-replay-clock").click();
  const jumpInput = morphToolbar.getByRole("textbox", { name: "시각 점프 (HH:MM:SS)" });
  await expect(jumpInput).toBeVisible();
  await jumpInput.fill("15:30:00");
  await jumpInput.press("Enter");
  await expect(morphToolbar.getByTestId("tick-replay-session")).toHaveText("끝");
  await expect(morphToolbar.getByTestId("tick-replay-ended")).toHaveText("끝 · Space 처음부터");
  await assertZeroDelta("tick ended");

  await morphToolbar.getByTestId("replay-mode-explore").click();
  await expect(morphToolbar).toHaveAttribute("data-mode", "explore");
  await assertZeroDelta("return to explore");

  await page.keyboard.press("Escape");
  await expect(morphToolbar).toHaveCount(0);
  await expect(replay).toBeVisible();
  await expect(replay).toBeFocused();
  await expect(clock).toBeVisible();
  await expect.poll(() => search.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(20);

  await page.emulateMedia({ reducedMotion: "reduce" });
  const readDurations = () =>
    slot.evaluate((el) => {
      const pick = (sel: string) => {
        const node = el.querySelector(sel);
        return node ? getComputedStyle(node).transitionDuration : null;
      };
      return {
        morph: pick(".replay-morph"),
        idle: pick(".replay-morph-idle"),
        bar: pick(".replay-morph-bar"),
        layer: pick(".replay-layer"),
        speedTrigger: pick(".replay-speed-trigger"),
        search: pick(".shell-search"),
        clock: pick(".topbar-clock"),
      };
    });
  expect(await readDurations()).toEqual({ morph: "0s", idle: "0s", bar: "0s", layer: "0s", speedTrigger: "0s", search: "0s", clock: "0s" });

  await replay.click();
  await expect(morphToolbar).toHaveAttribute("data-mode", "explore");
  expect(await readDurations()).toEqual({ morph: "0s", idle: "0s", bar: "0s", layer: "0s", speedTrigger: "0s", search: "0s", clock: "0s" });

  await hoverCollectedBar(page, at(9, 2));
  await page.keyboard.press("Space");
  await expect(morphToolbar).toHaveAttribute("data-mode", "tick");
  expect(await readDurations()).toEqual({ morph: "0s", idle: "0s", bar: "0s", layer: "0s", speedTrigger: "0s", search: "0s", clock: "0s" });
});

for (const [width, expectedReplayW] of [[1920, 440], [1280, 320], [1024, 240], [832, 224], [768, 220]] as const) {
  test(`${width}px 폭의 idle·explore·tick 상태에서 상단 바와 복기 툴바가 넘치지 않고 검색창과 폭·재생 버튼 x가 유지된다`, async ({ page, scenario }) => {
    seedReplayScenario(scenario);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    const bar = page.getByRole("toolbar", { name: "차트 도구 막대" });
    const replay = bar.getByRole("button", { name: "호가 복기", exact: true });
    const morphToolbar = bar.getByRole("toolbar", { name: "호가 복기 툴바" });
    const search = bar.locator(".shell-search");
    const clock = bar.getByTestId("topbar-clock");

    await expect(replay).toBeVisible();
    await expect.poll(() => search.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(20);
    if (width < 1280) {
      await expect(replay.locator(".topbar-label-xl")).toBeHidden();
    } else {
      await expect(replay.locator(".topbar-label-xl")).toBeVisible();
    }
    expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

    const replayBox = (await replay.boundingBox())!;
    const searchBox = (await search.boundingBox())!;
    const clockBox = (await clock.boundingBox())!;
    expect(replayBox.x + replayBox.width).toBeLessThanOrEqual(searchBox.x + 0.5);
    expect(searchBox.x + searchBox.width).toBeLessThanOrEqual(clockBox.x + 0.5);

    await replay.click();
    await expect(morphToolbar).toHaveAttribute("data-mode", "explore");
    await expect(search).toBeVisible();
    const minSearchWidth = width >= 1280 ? 140 : width >= 1024 ? 80 : 30;
    await expect.poll(() => search.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(minSearchWidth);
    await expect(clock).toBeHidden();
    await expect.poll(() => clock.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
    await expect.poll(async () => (await measureMorphGeometry(page)).runningAnimations).toBe(0);

    const exploreGeom = await measureMorphGeometry(page);
    expect(Math.round(exploreGeom.morphW)).toBe(expectedReplayW);
    expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await expect.poll(() => morphToolbar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

    const checkControlsInside = () =>
      morphToolbar.evaluate((toolbar) => {
        const box = toolbar.getBoundingClientRect();
        const offenders: string[] = [];
        for (const node of toolbar.querySelectorAll<HTMLElement>(
          "button, [role='slider'], output, .replay-stack",
        )) {
          if (node.closest("[inert]")) continue;
          const cs = getComputedStyle(node);
          if (cs.display === "none" || cs.visibility === "hidden") continue;
          const r = node.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          if (r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5) {
            offenders.push(`${node.dataset.testid ?? node.className}(${Math.round(r.left)}..${Math.round(r.right)} vs ${Math.round(box.left)}..${Math.round(box.right)})`);
          }
        }
        return offenders;
      });
    expect(await checkControlsInside()).toEqual([]);

    await hoverCollectedBar(page, at(9, 2));
    await expect(morphToolbar.getByTestId("tick-replay-play")).toBeEnabled();
    await page.keyboard.press("Space");
    await expect(morphToolbar).toHaveAttribute("data-mode", "tick");
    await expect(morphToolbar.getByTestId("tick-replay-buffering")).toHaveCount(0);
    await expect(clock).toBeHidden();
    await expect(search).toBeVisible();
    await expect.poll(() => search.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(minSearchWidth);

    const tickGeom = await measureMorphGeometry(page);
    expect(Math.abs(tickGeom.morphW - exploreGeom.morphW)).toBeLessThan(0.5);
    expect(Math.abs(tickGeom.playX - exploreGeom.playX)).toBeLessThan(0.5);

    if (width <= 1280) {
      await expect(morphToolbar.getByTestId("tick-replay-step-prev")).toBeHidden();
      await expect(morphToolbar.getByTestId("tick-replay-step-next")).toBeHidden();
    } else {
      await expect(morphToolbar.getByTestId("tick-replay-step-prev")).toBeVisible();
      await expect(morphToolbar.getByTestId("tick-replay-step-next")).toBeVisible();
    }
    await expect(morphToolbar.getByTestId("replay-mode-explore")).toBeVisible();
    await expect(morphToolbar.getByTestId("tick-replay-play")).toBeVisible();
    await expect(morphToolbar.getByTestId("tick-replay-clock")).toBeVisible();
    if (width >= 1280) {
      await expect(morphToolbar.getByTestId("tick-replay-scrubber")).toBeVisible();
    } else {
      await expect(morphToolbar.getByTestId("tick-replay-scrubber")).toBeHidden();
    }
    await expect(morphToolbar.getByTestId("tick-replay-speed-trigger")).toBeVisible();
    await expect(morphToolbar.getByTestId("tick-replay-exit")).toBeVisible();

    expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await expect.poll(() => morphToolbar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    expect(await checkControlsInside()).toEqual([]);

    await morphToolbar.getByTestId("tick-replay-speed-trigger").click();
    const popover = page.getByTestId("tick-replay-settings-popover");
    await expect(popover).toBeVisible();
    await expect(popover.getByTestId("tick-replay-pop-step-prev")).toBeVisible();
    await expect(popover.getByTestId("tick-replay-pop-step-next")).toBeVisible();
    await popover.getByTestId("tick-replay-mode-switch").getByRole("radio", { name: "틱 기준", exact: true }).click();
    await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("5틱/s");
    await popover.getByRole("button", { name: "15틱/s", exact: true }).click();
    await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("15틱/s");
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);

    const speedClip = await morphToolbar.getByTestId("tick-replay-speed-value").evaluate((el) => ({
      scrollW: el.scrollWidth,
      clientW: el.clientWidth,
    }));
    expect(speedClip.scrollW).toBeLessThanOrEqual(speedClip.clientW);

    const tickModeGeom = await measureMorphGeometry(page);
    expect(Math.abs(tickModeGeom.morphW - exploreGeom.morphW)).toBeLessThan(0.5);
    expect(Math.abs(tickModeGeom.playX - exploreGeom.playX)).toBeLessThan(0.5);

    await search.click();
    const searchDialog = page.getByRole("dialog", { name: "종목 검색" });
    await expect(searchDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(searchDialog).toBeHidden();

    await morphToolbar.getByTestId("tick-replay-exit").click();
    await expect(morphToolbar).toHaveCount(0);
    await expect(replay).toBeVisible();
    await expect(clock).toBeVisible();
  });
}

for (const variant of [
  { name: "bento-dark 768px", width: 768, expectedReplayW: 220, theme: "bento-dark", mock: false, archive: true },
  { name: "editorial MockBadge 832px", width: 832, expectedReplayW: 224, theme: null, mock: true, archive: true },
  { name: "editorial MockBadge 768px", width: 768, expectedReplayW: 220, theme: null, mock: true, archive: true },
  { name: "bento-dark MockBadge 768px", width: 768, expectedReplayW: 220, theme: "bento-dark", mock: true, archive: true },
] as const) {
  test(`${variant.name}에서 KRX 단독·15틱/s 조합도 수축·겹침·잘림 없이 0px 오버플로우를 지킨다`, async ({ page, scenario }) => {
    seedReplayScenario(scenario, { archive: variant.archive, mock: variant.mock });
    if (variant.theme) {
      await page.addInitScript((theme) => {
        localStorage.setItem("vally.theme", theme);
      }, variant.theme);
    }
    await page.setViewportSize({ width: variant.width, height: 900 });
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    const bar = page.getByRole("toolbar", { name: "차트 도구 막대" });
    const replay = bar.getByRole("button", { name: "호가 복기", exact: true });
    const morphToolbar = bar.getByRole("toolbar", { name: "호가 복기 툴바" });

    if (variant.mock) {
      await expect(bar.locator(".mock-badge")).toBeVisible();
    }

    await replay.click();
    await expect(morphToolbar).toHaveAttribute("data-mode", "explore");
    await expect.poll(async () => (await measureMorphGeometry(page)).runningAnimations).toBe(0);

    await hoverCollectedBar(page, at(9, 2));
    await expect(morphToolbar.getByTestId("tick-replay-play")).toBeEnabled();
    await page.keyboard.press("Space");
    await expect(morphToolbar).toHaveAttribute("data-mode", "tick");
    await expect(morphToolbar.getByTestId("tick-replay-archive-badge")).toBeVisible();

    const trigger = morphToolbar.getByTestId("tick-replay-speed-trigger");
    await trigger.click();
    const popover = page.getByTestId("tick-replay-settings-popover");
    await expect(popover).toBeVisible();
    await popover.getByTestId("tick-replay-mode-switch").getByRole("radio", { name: "틱 기준", exact: true }).click();
    await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("5틱/s");
    await popover.getByRole("button", { name: "15틱/s", exact: true }).click();
    await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("15틱/s");
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);

    const geom = await measureMorphGeometry(page);
    expect(Math.round(geom.morphW)).toBe(variant.expectedReplayW);
    expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    expect(await morphToolbar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

    const layout = await morphToolbar.evaluate((toolbar) => {
      const stack = toolbar.querySelector<HTMLElement>(".replay-stack")!;
      const l2 = toolbar.querySelector<HTMLElement>(".replay-stack-l2")!;
      const speedTrigger = toolbar.querySelector<HTMLElement>('[data-testid="tick-replay-speed-trigger"]')!;
      const speedVal = toolbar.querySelector<HTMLElement>('[data-testid="tick-replay-speed-value"]')!;
      const sr = stack.getBoundingClientRect();
      const tr = speedTrigger.getBoundingClientRect();
      return {
        overlap: sr.right - tr.left,
        l2Overflow: l2.scrollWidth - l2.clientWidth,
        speedOverflow: speedVal.scrollWidth - speedVal.clientWidth,
      };
    });
    expect(layout.overlap).toBeLessThanOrEqual(0.5);
    expect(layout.l2Overflow).toBeLessThanOrEqual(0);
    expect(layout.speedOverflow).toBeLessThanOrEqual(0);
  });
}

test("재생 설정 팝오버는 모프 전환 중 클릭 및 배속 라벨 폭 변경 뒤에도 트리거 앵커에 정렬된다", async ({ page, scenario }) => {
  seedReplayScenario(scenario);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const bar = page.getByRole("toolbar", { name: "차트 도구 막대" });
  const replay = bar.getByRole("button", { name: "호가 복기", exact: true });
  const morphToolbar = bar.getByRole("toolbar", { name: "호가 복기 툴바" });
  const trigger = morphToolbar.getByTestId("tick-replay-speed-trigger");
  const popover = page.getByTestId("tick-replay-settings-popover");

  await replay.click();
  await trigger.click();
  await expect(popover).toBeVisible();
  await expect.poll(async () => (await measureMorphGeometry(page)).runningAnimations).toBe(0);

  const measureDrift = () =>
    page.evaluate(() => {
      const btn = document.querySelector<HTMLElement>('.desktop-topbar [data-testid="tick-replay-speed-trigger"]')!;
      const pop = document.querySelector<HTMLElement>('[data-testid="tick-replay-settings-popover"]')!;
      const br = btn.getBoundingClientRect();
      const pr = pop.getBoundingClientRect();
      const expectedLeft = Math.max(8, Math.min(br.left, window.innerWidth - pr.width - 8));
      return {
        leftDelta: Math.abs(pr.left - expectedLeft),
        topDelta: Math.abs(pr.top - (br.bottom + 8)),
      };
    });

  await expect.poll(async () => (await measureDrift()).leftDelta).toBeLessThan(1);
  await expect.poll(async () => (await measureDrift()).topDelta).toBeLessThan(1);

  await popover.getByTestId("tick-replay-mode-switch").getByRole("radio", { name: "틱 기준", exact: true }).click();
  await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("5틱/s");
  await popover.getByRole("button", { name: "15틱/s", exact: true }).click();
  await expect(morphToolbar.getByTestId("tick-replay-speed-value")).toHaveText("15틱/s");

  await expect.poll(async () => (await measureDrift()).leftDelta).toBeLessThan(1);
  await expect.poll(async () => (await measureDrift()).topDelta).toBeLessThan(1);

  scenario.live.link({ ...CONNECTED_KIWOOM, environment: "mock" });
  await expect(bar.locator(".mock-badge")).toBeVisible();
  await expect.poll(async () => (await measureDrift()).leftDelta).toBeLessThan(1);
  await expect.poll(async () => (await measureDrift()).topDelta).toBeLessThan(1);
});

for (const [width, expectedReplayW] of [[1280, 320], [1024, 240], [832, 224], [768, 220]] as const) {
  test(`bento-dark ${width}px에서 MockBadge·지표·겹침·긴 레이아웃명이 공존해도 인접 구역과 0px 겹침을 유지한다`, async ({ page, scenario }) => {
    seedReplayScenario(scenario, { archive: true, mock: true, crowded: true, withGap: true });
    await page.addInitScript(() => {
      localStorage.setItem("vally.theme", "bento-dark");
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    const bar = page.getByRole("toolbar", { name: "차트 도구 막대" });
    const replay = bar.getByRole("button", { name: "호가 복기", exact: true });
    const morphToolbar = bar.getByRole("toolbar", { name: "호가 복기 툴바" });

    await expect(bar.locator(".mock-badge")).toBeVisible();
    await expect(bar.getByRole("group", { name: "차트 개별 설정" })).toHaveCount(0);
    await expect(bar.locator('[data-zone="workspace"]').getByRole("button", { name: /^열린 창 2/ })).toBeVisible();

    await replay.click();
    await expect(morphToolbar).toHaveAttribute("data-mode", "explore");
    await expect.poll(async () => (await measureMorphGeometry(page)).runningAnimations).toBe(0);

    const measureZones = () =>
      bar.evaluate((header) => {
        const cellZone = header.querySelector<HTMLElement>('[data-zone="cell"]')!;
        const slot = header.querySelector<HTMLElement>(".topbar-search-slot")!;
        const wsZone = header.querySelector<HTMLElement>('[data-zone="workspace"]')!;
        const cr = cellZone.getBoundingClientRect();
        const sr = slot.getBoundingClientRect();
        const wr = wsZone.getBoundingClientRect();
        return {
          barOverflow: header.scrollWidth - header.clientWidth,
          slotOverflow: slot.scrollWidth - slot.clientWidth,
          leftOverlap: cr.right - sr.left,
          rightOverlap: sr.right - wr.left,
        };
      });

    const exploreZones = await measureZones();
    expect(exploreZones.barOverflow).toBeLessThanOrEqual(0);
    expect(exploreZones.slotOverflow).toBeLessThanOrEqual(0);
    expect(exploreZones.leftOverlap).toBeLessThanOrEqual(0.5);
    expect(exploreZones.rightOverlap).toBeLessThanOrEqual(0.5);

    await hoverCollectedBar(page, at(9, 2));
    await expect(morphToolbar.getByTestId("tick-replay-play")).toBeEnabled();
    await page.keyboard.press("Space");
    await expect(morphToolbar).toHaveAttribute("data-mode", "tick");
    await expect(morphToolbar.getByTestId("tick-replay-archive-badge")).toBeVisible();

    const trigger = morphToolbar.getByTestId("tick-replay-speed-trigger");
    await trigger.click();
    const popover = page.getByTestId("tick-replay-settings-popover");
    await expect(popover).toBeVisible();

    const segContrast = await popover.evaluate((pop) => {
      const seg = pop.querySelector<HTMLElement>(".ui-seg")!;
      const pcs = getComputedStyle(pop);
      const scs = getComputedStyle(seg);
      return {
        popBg: pcs.backgroundColor,
        segBg: scs.backgroundColor,
        segBorder: scs.borderTopWidth,
      };
    });
    expect(segContrast.segBg).not.toBe(segContrast.popBg);
    expect(segContrast.segBorder).toBe("1px");

    await popover.getByTestId("tick-replay-mode-switch").getByRole("radio", { name: "틱 기준", exact: true }).click();
    await popover.getByRole("button", { name: "15틱/s", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);

    await morphToolbar.getByTestId("tick-replay-clock").click();
    const jumpInput = morphToolbar.getByRole("textbox", { name: "시각 점프 (HH:MM:SS)" });
    await jumpInput.fill("09:07:00");
    await jumpInput.press("Enter");
    await expect(morphToolbar.getByTestId("tick-replay-session")).toHaveText("수집 끊김");

    const geom = await measureMorphGeometry(page);
    expect(Math.round(geom.morphW)).toBe(expectedReplayW);

    const tickZones = await measureZones();
    expect(tickZones.barOverflow).toBeLessThanOrEqual(0);
    expect(tickZones.slotOverflow).toBeLessThanOrEqual(0);
    expect(tickZones.leftOverlap).toBeLessThanOrEqual(0.5);
    expect(tickZones.rightOverlap).toBeLessThanOrEqual(0.5);

    const innerLayout = await morphToolbar.evaluate((toolbar) => {
      const layer = toolbar.querySelector<HTMLElement>(".replay-layer")!;
      const l2 = toolbar.querySelector<HTMLElement>(".replay-stack-l2")!;
      const session = toolbar.querySelector<HTMLElement>('[data-testid="tick-replay-session"]')!;
      const arch = toolbar.querySelector<HTMLElement>('[data-testid="tick-replay-archive-badge"]')!;
      const lr = l2.getBoundingClientRect();
      const ar = arch.getBoundingClientRect();
      return {
        layerGap: getComputedStyle(layer).gap,
        l2Overflow: l2.scrollWidth - l2.clientWidth,
        archClip: ar.right - lr.right,
        sessionOverflow: session.scrollWidth - session.clientWidth,
      };
    });
    if (width <= 1024) {
      expect(innerLayout.layerGap).toBe("2px");
    }
    expect(innerLayout.l2Overflow).toBeLessThanOrEqual(0);
    expect(innerLayout.archClip).toBeLessThanOrEqual(0.5);
    expect(innerLayout.sessionOverflow).toBeLessThanOrEqual(0);
  });
}

test("390×844 모바일에서는 PhoneHeader 44px 호가 복기 버튼으로 통합 고정칸 탐색·틱 툴바와 스크러버에 진입하고 재생 버튼 x가 0px로 유지된다", async ({ page, scenario }) => {
  seedReplayScenario(scenario);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await expect(page.getByRole("toolbar", { name: "차트 도구 막대" })).toBeHidden();
  const phoneToggle = page.getByTestId("phone-replay-toggle");
  const phoneReplayRoleBtn = page.getByRole("button", { name: "호가 복기", exact: true });
  const phoneToolbar = page.getByRole("toolbar", { name: "호가 복기 툴바" });
  const priceRow = page.locator(".phone-replay-price");
  const scrubRow = page.locator(".phone-replay-scrubrow");

  await expect(phoneToggle).toBeVisible();
  await expect(phoneReplayRoleBtn).toHaveCount(1);
  await expect(phoneToggle).toHaveAttribute("aria-label", "호가 복기");
  await expect(phoneToggle).toHaveAttribute("aria-pressed", "false");
  await expect(phoneToolbar).toHaveCount(0);

  const toggleBox = (await phoneToggle.boundingBox())!;
  const priceBox = (await priceRow.boundingBox())!;
  expect(Math.round(toggleBox.width)).toBe(44);
  expect(Math.round(toggleBox.height)).toBe(44);
  expect(priceBox.x + priceBox.width).toBeLessThanOrEqual(toggleBox.x + 0.5);
  expect(await phoneToggle.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await phoneToggle.click();

  await expect(phoneToolbar).toBeVisible();
  await expect(phoneToolbar).toHaveAttribute("data-mode", "explore");
  await expect(phoneToolbar).toBeFocused();
  await expect(phoneReplayRoleBtn).toHaveCount(0);
  await expect(phoneToolbar.getByTestId("explore-replay-guide")).toHaveText("차트 누르기");
  await expect(phoneToolbar.getByTestId("tick-replay-play")).toBeDisabled();
  await expect(phoneToolbar.getByTestId("tick-replay-speed-trigger")).toHaveCount(0);
  await expect(phoneToolbar.getByTestId("tick-replay-mode-switch")).toBeVisible();
  await expect(phoneToolbar.getByTestId("tick-replay-speed-stepper")).toBeVisible();
  await expect(scrubRow).toHaveAttribute("data-open", "false");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect.poll(() => priceRow.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(0.5);
  await expect.poll(() => phoneToggle.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(0.5);
  await expect.poll(() =>
    page.evaluate(() =>
      [...document.querySelectorAll(".phone-replay-price, .phone-replay-idle")]
        .flatMap((el) => el.getAnimations())
        .filter((a) => a.playState === "running").length,
    ),
  ).toBe(0);

  const phonePlayExploreX = (await phoneToolbar.getByTestId("tick-replay-play").boundingBox())!.x;

  await hoverCollectedBar(page, at(9, 2));
  await expect(phoneToolbar.getByTestId("tick-replay-play")).toBeEnabled();
  const phonePlayPickedX = (await phoneToolbar.getByTestId("tick-replay-play").boundingBox())!.x;
  expect(Math.abs(phonePlayPickedX - phonePlayExploreX)).toBeLessThan(0.5);

  await phoneToolbar.getByTestId("tick-replay-play").click();

  await expect(phoneToolbar).toHaveAttribute("data-mode", "tick");
  await expect(phoneToolbar).toBeFocused();
  await expect(phoneToolbar.getByTestId("tick-replay-buffering")).toHaveCount(0);
  await expect(phoneToolbar.getByTestId("tick-replay-play")).toBeVisible();
  await expect(phoneToolbar.getByTestId("tick-replay-clock")).toBeVisible();
  await expect(phoneToolbar.getByTestId("tick-replay-session")).toBeVisible();
  await expect(scrubRow).toHaveAttribute("data-open", "true");
  await expect(scrubRow.getByRole("slider", { name: "재생 시각 스크러버" })).toBeVisible();
  await expect(scrubRow.getByTestId("tick-replay-skip-idle")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const phonePlayTickX = (await phoneToolbar.getByTestId("tick-replay-play").boundingBox())!.x;
  expect(Math.abs(phonePlayTickX - phonePlayExploreX)).toBeLessThan(0.5);

  await phoneToolbar.getByTestId("tick-replay-speed-up").click();
  await phoneToolbar.getByTestId("tick-replay-speed-up").click();
  await expect(phoneToolbar.getByTestId("tick-replay-speed-value")).toHaveText("5x");
  await phoneToolbar.getByTestId("tick-replay-mode-switch").getByRole("button", { name: "틱", exact: true }).click();
  await expect(phoneToolbar.getByTestId("tick-replay-speed-value")).toHaveText("5틱/s");
  await expect(scrubRow.getByTestId("tick-replay-filter")).toBeVisible();
  const phonePlayAfterSettingsX = (await phoneToolbar.getByTestId("tick-replay-play").boundingBox())!.x;
  expect(Math.abs(phonePlayAfterSettingsX - phonePlayExploreX)).toBeLessThan(0.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await phoneToolbar.getByTestId("tick-replay-exit").click();
  await expect(phoneToolbar).toHaveCount(0);
  await expect(scrubRow).toHaveAttribute("data-open", "false");
  await expect(phoneToggle).toBeVisible();
  await expect(phoneReplayRoleBtn).toHaveCount(1);
  await expect(phoneToggle).toBeFocused();
  await expect.poll(() => priceRow.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(50);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("390×844 모바일에서는 복기 권한 없음·지수 종목에서 호가 복기 진입 버튼을 숨기고 공개 모드에서는 보인다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 390, height: 844 });

  await page.goto(`/?symbol=${CODE}`);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("button", { name: "호가", exact: true })).toBeVisible();
  await expect(page.getByTestId("phone-replay-toggle")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "호가 복기", exact: true })).toHaveCount(0);

  scenario.reply("/api/book-replay/access", { body: { available: true } });
  await page.goto("/?symbol=IDX:001");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("phone-replay-toggle")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "호가 복기", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "호가", exact: true })).toHaveCount(0);

  scenario.publicMode.enable({ provider: "google", createdAt: Math.floor(scenario.now / 1000) });
  await page.goto(`/?symbol=${CODE}`);
  await expect(page.getByRole("banner").getByRole("button", { name: /삼성전자/ })).toBeVisible();
  await expect(page.getByTestId("phone-replay-toggle")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "호가", exact: true })).toBeVisible();
});

test.describe("844×390 휴대폰 가로 호가 복기 버튼 숨김", () => {
  test.use(PHONE_LANDSCAPE);

  test("가로 화면에서는 복기 권한이 있어도 PhoneHeader 호가 복기 버튼을 숨긴다", async ({ page, scenario }) => {
    seedReplayScenario(scenario);
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(page.getByTestId("phone-replay-toggle")).toBeHidden();
    await expect(page.getByRole("button", { name: "호가 복기", exact: true })).toHaveCount(0);
  });
});
