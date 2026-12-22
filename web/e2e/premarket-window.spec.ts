import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { PreMarketDaySeries } from "../src/api/generated/PreMarketDaySeries";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, type Scenario, test, windowHeaderById } from "./harness";
import { ALL_DENSITIES, applyDensity, sizeWindow } from "./window-probes";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
test.use({ clockStart: "20261127093000" });
const addButton = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" });
const kindItem = (page: Page, name: string) => page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: new RegExp(`^${name}`) });
const tabOf = (page: Page, id: string) => windowHeaderById(page, id);

const TEN_DATES = [
  "20261116",
  "20261117",
  "20261118",
  "20261119",
  "20261120",
  "20261123",
  "20261124",
  "20261125",
  "20261126",
  "20261127",
] as const;

function buildSamsungSeries(): Readonly<Record<string, PreMarketDaySeries>> {
  const table: Record<string, PreMarketDaySeries> = {};
  TEN_DATES.forEach((date, idx) => {
    const isToday = idx === 9;
    const startPct = isToday ? 1.8 : Number(((idx - 4) * 0.25).toFixed(2));
    const midPct = isToday ? 4.6 : Number((startPct + 0.5).toFixed(2));
    const endPct = isToday ? 5.4 : Number((startPct + 0.7).toFixed(2));
    const startQty = isToday ? 28000 : 10000 + idx * 1000;
    const midQty = isToday ? 96000 : 24000 + idx * 3000;
    const endQty = isToday ? 168000 : 36000 + idx * 4000;
    const price = isToday ? 76200 : 71000 + idx * 200;
    table[date] = {
      date,
      source: "store",
      points: [
        { secOfDay: 31800, expectedPriceWon: price - 1500, expectedReturnPct: startPct, expectedQty: startQty, expectedTurnoverMillionWon: Number(((startQty * (price - 1500)) / 1_000_000).toFixed(1)) },
        { secOfDay: 32100, expectedPriceWon: price - 500, expectedReturnPct: midPct, expectedQty: midQty, expectedTurnoverMillionWon: Number(((midQty * (price - 500)) / 1_000_000).toFixed(1)) },
        { secOfDay: 32390, expectedPriceWon: price, expectedReturnPct: endPct, expectedQty: endQty, expectedTurnoverMillionWon: Number(((endQty * price) / 1_000_000).toFixed(1)) },
      ],
      lateDropPct: isToday ? 0.0 : 0.2,
      classification: isToday ? "genuineGap" : "flat",
      openPriceWon: price,
      return0900Pct: endPct,
      return0905Pct: endPct,
      return0910Pct: endPct,
    };
  });
  return table;
}

const SAMSUNG_SERIES = buildSamsungSeries();

const HYNIX_SERIES: Readonly<Record<string, PreMarketDaySeries>> = {
  "20261127": {
    date: "20261127",
    source: "store",
    points: [
      { secOfDay: 31800, expectedPriceWon: 204000, expectedReturnPct: 2.0, expectedQty: 15000, expectedTurnoverMillionWon: 3060 },
      { secOfDay: 32390, expectedPriceWon: 208000, expectedReturnPct: 4.0, expectedQty: 22000, expectedTurnoverMillionWon: 4576 },
    ],
    lateDropPct: 0.0,
    classification: "genuineGap",
    openPriceWon: 208000,
    return0900Pct: 4.0,
    return0905Pct: 5.0,
    return0910Pct: 6.0,
  },
};

function setupPreMarketMocks(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart").map((w) => (w.kind === "watchlist" ? { ...w, link: "a" as const } : w)),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  scenario.on(
    (url) => /^\/api\/symbols\/[^/]+\/premarket\/days$/.test(url.pathname),
    (req) => {
      const symbol = decodeURIComponent(new URL(req.url()).pathname.split("/")[3] ?? "");
      if (symbol === "005930") return { body: { symbol, days: [...TEN_DATES] } };
      if (symbol === "000660") return { body: { symbol, days: ["20261127"] } };
      return { body: { symbol, days: [] } };
    },
  );
  scenario.on(
    (url) => /^\/api\/symbols\/[^/]+\/premarket\/compare$/.test(url.pathname),
    (req) => {
      const url = new URL(req.url());
      const symbol = decodeURIComponent(url.pathname.split("/")[3] ?? "");
      const raw = url.searchParams.get("days") ?? "";
      const wanted = raw ? raw.split(",") : [];
      const table = symbol === "000660" ? HYNIX_SERIES : SAMSUNG_SERIES;
      const series = wanted.map((d) => table[d]).filter((s): s is PreMarketDaySeries => s !== undefined);
      return { body: { symbol, series } };
    },
  );
}

