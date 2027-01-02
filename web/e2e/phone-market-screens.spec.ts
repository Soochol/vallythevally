import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import type { Screen } from "../src/api/generated/Screen";
import type { ServerMessage } from "../src/api/generated/ServerMessage";
import type { WhaleEvent } from "../src/api/generated/WhaleEvent";
import type { WhaleStockSummary } from "../src/api/generated/WhaleStockSummary";
import { boardOf } from "../dev/fakeHeatmapBoard";
import { HEATMAP_NAMES, HEATMAP_TABLE, heatmapQuote, seedHeatmapThemes } from "./fixtures/heatmap-data";
import { allResult, readyStatus, screenerScenario } from "./fixtures/screener";
import { expect, pollSaved, type Scenario, test } from "./harness";
import { PHONE, openPhonePlace, phoneChoice } from "./phone";
import { fillNumber } from "./sentence-editor";

const SHOTS_DIR = process.env.VALLY_2448_SHOTS_DIR ?? "";

async function maybeShot(page: Page, filename: string): Promise<void> {
  if (!SHOTS_DIR) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS_DIR, filename) });
}

function kstSeconds(hms: string): number {
  return Math.floor(Date.parse(`2026-11-09T${hms}+09:00`) / 1000);
}

function seedWatchlist(scenario: Scenario, symbols: readonly string[]): void {
  const current = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    revision: current.revision + 1,
    lists: current.lists.map((list, idx) => (idx === 0 ? { ...list, symbols: [...symbols] } : list)),
  });
}

function seedFlowData(scenario: Scenario): void {
  seedWatchlist(scenario, ["000660", "005930", "068270", "035420"]);
  scenario.reply((url) => url.pathname === "/api/watch/micro", {
    body: {
      state: "ready",
      rows: [
        { symbol: "000660", whaleNetMillionWon: 3100, programNetMillionWon: 1500 },
        { symbol: "005930", whaleNetMillionWon: 1200, programNetMillionWon: 900 },
        { symbol: "068270", whaleNetMillionWon: 1800, programNetMillionWon: -950 },
        { symbol: "035420", whaleNetMillionWon: -2800, programNetMillionWon: -1900 },
      ],
    },
  });
}

function emitFlowWhales(scenario: Scenario): void {
  const summaries: WhaleStockSummary[] = [
    { symbol: "000660", buyCount: 14, sellCount: 2, buyWon: 4_200_000_000, sellWon: 1_100_000_000, netWon: 3_100_000_000, maxBuyWon: 400_000_000, maxSellWon: 200_000_000, lastPrice: 214_500, lastAt: kstSeconds("13:24:08"), tiers: [] },
    { symbol: "005930", buyCount: 6, sellCount: 2, buyWon: 1_400_000_000, sellWon: 200_000_000, netWon: 1_200_000_000, maxBuyWon: 200_000_000, maxSellWon: 100_000_000, lastPrice: 193_500, lastAt: kstSeconds("13:23:40"), tiers: [] },
    { symbol: "068270", buyCount: 7, sellCount: 1, buyWon: 2_000_000_000, sellWon: 200_000_000, netWon: 1_800_000_000, maxBuyWon: 320_000_000, maxSellWon: 110_000_000, lastPrice: 185_300, lastAt: kstSeconds("13:24:02"), tiers: [] },
    { symbol: "035420", buyCount: 2, sellCount: 9, buyWon: 300_000_000, sellWon: 3_100_000_000, netWon: -2_800_000_000, maxBuyWon: 120_000_000, maxSellWon: 290_000_000, lastPrice: 198_000, lastAt: kstSeconds("13:23:57"), tiers: [] },
  ];
  const events: WhaleEvent[] = [
    { id: 101, at: kstSeconds("13:24:08"), symbol: "000660", side: "buy", price: 214_500, quantity: 1630, amountWon: 350_000_000 },
    { id: 102, at: kstSeconds("13:24:02"), symbol: "068270", side: "buy", price: 185_300, quantity: 650, amountWon: 120_000_000 },
    { id: 103, at: kstSeconds("13:23:57"), symbol: "035420", side: "sell", price: 198_000, quantity: 1460, amountWon: 290_000_000 },
    { id: 104, at: kstSeconds("13:23:40"), symbol: "005930", side: "sell", price: 193_500, quantity: 930, amountWon: 180_000_000 },
  ];
  const msg: ServerMessage = { type: "whale_snapshot", watchedCount: 4, events, summaries };
  scenario.live.emit(msg);
}

