import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { PreMarketDaySeries } from "../src/api/generated/PreMarketDaySeries";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, type Scenario, test, windowHeaderById } from "./harness";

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
  await expect(page.getByTestId("premarket-price-breakout").first()).toBeVisible();
  await expect(page.getByTestId("premarket-vol-breakout").first()).toBeVisible();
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
  await expect(help).toContainText("과거 9일 범위 대비 오늘");
  await expect(help).toContainText("선택·호버 과거일 비교 선");
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);

  await page.getByTestId("premarket-range-5").click();
  await expect(page.getByTestId("premarket-range-5")).toHaveAttribute("aria-pressed", "true");
  await expect(dateList.getByRole("listitem")).toHaveCount(5);
  await page.getByTestId("premarket-help-btn").click();
  await expect(page.getByTestId("premarket-help-popover")).toContainText("과거 4일 범위 대비 오늘");
  await page.keyboard.press("Escape");

  await page.getByTestId("premarket-range-10").click();
  await expect(page.getByTestId("premarket-range-10")).toHaveAttribute("aria-pressed", "true");
  await expect(dateList.getByRole("listitem")).toHaveCount(10);

  await page.getByTestId("premarket-unit-turnover").click();
  await expect(page.getByTestId("premarket-head-metrics")).toContainText("억");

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
  await expect(win).toContainText("종목 미선택");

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
  await expect(cell(page)).toContainText("삼성전자");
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
  await expect(page.getByTestId("premarket-pending-badge")).toHaveAttribute("data-tone", "neutral");
  await expect(page.getByTestId("premarket-waiting-hint")).toContainText("과거 2일 범위");
  await expect(page.getByTestId("premarket-price-band")).toBeVisible();
  await expect(page.getByTestId("premarket-vol-band")).toBeVisible();
  await expect(page.getByTestId("premarket-vol-series")).toHaveCount(0);

  await page.clock.runFor(5_500);
  await expect(page.getByTestId("premarket-pending-badge")).toHaveCount(0);
  await expect(page.getByTestId("premarket-waiting-hint")).toHaveCount(0);
  await expect(page.getByTestId("premarket-live-badge")).toBeVisible();
  await expect(page.getByTestId("premarket-live-badge")).toHaveAttribute("data-tone", "accent");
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

    await win.getByTestId("premarket-help-btn").click();
    await expect(page.getByTestId("premarket-help-popover")).toContainText("과거 9일 범위 대비 11/27");
  });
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

  await win.getByTestId("premarket-range-5").click();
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
  await expect(win.getByTestId("premarket-range-5")).toHaveCount(0);
});