test("장전 동시호가 창이 과거 2중 범위 밴드, 오늘 돌파 강조, 슬림 날짜 리스트 호버·클릭 고정, 통일 타이포그래피, 기간·단위·도움말 전환 및 새로고침 복원을 보인다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  setupPreMarketMocks(scenario);

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await addButton(page).click();
  await kindItem(page, "장전 동시호가").click();
  await expect(tabOf(page, "premarket")).toHaveAccessibleName(/^장전 동시호가/);

  const win = page.getByTestId("premarket-window");
  await expect(win).toBeVisible();
  await expect(win).toHaveAttribute("data-symbol", "005930");
  await expect(page.locator(".pm-chart-legend")).toHaveCount(0);
  await expect(page.locator(".pm-bg-line")).toHaveCount(0);

  const dateList = page.getByTestId("premarket-date-list");
  await expect(dateList).toBeVisible();
  await expect(dateList.getByRole("listitem")).toHaveCount(10);
  await expect(page.getByTestId("premarket-day-row-20261127")).toHaveAttribute("data-today", "true");

  await expect(page.getByTestId("premarket-head-metrics")).toContainText("+5.40%");
  await expect(page.getByTestId("premarket-head-metrics")).toContainText("76,200원");
  await expect(page.getByTestId("premarket-head-metrics")).toContainText("16.8만주");

  const typography = await win.evaluate((root) => {
    const metrics = root.querySelector(".pm-head-metrics");
    const axis = root.querySelector(".pm-axis-text");
    const svgEl = root.querySelector(".pm-chart-svg");
    const bodyFont = getComputedStyle(document.body).fontFamily;
    return {
      bodyFont,
      metricsFont: metrics ? getComputedStyle(metrics).fontFamily : "",
      axisFont: axis ? getComputedStyle(axis).fontFamily : "",
      preserveAspectRatio: svgEl?.getAttribute("preserveAspectRatio") ?? null,
    };
  });
  expect(typography.metricsFont).toBe(typography.bodyFont);
  expect(typography.axisFont).toBe(typography.bodyFont);
  expect(typography.preserveAspectRatio).toBeNull();

  const svg = page.getByTestId("premarket-overlay-chart");
  await expect(svg).toContainText("08:50");
  await expect(svg).toContainText("09:00");
  await expect(page.getByTestId("premarket-price-band")).toBeVisible();
  await expect(page.getByTestId("premarket-vol-band")).toBeVisible();
  await expect(page.getByTestId("premarket-price-series")).toBeVisible();
  await expect(page.getByTestId("premarket-vol-series")).toBeVisible();
  await expect(page.getByTestId("premarket-price-series").locator('.pm-focus-seg[data-state="above"]').first()).toBeVisible();
  await expect(page.getByTestId("premarket-vol-series").locator('.pm-focus-seg[data-state="above"]').first()).toBeVisible();
  await expect(page.getByTestId("premarket-compare-price-series")).toHaveCount(0);

  const pastRow = page.getByTestId("premarket-day-row-20261124");
  const otherPastRow = page.getByTestId("premarket-day-row-20261126");
  await pastRow.hover();
  await expect(page.getByTestId("premarket-compare-price-series")).toHaveAttribute("data-date", "20261124");
  await expect(page.getByTestId("premarket-compare-vol-series")).toHaveAttribute("data-date", "20261124");
  await expect(page.getByTestId("premarket-compare-chip")).toHaveAttribute("data-pinned", "false");

  const box = await svg.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width * 0.72, box!.y + box!.height * 0.38);
  await expect(page.getByTestId("premarket-compare-price-series")).toHaveCount(0);
  await expect(page.getByTestId("premarket-tooltip")).toHaveCount(0);

  await pastRow.click();
  await expect(pastRow).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(box!.x + box!.width * 0.72, box!.y + box!.height * 0.38);
  await expect(page.getByTestId("premarket-compare-price-series")).toHaveAttribute("data-date", "20261124");
  await expect(page.getByTestId("premarket-compare-chip")).toHaveAttribute("data-pinned", "true");

  await otherPastRow.hover();
  await expect(page.getByTestId("premarket-compare-price-series")).toHaveAttribute("data-date", "20261126");
  await page.mouse.move(box!.x + box!.width * 0.72, box!.y + box!.height * 0.38);
  await expect(page.getByTestId("premarket-compare-price-series")).toHaveAttribute("data-date", "20261124");

  await page.getByTestId("premarket-compare-unpin").click();
  await expect(page.getByTestId("premarket-compare-price-series")).toHaveCount(0);
  await expect(pastRow).toHaveAttribute("aria-pressed", "false");

  await pastRow.click();
  await expect(page.getByTestId("premarket-compare-price-series")).toHaveAttribute("data-date", "20261124");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("premarket-compare-price-series")).toHaveCount(0);

  await page.getByTestId("premarket-help-btn").click();
  const help = page.getByTestId("premarket-help-popover");
  await expect(help).toBeVisible();
  await expect(help).toContainText("과거 9일");
  await expect(help).toContainText("견주는 날짜");
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);

  await page.getByTestId("premarket-range-5").click();
  await expect(page.getByTestId("premarket-range-5")).toHaveAttribute("aria-pressed", "true");
  await expect(dateList.getByRole("listitem")).toHaveCount(5);
  await page.getByTestId("premarket-help-btn").click();
  await expect(page.getByTestId("premarket-help-popover")).toContainText("과거 4일");
  await page.keyboard.press("Escape");

  await page.getByTestId("premarket-range-10").click();
  await expect(page.getByTestId("premarket-range-10")).toHaveAttribute("aria-pressed", "true");
  await expect(dateList.getByRole("listitem")).toHaveCount(10);

  await page.getByTestId("premarket-unit-turnover").click();
  await expect(page.getByTestId("premarket-head-metrics")).toContainText("억");

  await page.keyboard.press("Control+s");
  await pollSaved(() => scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.some((w) => w.kind === "premarket")).toBe(true);
  await page.reload();
  await expect(tabOf(page, "premarket")).toHaveCount(1);
  await expect(page.getByTestId("premarket-window")).toBeVisible();
});