function seedScreenerSample(scenario: Scenario): void {
  const existing = scenario.documents.screens();
  const sampleScreen: Screen = {
    id: "scr-2448",
    name: "신고가 돌파",
    markets: ["kospi", "kosdaq"],
    exclude: ["etf", "preferred"],
    conditions: [
      { kind: "new_high", period: "D", recentBars: 1, field: "high", n: 60 },
      { kind: "value_range", period: "D", recentBars: 1, field: "traded_value", min: 50_000, max: null },
    ],
  };
  scenario.documents.saveScreens({
    revision: existing.revision + 1,
    screens: [
      sampleScreen,
      { id: "scr-pullback", name: "눌림 대기", markets: ["kospi", "kosdaq"], exclude: [], conditions: [] },
    ],
  });
  screenerScenario(scenario, { status: readyStatus() });
}

const MATRIX_SCREENS = ["market", "heatmap", "flow", "etf", "etf-fund", "screener"] as const;
type MatrixScreen = (typeof MATRIX_SCREENS)[number];

interface MatrixCombo {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly theme: "dark" | "light";
}

const MATRIX_COMBOS: readonly MatrixCombo[] = [
  { id: "360-dark", width: 360, height: 844, theme: "dark" },
  { id: "360-light", width: 360, height: 844, theme: "light" },
  { id: "390-dark", width: 390, height: 844, theme: "dark" },
  { id: "390-light", width: 390, height: 844, theme: "light" },
];

const MATRIX_SLICES: readonly { readonly screen: MatrixScreen; readonly combos: readonly MatrixCombo[] }[] =
  MATRIX_SCREENS.map((screen) => ({ screen, combos: MATRIX_COMBOS }));

const INTERACTIVE_QUERY = [
  "button",
  "input",
  "select",
  "textarea",
  "[role='tab']",
  "[role='option']",
  "[role='switch']",
  "a[href]",
].join(",");

async function checkLayoutAndTargetHeights(page: Page, label: string): Promise<{
  readonly scrollWidth: number;
  readonly clientWidth: number;
  readonly checkedCount: number;
  readonly minHeight: number;
}> {
  const result = await page.evaluate(
    ({ selector }) => {
      const scrollWidth = document.documentElement.scrollWidth;
      const clientWidth = document.documentElement.clientWidth;
      const violations: string[] = [];
      let checkedCount = 0;
      let minHeight = Infinity;

      const hitsElement = (x: number, y: number, el: Element): boolean => {
        const cx = Math.max(0, Math.min(window.innerWidth - 1, x));
        const cy = Math.max(0, Math.min(window.innerHeight - 1, y));
        const top = document.elementsFromPoint(cx, cy)[0];
        return Boolean(top && (el.contains(top) || top.contains(el)));
      };

      for (const el of document.querySelectorAll(selector)) {
        if (el.closest("[inert]")) continue;
        if (el.matches(":disabled") || el.getAttribute("aria-disabled") === "true") continue;
        if (el.matches(".hm-tile")) continue;
        if (el.tagName === "A" && el.closest("p, li, .phone-mk-disc-row") !== null) continue;
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none" || Number(style.opacity) === 0) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) continue;
        const cx = Math.max(0, Math.min(window.innerWidth - 1, rect.left + rect.width / 2));
        const cy = Math.max(0, Math.min(window.innerHeight - 1, rect.top + rect.height / 2));
        if (!hitsElement(cx, cy, el)) continue;
        checkedCount += 1;
        minHeight = Math.min(minHeight, rect.height);
        if (rect.height < 43.5) {
          const text = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 32);
          const cls = typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
          violations.push(`${el.tagName.toLowerCase()}${cls}("${text}") ${Math.round(rect.width)}x${Math.round(rect.height)}`);
        }
      }

      return {
        scrollWidth,
        clientWidth,
        checkedCount,
        minHeight: Number.isFinite(minHeight) ? Math.round(minHeight * 10) / 10 : 44,
        violations,
      };
    },
    { selector: INTERACTIVE_QUERY },
  );

  expect(result.scrollWidth, `${label}: horizontal overflow`).toBeLessThanOrEqual(result.clientWidth);
  expect(result.violations, `${label}: interactive height < 44px`).toEqual([]);
  return {
    scrollWidth: result.scrollWidth,
    clientWidth: result.clientWidth,
    checkedCount: result.checkedCount,
    minHeight: result.minHeight,
  };
}