test("공개 모드에서도 장전 동시호가 창이 열려 공개 리스너의 시초 전 자료를 읽는다", async ({ page, scenario }) => {
  scenario.publicMode.enable({ provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "premarket", link: "a", kind: "premarket" },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  await page.goto("/");
  await tabOf(page, "premarket").click();
  await expect(page.getByTestId("premarket-window")).toBeVisible();
  await expect(page.getByTestId("public-unavailable")).toHaveCount(0);
  await pollSaved(() => scenario.requests.map((r) => new URL(r.url()).pathname).filter((p) => p.includes("/premarket"))).toContain("/api/symbols/005930/premarket/days");
});

test("기본 지수 레이아웃에서 장전 동시호가 창을 열어도 빈 종목 정보 요청을 보내지 않는다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await addButton(page).click();
  await kindItem(page, "장전 동시호가").click();
  const win = page.getByTestId("premarket-window");
  await expect(win).toBeVisible();
  await expect(win).toHaveAttribute("data-symbol", "");
  await expect(page.locator("[data-canvas-window]").filter({ has: win }).getByTestId("window-head-symbol")).toHaveText("코스피");

  const invalidSymbolCalls = scenario.requests
    .map((r) => new URL(r.url()).pathname)
    .filter((p) => p === "/api/symbols/" || p === "/api/symbols");
  expect(invalidSymbolCalls).toEqual([]);
});

test("관심종목 클릭으로 장전 동시호가 창의 종목이 연동된다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  setupPreMarketMocks(scenario);
  const wl = scenario.documents.watchlists();
  const nextLists = wl.lists.map((list, idx) =>
    idx === 0 ? { ...list, symbols: ["005930", "000660"] } : list,
  );
  scenario.documents.saveWatchlists({ ...wl, lists: nextLists, revision: wl.revision + 1 });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await addButton(page).click();
  await kindItem(page, "장전 동시호가").click();
  const win = page.getByTestId("premarket-window");
  await expect(win).toHaveAttribute("data-symbol", "005930");

  const watchlist = page.getByRole("complementary", { name: "관심종목" });
  await watchlist.locator('li[data-code="000660"]').click();
  await expect(win).toHaveAttribute("data-symbol", "000660");
  await expect(page.getByTestId("premarket-head-metrics")).toContainText("208,000원");

  await watchlist.locator('li[data-code="005930"]').click();
  await expect(win).toHaveAttribute("data-symbol", "005930");
  await expect(cell(page)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 /);
});

test("실시간 flow 모드에서는 비교 자료를 주기적으로 갱신하고 마감 store 모드에서는 폴링을 멈춘다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "premarket", link: "a", kind: "premarket" },
    ...layout.windows.filter((w) => w.kind !== "chart").map((w) => (w.kind === "watchlist" ? { ...w, link: "a" as const } : w)),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  const wl = scenario.documents.watchlists();
  const nextLists = wl.lists.map((list, idx) =>
    idx === 0 ? { ...list, symbols: ["005930", "000660"] } : list,
  );
  scenario.documents.saveWatchlists({ ...wl, lists: nextLists, revision: wl.revision + 1 });

  let flowCompareHits = 0;
  let pastCompareHits = 0;
  let storeCompareHits = 0;

  scenario.on(
    (url) => /^\/api\/symbols\/[^/]+\/premarket\/days$/.test(url.pathname),
    (req) => {
      const symbol = decodeURIComponent(new URL(req.url()).pathname.split("/")[3] ?? "");
      if (symbol === "000660") return { body: { symbol, days: ["20261127"] } };
      return { body: { symbol, days: ["20261126", "20261127"] } };
    },
  );
  scenario.on(
    (url) => /^\/api\/symbols\/[^/]+\/premarket\/compare$/.test(url.pathname),
    (req) => {
      const symbol = decodeURIComponent(new URL(req.url()).pathname.split("/")[3] ?? "");
      if (symbol === "000660") {
        storeCompareHits++;
        return { body: { symbol, series: [HYNIX_SERIES["20261127"]!] } };
      }
      const wanted = (new URL(req.url()).searchParams.get("days") ?? "").split(",").filter(Boolean);
      if (!wanted.includes("20261127")) {
        pastCompareHits++;
        return { body: { symbol, series: wanted.map((d) => SAMSUNG_SERIES[d]!) } };
      }
      flowCompareHits++;
      const latePct = flowCompareHits >= 2 ? 4.5 : 2.0;
      const flowDay: PreMarketDaySeries = {
        date: "20261127",
        source: "flow",
        points: [
          { secOfDay: 31800, expectedPriceWon: 71400, expectedReturnPct: 2.0, expectedQty: 10000, expectedTurnoverMillionWon: 714 },
          { secOfDay: 32390, expectedPriceWon: flowCompareHits >= 2 ? 73150 : 71400, expectedReturnPct: latePct, expectedQty: 20000, expectedTurnoverMillionWon: 1463 },
        ],
        lateDropPct: flowCompareHits >= 2 ? 2.5 : 0.0,
        classification: "genuineGap",
        openPriceWon: null,
        return0900Pct: null,
        return0905Pct: null,
        return0910Pct: null,
      };
      return { body: { symbol, series: [flowDay] } };
    },
  );

  await page.clock.install({ time: scenario.now });
  await page.goto("/");
  await tabOf(page, "premarket").click();
  await expect(page.getByTestId("premarket-head-metrics")).toContainText("+2.00%");

  await page.clock.runFor(5_500);
  await expect(page.getByTestId("premarket-head-metrics")).toContainText("+4.50%");
  expect(flowCompareHits).toBeGreaterThanOrEqual(2);
  expect(pastCompareHits).toBe(1);

  const watchlist = page.getByRole("complementary", { name: "관심종목" });
  await watchlist.locator('li[data-code="000660"]').click();
  await expect(page.getByTestId("premarket-head-metrics")).toContainText("208,000원");

  const settledStoreCmp = storeCompareHits;
  await page.clock.runFor(15_000);
  expect(storeCompareHits).toBe(settledStoreCmp);
});

test("단일 포인트 날짜 시리즈는 호버 없이도 SVG 원 마커로 표시된다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "premarket", link: "a", kind: "premarket" },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  scenario.on(
    (url) => /^\/api\/symbols\/005930\/premarket\/days$/.test(url.pathname),
    () => ({ body: { symbol: "005930", days: ["20261127"] } }),
  );
  scenario.on(
    (url) => /^\/api\/symbols\/005930\/premarket\/compare$/.test(url.pathname),
    () => ({
      body: {
        symbol: "005930",
        series: [
          {
            date: "20261127",
            source: "store",
            points: [
              { secOfDay: 32000, expectedPriceWon: 72100, expectedReturnPct: 3.0, expectedQty: 15000, expectedTurnoverMillionWon: 1081.5 },
            ],
            lateDropPct: 0.0,
            classification: "genuineGap",
            openPriceWon: 72100,
            return0900Pct: 3.0,
            return0905Pct: 3.2,
            return0910Pct: 3.5,
          },
        ],
      },
    }),
  );

  await page.goto("/");
  await tabOf(page, "premarket").click();
  const marker = page.getByTestId("premarket-single-point-20261127");
  await expect(marker).toBeVisible();
  const box = await marker.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(0);
  expect(box!.height).toBeGreaterThan(0);
});

test("08:00 대기 상태에서 과거 범위 밴드가 보이고 틱이 들어오면 오늘 선과 물량으로 자동 전환된다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "premarket", link: "a", kind: "premarket" },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  let compareHits = 0;
  let pastCompareHits = 0;

  scenario.on(
    (url) => /^\/api\/symbols\/005930\/premarket\/days$/.test(url.pathname),
    () => ({ body: { symbol: "005930", days: ["20261125", "20261126", "20261127"] } }),
  );
  scenario.on(
    (url) => /^\/api\/symbols\/005930\/premarket\/compare$/.test(url.pathname),
    (req) => {
      const wanted = (new URL(req.url()).searchParams.get("days") ?? "").split(",").filter(Boolean);
      if (!wanted.includes("20261127")) {
        pastCompareHits++;
        expect(wanted).toEqual(["20261125", "20261126"]);
        return { body: { symbol: "005930", series: wanted.map((d) => SAMSUNG_SERIES[d]!) } };
      }
      compareHits++;
      const todaySeries: PreMarketDaySeries =
        compareHits === 1
          ? {
              date: "20261127",
              source: "flow",
              points: [],
              lateDropPct: 0,
              classification: "flat",
              openPriceWon: null,
              return0900Pct: null,
              return0905Pct: null,
              return0910Pct: null,
            }
          : {
              date: "20261127",
              source: "flow",
              points: [
                { secOfDay: 31800, expectedPriceWon: 71400, expectedReturnPct: 2.0, expectedQty: 44000, expectedTurnoverMillionWon: 3141.6 },
                { secOfDay: 32040, expectedPriceWon: 72450, expectedReturnPct: 3.5, expectedQty: 98000, expectedTurnoverMillionWon: 7100.1 },
              ],
              lateDropPct: 0,
              classification: "genuineGap",
              openPriceWon: null,
              return0900Pct: null,
              return0905Pct: null,
              return0910Pct: null,
            };
      return { body: { symbol: "005930", series: [todaySeries] } };
    },
  );

  await page.clock.install({ time: Date.parse("2026-11-27T08:15:00+09:00") });
  await page.goto("/");
  await tabOf(page, "premarket").click();

  await expect(page.getByTestId("premarket-pending-badge")).toBeVisible();
  await expect(page.getByTestId("premarket-pending-badge")).toHaveClass(/win-tag/);
  await expect(page.getByTestId("premarket-waiting-hint")).toContainText("과거 2일 범위");
  await expect(page.getByTestId("premarket-price-band")).toBeVisible();
  await expect(page.getByTestId("premarket-vol-band")).toBeVisible();
  await expect(page.getByTestId("premarket-vol-series")).toHaveCount(0);

  await page.clock.runFor(5_500);
  await expect(page.getByTestId("premarket-pending-badge")).toHaveCount(0);
  await expect(page.getByTestId("premarket-waiting-hint")).toHaveCount(0);
  await expect(page.getByTestId("premarket-live-badge")).toBeVisible();
  await expect(page.getByTestId("premarket-live-badge")).toHaveClass(/win-tag/);
  await expect(page.getByTestId("premarket-live-badge").locator(".pm-live-dot")).toBeVisible();
  await expect(page.getByTestId("premarket-price-series")).toBeVisible();
  await expect(page.getByTestId("premarket-vol-series")).toBeVisible();
  await expect(page.getByTestId("premarket-head-metrics")).toContainText("+3.50%");
  expect(compareHits).toBeGreaterThanOrEqual(2);
  expect(pastCompareHits).toBe(1);
});