async function openMatrixScreen(page: Page, scenario: Scenario, screen: MatrixScreen): Promise<void> {
  switch (screen) {
    case "market":
      await page.goto("/market");
      await expect(page.getByTestId("phone-market-screen")).toBeVisible();
      await expect(page.getByTestId("phone-market-index-strip")).toBeVisible();
      return;
    case "heatmap":
      seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
      await page.goto("/heatmap?view=board");
      await expect(page.getByTestId("phone-heatmap-screen")).toBeVisible();
      await expect(page.locator(".hm-tile").first()).toBeVisible();
      return;
    case "flow":
      seedFlowData(scenario);
      const beforeWhales = scenario.live.messages.filter((m) => m.type === "subscribe_whales").length;
      await page.goto("/?screen=flow");
      await expect(page.getByTestId("phone-flow-screen")).toBeVisible();
      await pollSaved(
        () => scenario.live.messages.filter((m) => m.type === "subscribe_whales").length > beforeWhales,
      ).toBe(true);
      emitFlowWhales(scenario);
      await expect(page.getByTestId("flow-whale-groups")).toBeVisible();
      return;
    case "etf":
      await page.goto("/etf");
      await expect(page.getByTestId("phone-etf-screen")).toHaveAttribute("data-etf-mode", "market");
      await expect(page.getByRole("table", { name: "ETF 목록" })).toBeVisible();
      return;
    case "etf-fund":
      await page.goto("/etf?code=444200");
      await expect(page.getByTestId("phone-etf-screen")).toHaveAttribute("data-etf-mode", "fund");
      await expect(page.getByRole("table", { name: "구성 종목 목록" })).toBeVisible();
      return;
    case "screener":
      seedScreenerSample(scenario);
      await page.goto("/");
      await openPhonePlace(page, "조건검색");
      await expect(page.locator("aside[aria-label='조건검색']")).toBeVisible();
      await expect(page.locator("[data-phone-screener-table] tr[data-row]").first()).toBeVisible();
      return;
  }
}

test.use({ ...PHONE, clockStart: "20261109132400" });

test("AC1: 여섯 화면의 이름 줄과 보기 고르기를 확인하고 중복 탭 줄이 없다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  seedFlowData(scenario);
  seedScreenerSample(scenario);

  await page.goto("/market");
  await expect(page.getByTestId("phone-view-row").getByRole("tab")).toHaveText([
      "오늘",
      "시황",
      "캘린더",
      "히트맵",
      "수급",
      "업종",
      "등락",
      "ETF",
    ]);
  await expect(page.locator(".mk-nav")).toHaveCount(0);
  await expect(page.getByRole("tablist")).toHaveCount(1);

  await page.goto("/heatmap");
  await expect(phoneChoice(page, "히트맵 보기").getByRole("radio")).toHaveText([
    "목록",
    "지도",
    "주도섹터",
  ]);
  await expect(page.getByRole("tablist")).toHaveCount(1);

  await page.goto("/?screen=flow");
  await expect(phoneChoice(page, "수급 보기").getByRole("radio")).toHaveText([
    "흐름",
    "고래",
    "프로그램",
    "투자자",
  ]);
  await expect(page.getByRole("tablist")).toHaveCount(1);

  await page.goto("/etf");
  await expect(phoneChoice(page, "ETF 보기").getByRole("radio")).toHaveText([
    "상품",
    "함께 산 종목",
  ]);
  await expect(page.locator(".etf-scope-bar")).toHaveCount(0);
  await expect(page.getByRole("tablist")).toHaveCount(1);

  await page.goto("/etf?code=444200");
  await expect(phoneChoice(page, "ETF 상품 보기").getByRole("radio")).toHaveText([
    "구성",
    "바뀐 종목",
    "좌수 · 자금",
  ]);
  await expect(page.locator(".etf-scope-bar")).toHaveCount(0);
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "뒤로", exact: true })).toBeVisible();

  await page.goto("/");
  await openPhonePlace(page, "조건검색");
  await expect(phoneChoice(page, "조건검색 보기").getByRole("radio")).toHaveText([
    "결과",
    "조건",
    "내 조건식",
  ]);
  await expect(page.getByRole("tablist")).toHaveCount(1);
});