test("실시간 폴링 중 오류가 나도 기존 차트를 유지하고 경고 알림으로 재시도할 수 있다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "premarket", link: "a", kind: "premarket" },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  let compareHits = 0;
  let pastCompareHits = 0;
  scenario.on(
    (url) => /^\/api\/symbols\/005930\/premarket\/days$/.test(url.pathname),
    () => ({ body: { symbol: "005930", days: ["20261126", "20261127"] } }),
  );
  scenario.on(
    (url) => /^\/api\/symbols\/005930\/premarket\/compare$/.test(url.pathname),
    (req) => {
      const wanted = (new URL(req.url()).searchParams.get("days") ?? "").split(",").filter(Boolean);
      if (!wanted.includes("20261127")) {
        pastCompareHits++;
        return { body: { symbol: "005930", series: wanted.map((d) => SAMSUNG_SERIES[d]!) } };
      }
      compareHits++;
      if (compareHits === 2) {
        return { status: 500, body: { error: { code: "internal", message: "일시 오류", reason: null, retryAt: null, manualActionRequired: false } } };
      }
      const pct = compareHits >= 3 ? 3.8 : 2.1;
      const flowDay: PreMarketDaySeries = {
        date: "20261127",
        source: "flow",
        points: [
          { secOfDay: 31800, expectedPriceWon: 71400, expectedReturnPct: 2.0, expectedQty: 10000, expectedTurnoverMillionWon: 714 },
          { secOfDay: 32100, expectedPriceWon: 72600, expectedReturnPct: pct, expectedQty: 24000, expectedTurnoverMillionWon: 1742 },
        ],
        lateDropPct: 0,
        classification: "genuineGap",
        openPriceWon: null,
        return0900Pct: null,
        return0905Pct: null,
        return0910Pct: null,
      };
      return { body: { symbol: "005930", series: [flowDay] } };
    },
  );

  await page.clock.install({ time: Date.parse("2026-11-27T08:55:00+09:00") });
  await page.goto("/");
  await tabOf(page, "premarket").click();
  const win = page.getByTestId("premarket-window");
  await expect(win.getByTestId("premarket-overlay-chart")).toBeVisible();
  await expect(win.getByTestId("premarket-head-metrics")).toContainText("+2.10%");

  await page.clock.runFor(5_500);
  await expect(win.getByTestId("premarket-overlay-chart")).toBeVisible();
  const notice = win.getByRole("status").filter({ hasText: "새 자료를 받지 못했습니다" });
  await expect(notice).toBeVisible();

  await notice.getByRole("button", { name: "다시 시도" }).click();
  await expect(win.getByTestId("premarket-head-metrics")).toContainText("+3.80%");
  await expect(notice).toHaveCount(0);
  expect(pastCompareHits).toBe(1);
});

test.describe("주말·휴장일 최근 수집일 표기", () => {
  test.use({ clockStart: "20261128100000" });

  test("주말에는 마지막 수집일을 오늘 대신 최근과 MM/DD 날짜로 표기한다", async ({ page, scenario }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    setupPreMarketMocks(scenario);

    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await addButton(page).click();
    await kindItem(page, "장전 동시호가").click();

    const win = page.getByTestId("premarket-window");
    const focusRow = win.getByTestId("premarket-day-row-20261127");
    await expect(focusRow).toBeVisible();
    await expect(focusRow).toContainText("최근");
    await expect(focusRow).not.toContainText("오늘");
    await expect(win.getByTestId("premarket-focus-date")).toHaveText("11/27");

    await page.getByTestId("premarket-help-btn").click();
    await expect(page.getByTestId("premarket-help-popover")).toContainText("과거 9일");
  });
});

const PREMARKET_MIN_WIDTH = 420;

async function openPreMarket(page: Page, scenario: Scenario) {
  await page.setViewportSize({ width: 1440, height: 900 });
  setupPreMarketMocks(scenario);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await addButton(page).click();
  await kindItem(page, "장전 동시호가").click();
  const win = page.getByTestId("premarket-window");
  await expect(win.getByTestId("premarket-overlay-chart")).toBeVisible();
  return win;
}

const toolbarProblems = (win: Locator) =>
  win.evaluate((root) => {
    const problems: string[] = [];
    const rootRect = root.getBoundingClientRect();
    const bar = root.querySelector<HTMLElement>(".win-toolbar")!;
    if (bar.scrollWidth > bar.clientWidth + 1) problems.push(`도구 줄 가로로 잘림 ${bar.scrollWidth}/${bar.clientWidth}`);
    const items = [...bar.querySelectorAll<HTMLElement>(":scope > :not(.win-toolbar-trailing), :scope > .win-toolbar-trailing > *")].filter((item) => item.getBoundingClientRect().width > 0);
    items.forEach((item, index) => {
      const rect = item.getBoundingClientRect();
      if (rect.left < rootRect.left - 1 || rect.right > rootRect.right + 1) problems.push(`창 밖 ${item.className}`);
      for (const other of items.slice(index + 1)) {
        const o = other.getBoundingClientRect();
        if (Math.min(rect.right, o.right) - Math.max(rect.left, o.left) > 1 && Math.min(rect.bottom, o.bottom) - Math.max(rect.top, o.top) > 1) {
          problems.push(`겹침 ${item.className} / ${other.className}`);
        }
      }
    });
    for (const el of bar.querySelectorAll<HTMLElement>(".win-figure-value, .ui-seg-item, .win-tag, .pm-sym-name")) {
      if (el.scrollWidth > el.clientWidth + 1 && !el.classList.contains("pm-sym-name")) problems.push(`글자 잘림 ${el.className} ${el.textContent}`);
    }
    return problems;
  });

const dayRowProblems = (win: Locator) =>
  win.evaluate((root) => {
    const problems: string[] = [];
    for (const row of root.querySelectorAll<HTMLElement>('[data-testid^="premarket-day-row-"]')) {
      const dow = row.querySelector<HTMLElement>(".pm-day-dow")!.getBoundingClientRect();
      const date = row.querySelector<HTMLElement>(".pm-day-date")!.getBoundingClientRect();
      const pct = row.querySelector<HTMLElement>(".pm-day-pct")!.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      const hits = (a: DOMRect, b: DOMRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
      if (hits(dow, pct)) problems.push(`${row.dataset.date} 요일·등락률 겹침`);
      if (hits(date, dow)) problems.push(`${row.dataset.date} 날짜·요일 겹침`);
      if (hits(date, pct)) problems.push(`${row.dataset.date} 날짜·등락률 겹침`);
      if (pct.right > box.right + 0.5 || date.left < box.left - 0.5) problems.push(`${row.dataset.date} 줄 밖`);
    }
    return problems;
  });

test("장전 도구 줄은 예상가·예상물량 이름이 붙은 값과 공용 고르기·도움말 단추를 쓴다", async ({ page, scenario }) => {
  const win = await openPreMarket(page, scenario);
  const bar = win.locator(".win-toolbar");
  expect((await bar.boundingBox())!.height).toBe(32);
  await expect(win.locator(".pm-head-price .win-figure-label")).toHaveText("예상가");
  await expect(win.locator(".pm-head-vol .win-figure-label")).toHaveText("예상물량");
  await expect(win.locator(".pm-head-price .win-figure-value")).toContainText("+5.40%");
  await expect(win.locator(".pm-head-vol .win-figure-value")).toContainText("16.8만주");
  await expect(page.locator("[data-canvas-window]").filter({ has: win }).locator("[data-window-header] .ui-seg[data-variant=plain]")).toHaveCount(2);
  await expect(page.getByTestId("premarket-help-btn")).toHaveClass(/win-text-btn/);
  await expect(win.locator(".pm-head-price .pm-val")).toHaveAttribute("data-tone", "up");
});

test("장전 차트는 테두리 상자·그라디언트·값 알약 배경이 없고 값은 글자로만 보인다", async ({ page, scenario }) => {
  const win = await openPreMarket(page, scenario);
  const wrap = await win.locator(".pm-chart-wrap").evaluate((el) => {
    const css = getComputedStyle(el);
    return { border: css.borderTopWidth + css.borderRightWidth + css.borderBottomWidth + css.borderLeftWidth, background: css.backgroundColor, radius: css.borderTopLeftRadius };
  });
  expect(wrap.border).toBe("0px0px0px0px");
  expect(wrap.background).toBe("rgba(0, 0, 0, 0)");
  await expect(win.locator(".pm-chart-svg linearGradient")).toHaveCount(0);
  await expect(win.locator(".pm-excess-fill")).toHaveCount(0);
  await expect(win.locator(".pm-end-pill-bg, .pm-cmp-pill-bg, .pm-vol-base-fill, .pm-panel-sep")).toHaveCount(0);
  const priceLabel = win.locator('.pm-end-label[data-kind="price"]');
  const volLabel = win.locator('.pm-end-label[data-kind="vol"]');
  await expect(priceLabel).toHaveText("+5.4%");
  await expect(volLabel).toHaveText("16.8만");
  expect(await priceLabel.evaluate((el) => getComputedStyle(el).fill)).not.toBe("none");
  const sideEdge = await win.getByTestId("premarket-date-list").evaluate((el) => {
    const css = getComputedStyle(el);
    return css.borderRightWidth + css.borderTopWidth;
  });
  expect(sideEdge).toBe("0px0px");
  await win.getByTestId("premarket-day-row-20261124").hover();
  await expect(win.locator(".pm-cmp-label")).toHaveCount(2);
  const chip = await win.getByTestId("premarket-compare-chip").evaluate((el) => {
    const css = getComputedStyle(el);
    return { border: css.borderTopWidth, shadow: css.boxShadow, background: css.backgroundColor };
  });
  expect(chip.border).toBe("0px");
  expect(chip.shadow).toBe("none");
  expect(chip.background).not.toBe("rgba(0, 0, 0, 0)");
});

test("장전 날짜 목록은 날짜·마감 열 이름과 오늘 표시를 겹침 없이 보이고 아래 안내는 올리면 비교, 누르면 고정이다", async ({ page, scenario }) => {
  const win = await openPreMarket(page, scenario);
  const list = win.getByTestId("premarket-date-list");
  await expect(list.locator(".ui-colhead")).toHaveText(/날짜.*마감/);
  await expect(list.locator(".pm-side-foot")).toHaveText("올리면 비교, 누르면 고정");
  await expect(list.locator(".pm-week-rule, .pm-day-tag, .pm-day-dot")).toHaveCount(0);
  const today = win.getByTestId("premarket-day-row-20261127");
  await expect(today.locator(".pm-day-dow")).toHaveText("오늘");
  await expect(today.locator(".ui-badge")).toHaveCount(0);
  expect(await today.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
  expect(await list.locator(".pm-side-foot").evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("0px");
  expect(await dayRowProblems(win)).toEqual([]);
  await expect(today.locator(".pm-day-pct")).toHaveText("+5.4%");
});

test("장전 차트는 범위 띠 둘레 점선과 08:58 세로 점선이 없고 음수는 −로 쓴다", async ({ page, scenario }) => {
  const win = await openPreMarket(page, scenario);
  await expect(win.locator(".pm-band-outer").first()).toBeVisible();
  await expect(win.locator(".pm-spoof-zone")).toHaveCount(1);
  await expect(win.locator(".pm-band-max, .pm-band-min, .pm-spoof-border")).toHaveCount(0);
  const outline = await win.locator(".pm-chart-svg").evaluate((svg) =>
    [...svg.querySelectorAll("polyline, line, polygon, rect")]
      .filter((el) => !el.classList.contains("pm-band-median") && !el.classList.contains("pm-zero-line"))
      .filter((el) => getComputedStyle(el).strokeDasharray !== "none")
      .map((el) => el.getAttribute("class")),
  );
  expect(outline).toEqual([]);
  const ticks = await win.locator(".pm-axis-text, .pm-axis-zero").allTextContents();
  expect(ticks.some((text) => text.startsWith("−")), JSON.stringify(ticks)).toBe(true);
  expect(ticks.some((text) => /^-\d/.test(text)), JSON.stringify(ticks)).toBe(false);
  await expect(win.getByTestId("premarket-day-row-20261116").locator(".pm-day-pct")).toHaveText("−0.3%");
});

test("장전 날짜 목록은 보통 굵기이고 고른 줄의 날짜만 600이다", async ({ page, scenario }) => {
  const win = await openPreMarket(page, scenario);
  const weights = () =>
    win.getByTestId("premarket-date-list").evaluate((list) => {
      const read = (date: string) => {
        const row = list.querySelector(`[data-date="${date}"]`)!;
        return { date: getComputedStyle(row.querySelector(".pm-day-date")!).fontWeight, pct: getComputedStyle(row.querySelector(".pm-day-pct")!).fontWeight, row: getComputedStyle(row).fontWeight };
      };
      return { today: read("20261127"), other: read("20261126"), another: read("20261125") };
    });
  let look = await weights();
  expect(look.today.date, JSON.stringify(look)).toBe("600");
  expect(look.other.date, JSON.stringify(look)).toBe("400");
  expect(look.other.pct, JSON.stringify(look)).toBe("500");
  expect(look.other.row, JSON.stringify(look)).toBe("400");
  await win.getByTestId("premarket-day-row-20261126").hover();
  look = await weights();
  expect(look.other.date, JSON.stringify(look)).toBe("400");
  await win.getByTestId("premarket-day-row-20261126").click();
  await win.getByTestId("premarket-day-row-20261125").hover();
  look = await weights();
  expect(look.other.date, JSON.stringify(look)).toBe("600");
  expect(look.another.date, JSON.stringify(look)).toBe("400");
});

test("장전 도움말은 공용 창 틀에 제목, 과거 일수 보조 글, 일곱 줄을 보인다", async ({ page, scenario }) => {
  await openPreMarket(page, scenario);
  await page.getByTestId("premarket-help-btn").click();
  const help = page.getByTestId("premarket-help-popover");
  await expect(help.locator(".pop-frame")).toHaveCount(1);
  await expect(help.locator(".pop-frame-title")).toHaveText("범위 밴드 읽는 법");
  await expect(help.locator(".pop-frame-aside")).toHaveText("과거 9일");
  await expect(help.locator(".pop-row")).toHaveCount(7);
  const clipped = await help.locator(".pop-frame-aside, .pop-row-label").evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
  expect(clipped).toEqual([]);
});

test("장전 날짜 목록 아래 안내는 기본 너비에서 한 줄로 잘리지 않는다", async ({ page, scenario }) => {
  const win = await openPreMarket(page, scenario);
  const foot = win.getByTestId("premarket-date-list").locator(".pm-side-foot");
  await expect(foot).toHaveText("올리면 비교, 누르면 고정");
  const fit = await foot.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
    const pane = el.getBoundingClientRect();
    const text = range.getBoundingClientRect();
    return { lines: lines.size, overflow: el.scrollWidth - el.clientWidth, insideLeft: text.left >= pane.left, insideRight: text.right <= pane.right, wrap: getComputedStyle(el).whiteSpace };
  });
  expect(fit.lines, JSON.stringify(fit)).toBe(1);
  expect(fit.overflow, JSON.stringify(fit)).toBeLessThanOrEqual(0);
  expect(fit.insideLeft && fit.insideRight, JSON.stringify(fit)).toBe(true);
});

test("장전 도움말 단추는 원 안의 물음표이고 차트 끝점에 후광이 없으며 선 굵기는 모두 2px이다", async ({ page, scenario }) => {
  const win = await openPreMarket(page, scenario);
  const icon = page.getByTestId("premarket-help-btn").locator("svg");
  await expect(icon.locator("circle")).toHaveCount(1);
  await expect(icon.locator("path")).toHaveCount(1);
  await expect(win.locator(".pm-end-pulse")).toHaveCount(0);
  await win.getByTestId("premarket-day-row-20261124").hover();
  await expect(win.locator(".pm-cmp-line").first()).toBeVisible();
  const widths = await win.locator(".pm-focus-seg, .pm-cmp-line").evaluateAll((els) => els.map((el) => getComputedStyle(el).strokeWidth));
  expect(widths.length).toBeGreaterThan(2);
  expect(new Set(widths)).toEqual(new Set(["2px"]));
});

test("장전 도움말 일곱 줄은 과거 범위 말로 쓰인다", async ({ page, scenario }) => {
  await openPreMarket(page, scenario);
  await page.getByTestId("premarket-help-btn").click();
  const help = page.getByTestId("premarket-help-popover");
  await expect(help.locator(".pop-row-label")).toHaveText([
    "과거 최저-최고",
    "과거 25-75%",
    "과거 최고를 넘은 예상가",
    "과거 최고를 넘은 예상물량",
    "과거 범위 안",
    "과거 최저보다 낮음",
    "견주는 날짜",
  ]);
});

test("장전 창은 최소 너비와 모든 밀도에서 도구 줄과 날짜 목록이 겹치거나 잘리지 않는다", async ({ page, scenario }) => {
  const win = await openPreMarket(page, scenario);
  await sizeWindow(win, PREMARKET_MIN_WIDTH, 420);
  for (const density of ALL_DENSITIES) {
    await applyDensity(page, density);
    expect(await toolbarProblems(win), `${density} ${PREMARKET_MIN_WIDTH}px 도구 줄`).toEqual([]);
    expect(await dayRowProblems(win), `${density} ${PREMARKET_MIN_WIDTH}px 날짜 목록`).toEqual([]);
    expect((await win.locator(".win-toolbar").boundingBox())!.height, `${density} 도구 줄 높이`).toBe(32);
  }
});

test("장전 창이 460 미만으로 좁아지면 날짜 목록이 차트 아래 가로 줄로 눕고 오늘 표시가 겹치지 않는다", async ({ page, scenario }) => {
  const win = await openPreMarket(page, scenario);
  await sizeWindow(win, PREMARKET_MIN_WIDTH, 420);
  const layout = await win.evaluate((root) => {
    const side = root.querySelector<HTMLElement>(".pm-side")!.getBoundingClientRect();
    const chart = root.querySelector<HTMLElement>(".pm-chart-pane")!.getBoundingClientRect();
    return { sideTop: side.top, chartBottom: chart.bottom, sideWidth: side.width, rootWidth: root.getBoundingClientRect().width };
  });
  expect(layout.sideTop).toBeGreaterThanOrEqual(layout.chartBottom - 1);
  expect(layout.sideWidth).toBeGreaterThan(layout.rootWidth - 2);
  expect(await dayRowProblems(win)).toEqual([]);
});

test("비교 기간을 전환하는 동안 이전 차트를 유지해 스켈레톤 깜빡임이 없다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "premarket", link: "a", kind: "premarket" },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  let releaseFiveDay: (() => void) | null = null;
  let fiveDayInFlight = false;
  const fiveDayPending = new Promise<void>((resolve) => {
    releaseFiveDay = resolve;
  });

  scenario.on(
    (url) => /^\/api\/symbols\/005930\/premarket\/days$/.test(url.pathname),
    () => ({ body: { symbol: "005930", days: [...TEN_DATES] } }),
  );
  scenario.on(
    (url) => /^\/api\/symbols\/005930\/premarket\/compare$/.test(url.pathname),
    async (req) => {
      const wanted = (new URL(req.url()).searchParams.get("days") ?? "").split(",").filter(Boolean);
      if (wanted.length === 4) {
        fiveDayInFlight = true;
        await fiveDayPending;
      }
      const series = wanted.map((d) => SAMSUNG_SERIES[d]).filter((s): s is PreMarketDaySeries => s !== undefined);
      return { body: { symbol: "005930", series } };
    },
  );

  await page.goto("/");
  await tabOf(page, "premarket").click();
  const win = page.getByTestId("premarket-window");
  await expect(win.getByTestId("premarket-overlay-chart")).toBeVisible();

  await page.getByTestId("premarket-range-5").click();
  await pollSaved(() => fiveDayInFlight).toBe(true);
  await expect(win.getByTestId("premarket-overlay-chart")).toBeVisible();
  await expect(win.locator(".ui-skeleton")).toHaveCount(0);
  await expect(win.locator(".pm-workspace")).toHaveAttribute("aria-busy", "true");

  releaseFiveDay!();
  await expect(win.locator(".pm-workspace")).toHaveAttribute("aria-busy", "false");
  await expect(win.getByTestId("premarket-date-list").getByRole("listitem")).toHaveCount(5);
});