test("AC2·AC3: 시장은 고른 칸만 보이고 등락 분포 눈금 글자가 잘리지 않는다", async ({ page }) => {
  await page.goto("/market");
  await expect(page.getByTestId("phone-market-screen")).toBeVisible();
  await expect(page.getByTestId("phone-market-index-strip")).toBeVisible();
  await expect(page.getByTestId("phone-market-rotation")).toBeHidden();
  await expect(page.getByTestId("phone-breadth-distribution")).toBeHidden();
  await maybeShot(page, "market-flow.png");

  const flowScrollHeight = await page
    .locator('[data-testid="phone-market-screen"] .phone-shell-scroll')
    .evaluate((el) => el.scrollHeight);
  console.log(`MEASURE_MARKET_FLOW_HEIGHT=${flowScrollHeight}`);
  expect(flowScrollHeight).toBeLessThan(3500);

  const tabs = page.getByTestId("phone-view-row");
  await tabs.getByRole("tab", { name: "업종", exact: true }).click();
  await expect(page.getByTestId("phone-market-rotation")).toBeVisible();
  await expect(page.getByTestId("phone-market-index-strip")).toBeHidden();
  await expect(page.getByTestId("phone-breadth-distribution")).toBeHidden();
  await maybeShot(page, "market-rotation.png");

  await tabs.getByRole("tab", { name: "등락", exact: true }).click();
  await expect(page.getByTestId("phone-breadth-distribution")).toBeVisible();
  await expect(page.getByTestId("phone-market-index-strip")).toBeHidden();
  await expect(page.getByTestId("phone-market-rotation")).toBeHidden();
  await maybeShot(page, "market-breadth.png");

  const barHeights = await page.locator(".phone-mk-hist-btn").evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)));
  console.log(`MEASURE_BREADTH_BAR_HEIGHTS=${JSON.stringify(barHeights)}`);
  expect(barHeights).toHaveLength(9);
  expect(Math.min(...barHeights)).toBeGreaterThanOrEqual(44);

  const tickMetrics = await page.getByTestId("phone-breadth-tick").evaluateAll((nodes) => {
    const parentRect = nodes[0]?.parentElement?.getBoundingClientRect();
    return nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return {
        text: (node.textContent ?? "").trim(),
        scrollWidth: node.scrollWidth,
        clientWidth: node.clientWidth,
        left: Math.round(rect.left * 10) / 10,
        right: Math.round(rect.right * 10) / 10,
        parentLeft: parentRect ? Math.round(parentRect.left * 10) / 10 : 0,
        parentRight: parentRect ? Math.round(parentRect.right * 10) / 10 : 390,
      };
    });
  });
  console.log(`MEASURE_BREADTH_TICKS=${JSON.stringify(tickMetrics)}`);
  expect(tickMetrics).toHaveLength(8);
  for (let i = 0; i < tickMetrics.length; i += 1) {
    const tick = tickMetrics[i]!;
    expect(tick.scrollWidth, `tick ${tick.text} clipped`).toBeLessThanOrEqual(tick.clientWidth + 1);
    expect(tick.left, `tick ${tick.text} left overflow`).toBeGreaterThanOrEqual(tick.parentLeft - 4);
    expect(tick.right, `tick ${tick.text} right overflow`).toBeLessThanOrEqual(tick.parentRight + 4);
    if (i > 0) {
      expect(tick.left, `tick ${tick.text} overlaps previous`).toBeGreaterThanOrEqual(tickMetrics[i - 1]!.right - 1);
    }
  }
});