test("최소 폭 420px에서도 실시간 배지와 비교 칩이 잘리지 않는다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "premarket", link: "a", kind: "premarket" },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  scenario.on(
    (url) => /^\/api\/symbols\/005930\/premarket\/days$/.test(url.pathname),
    () => ({ body: { symbol: "005930", days: ["20261126", "20261127"] } }),
  );
  scenario.on(
    (url) => /^\/api\/symbols\/005930\/premarket\/compare$/.test(url.pathname),
    () => {
      const flowDay: PreMarketDaySeries = {
        date: "20261127",
        source: "flow",
        points: [
          { secOfDay: 31800, expectedPriceWon: 71400, expectedReturnPct: 2.0, expectedQty: 10000, expectedTurnoverMillionWon: 714 },
          { secOfDay: 32340, expectedPriceWon: 76200, expectedReturnPct: 5.4, expectedQty: 168000, expectedTurnoverMillionWon: 12801 },
        ],
        lateDropPct: 0,
        classification: "genuineGap",
        openPriceWon: null,
        return0900Pct: null,
        return0905Pct: null,
        return0910Pct: null,
      };
      return { body: { symbol: "005930", series: [SAMSUNG_SERIES["20261126"]!, flowDay] } };
    },
  );

  await page.goto("/");
  await tabOf(page, "premarket").click();
  const win = page.getByTestId("premarket-window");
  await expect(win.getByTestId("premarket-live-badge")).toBeVisible();

  await win.evaluate((el) => {
    const target = el as HTMLElement;
    target.style.width = "420px";
    target.style.maxWidth = "420px";
  });

  const headBox = await win.locator(".pm-head").boundingBox();
  const liveBox = await win.getByTestId("premarket-live-badge").boundingBox();
  expect(headBox).not.toBeNull();
  expect(liveBox).not.toBeNull();
  expect(liveBox!.x + liveBox!.width).toBeLessThanOrEqual(headBox!.x + headBox!.width + 1);
  const headOverflow = await win.locator(".pm-head").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(headOverflow).toBeLessThanOrEqual(1);

  await win.getByTestId("premarket-day-row-20261126").click();
  const chip = win.getByTestId("premarket-compare-chip");
  await expect(chip).toBeVisible();
  const wrapBox = await win.locator(".pm-chart-wrap").boundingBox();
  const chipBox = await chip.boundingBox();
  expect(wrapBox).not.toBeNull();
  expect(chipBox).not.toBeNull();
  expect(chipBox!.x).toBeGreaterThanOrEqual(wrapBox!.x - 1);
  expect(chipBox!.x + chipBox!.width).toBeLessThanOrEqual(wrapBox!.x + wrapBox!.width + 1);
});

test("장전 예상체결 자료가 없는 종목은 통일된 빈 상태를 보이고 머리 기간 컨트롤을 숨긴다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "premarket", link: "a", kind: "premarket" },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.on(
    (url) => /^\/api\/symbols\/005930\/premarket\/days$/.test(url.pathname),
    () => ({ body: { symbol: "005930", days: [] } }),
  );

  await page.goto("/");
  await tabOf(page, "premarket").click();
  const win = page.getByTestId("premarket-window");
  await expect(win).toContainText("이 종목은 자료가 없습니다");
  await expect(page.getByTestId("premarket-range-5")).toHaveCount(0);
});