test("AC4·AC5: 히트맵 첫 타일이 보기 고르기 아래 82px 안에서 시작하고 늦은 자료의 시각과 상태가 한 번만 띄어 나온다", async ({ page, scenario }) => {
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  await page.goto("/heatmap?view=board");
  const firstTile = page.locator(".hm-tile").first();
  await expect(firstTile).toBeVisible();
  await maybeShot(page, "heatmap-board.png");

  const firstTileY = Math.round((await firstTile.boundingBox())!.y * 10) / 10;
  console.log(`MEASURE_HEATMAP_FIRST_TILE_Y=${firstTileY}`);
  const chooser = (await phoneChoice(page, "히트맵 보기").boundingBox())!;
  expect(firstTileY - (chooser.y + chooser.height)).toBeLessThanOrEqual(82);

  await phoneChoice(page, "히트맵 보기").getByRole("radio", { name: "목록", exact: true }).click();
  await expect(page.locator(".hm-phone-group-toggle").first()).toBeVisible();
  await maybeShot(page, "heatmap-list.png");

  const delayedAt = kstSeconds("12:54:00");
  scenario.on("/api/heatmap/board", () => {
    const memberOf = (code: string) => {
      const row = HEATMAP_TABLE[code];
      return row ? { symbol: code, name: HEATMAP_NAMES[code] ?? code, price: heatmapQuote(code, row).price, changeRate: row.rate, tradedMillionWon: row.traded } : null;
    };
    return { body: boardOf(scenario.documents.heatmapThemes(), memberOf, "rate", delayedAt) };
  });
  await page.goto("/heatmap");
  const status = page.getByTestId("phone-heatmap-status");
  await expect(status).toBeVisible();
  const statusText = (await status.innerText()).trim();
  console.log(`MEASURE_HEATMAP_DELAYED_STATUS=${statusText}`);
  const timeMatches = statusText.match(/\d{2}:\d{2}/g) ?? [];
  expect(timeMatches).toHaveLength(1);
  expect(statusText).toContain(" · ");
  expect(statusText).toContain("30분 전");
  expect(statusText).not.toMatch(/마지막\s*\d{2}:\d{2}(?::\d{2})?시세/);
  await maybeShot(page, "heatmap-late.png");
});

test("AC6: 시장 수급에 거래원·마지막 본 종목 자료가 없고 고래 칸이 셋으로 묶여 금액을 보인다", async ({ page, scenario }) => {
  seedFlowData(scenario);
  await page.goto("/?screen=stock&code=000660");
  await expect(page.locator('[data-phone-pane="stock"]')).toBeVisible();

  await page.goto("/?screen=flow");
  await pollSaved(() => scenario.live.messages.some((m) => m.type === "subscribe_whales")).toBe(true);
  emitFlowWhales(scenario);

  const groups = page.getByTestId("flow-whale-groups");
  await expect(groups).toBeVisible();
  await expect(groups).toContainText("둘 다 매수");
  await expect(groups).toContainText("엇갈림");
  await expect(groups).toContainText("둘 다 매도");
  await expect(groups.locator('[data-symbol="000660"]')).toContainText("+31.0");
  await expect(groups.locator('[data-symbol="035420"]')).toContainText("−28.0");
  await maybeShot(page, "flow-whale.png");

  const tabs = phoneChoice(page, "수급 보기");
  await tabs.getByRole("radio", { name: "프로그램", exact: true }).click();
  await expect(page.getByTestId("flow-program-section")).toBeVisible();
  await expect(page.getByTestId("flow-program-active-symbol")).toHaveCount(0);
  await maybeShot(page, "flow-program.png");

  await tabs.getByRole("radio", { name: "투자자", exact: true }).click();
  await expect(page.getByTestId("flow-investors-section")).toBeVisible();
  await expect(page.getByTestId("flow-investors-actors")).toHaveCount(0);
  await expect(page.getByTestId("flow-investors-recent")).toBeVisible();
  await maybeShot(page, "flow-investors.png");

  expect(scenario.requests.some((r) => /\/brokers(\?|$)/.test(r.url()))).toBe(false);
  expect(scenario.requests.some((r) => /\/investor-days/.test(r.url()))).toBe(false);
});

test("AC7: ETF 상품에서 종목 줄을 누르면 담은 다른 ETF가 나오고 역추적 단추와 마우스 문구가 없다", async ({ page }) => {
  await page.goto("/etf");
  await expect(page.getByRole("table", { name: "ETF 목록" })).toBeVisible();
  await maybeShot(page, "etf-list.png");

  await page.goto("/etf?tab=flows");
  await expect(page.getByTestId("phone-etf-screen")).toHaveAttribute("data-etf-tab", "list");
  await expect(page.getByRole("table", { name: "ETF 목록" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /5일 유입/ })).toHaveAttribute("aria-sort", "descending");
  expect(await page.getByTestId("phone-etf-screen").innerText()).not.toContain("행 클릭");
  await maybeShot(page, "etf-flows.png");

  await phoneChoice(page, "ETF 보기").getByRole("radio", { name: "함께 산 종목", exact: true }).click();
  await expect(page.getByRole("table", { name: /여러 ETF가 함께/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /역추적/ })).toHaveCount(0);
  await maybeShot(page, "etf-acc.png");

  await page.goto("/etf?code=444200");
  await expect(page.getByRole("table", { name: "구성 종목 목록" })).toBeVisible();
  await expect(page.getByRole("button", { name: /역추적/ })).toHaveCount(0);
  const fundText = await page.getByTestId("phone-etf-screen").innerText();
  expect(fundText).not.toContain("행 클릭");
  expect(fundText).not.toContain("올리면");
  await maybeShot(page, "etf-fund-holdings.png");

  await page.getByRole("table", { name: "구성 종목 목록" }).getByRole("button", { name: /삼성전자/ }).click();
  const reverseList = page.getByRole("list", { name: "담은 ETF 목록" });
  await expect(reverseList).toBeVisible();
  await expect(reverseList).toContainText("KODEX 반도체");
  expect(await page.getByTestId("phone-etf-screen").innerText()).not.toContain("행 클릭");
});

test("AC8: 조건검색 결과 위 한 줄 조건과 단일 조건 시트 편집 중 실시간 맞는 종목 수를 확인한다", async ({ page, scenario }) => {
  seedScreenerSample(scenario);
  scenario.on(
    (url, req) => req.method() === "POST" && url.pathname === "/api/screener/run",
    (req) => {
      const parsed = (req.postDataJSON() ?? {}) as { conditions?: Array<{ min?: number | null }> };
      const traded = parsed.conditions?.find((c) => typeof c.min === "number");
      const base = allResult();
      if (traded && (traded.min ?? 0) >= 100_000) {
        return { body: { ...base, rows: base.rows.slice(0, 2) } };
      }
      return { body: base };
    },
  );

  await page.goto("/");
  await openPhonePlace(page, "조건검색");
  const summary = page.getByTestId("phone-screener-condition-summary");
  await expect(summary).toBeVisible();
  await expect(summary).toContainText("60일");
  await expect(summary).toContainText("거래대금");
  await expect(page.locator("[data-phone-screener-table] tr[data-row]").first()).toBeVisible();
  await maybeShot(page, "screener-results.png");

  await phoneChoice(page, "조건검색 보기").getByRole("radio", { name: "조건", exact: true }).click();
  await expect(page.getByTestId("phone-screener-conditions-pane")).toBeVisible();
  await maybeShot(page, "screener-conditions.png");

  await page.getByTestId("phone-screener-cond-item").filter({ hasText: "거래대금" }).click();
  const condSheet = page.getByTestId("phone-screener-cond-sheet");
  await expect(condSheet).toBeVisible();
  await expect(condSheet.getByTestId("phone-screener-sheet-done")).toContainText("4종목 보기");
  await maybeShot(page, "screener-cond-sheet.png");

  const minToken = condSheet.getByRole("button", { name: /하한|최소/ }).first();
  await fillNumber(minToken, "100000");
  await expect(condSheet.getByTestId("phone-screener-sheet-done")).toContainText("2종목 보기");
  await condSheet.getByTestId("phone-screener-sheet-done").click();
  await expect(condSheet).toBeHidden();
});

test("AC10: 6개 화면 × 4개 조합 매트릭스가 빠짐없이 구성되고 각 그룹 크기가 4 이하다", () => {
  expect(MATRIX_SLICES.map((s) => s.screen)).toEqual([...MATRIX_SCREENS]);
  for (const slice of MATRIX_SLICES) {
    expect(slice.combos.length).toBeLessThanOrEqual(4);
    expect(slice.combos.map((c) => c.id)).toEqual(["360-dark", "360-light", "390-dark", "390-light"]);
  }
});

for (const slice of MATRIX_SLICES) {
  test(`AC10: ${slice.screen} 화면이 360·390 × 다크·라이트 4조합에서 가로 넘침 없이 44px 터치 높이를 지킨다`, async ({ page, scenario }) => {
    await page.goto("/");
    for (const combo of slice.combos) {
      await page.setViewportSize({ width: combo.width, height: combo.height });
      await page.evaluate((theme) => {
        localStorage.setItem("vally.theme", theme === "dark" ? "editorial-dark" : "editorial-light");
      }, combo.theme);
      await openMatrixScreen(page, scenario, slice.screen);
      await expect(page.locator("html")).toHaveAttribute("data-theme", combo.theme);
      const metrics = await checkLayoutAndTargetHeights(page, `${slice.screen}@${combo.id}`);
      console.log(
        `MEASURE_AC10 ${slice.screen}@${combo.id} scroll=${metrics.scrollWidth}/${metrics.clientWidth} targets=${metrics.checkedCount} minH=${metrics.minHeight}`,
      );
    }
  });
}
