import type { Locator } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { DENSITY_STORAGE_KEY } from "../src/persist/density";
import { whaleSummaryOf } from "../src/test/whaleSummary";
import { boardTheme, themeBoardOf } from "./fixtures/heatmap-data";
import { activateWindowById, DEFAULT_LAYOUT_ID, expect, test } from "./harness";
import { addWindow } from "./workspace-overview";

test("신규 창 2종(테마·미니그리드)을 창 더하기에서 열고 미니그리드 열·종목을 편집한다", async ({ page, scenario }) => {
  scenario.on("/api/symbols/042700", () => ({
    status: 200,
    body: {
      code: "042700",
      name: "한미반도체",
      market: "kospi",
      kind: "common",
      sector: null,
      nxtEligible: false,
      tickSize: 100,
      listed: true,
    },
  }));
  for (const code of ["005930", "000660", "035420", "035720", "042700"]) {
    scenario.on(`/api/symbols/${code}/order-book`, () => ({
      status: 200,
      body: {
        symbol: code,
        venue: "krx",
        t: 1_764_200_000,
        asks: [],
        bids: [],
        totalAsk: 0,
        totalBid: 0,
        expected: null,
        afterHours: null,
      },
    }));
  }
  await page.goto("/chart");
  await addWindow(page, "테마 리더보드");
  await expect(page.getByTestId("themes-window")).toBeVisible();

  await addWindow(page, "호가 미니 그리드");
  await expect(page.getByTestId("tape-matrix-window")).toBeVisible();

  const tmWin = page.getByTestId("tape-matrix-window");
  await expect(tmWin.locator('[data-tape-cell][data-state="empty"]')).toHaveCount(4);
  await page.getByTestId("tape-array-btn").click();
  await page.getByTestId("tape-array-3x2").click();
  await expect(tmWin.getByTestId("tape-matrix-grid")).toHaveAttribute("data-cols", "3");
  await expect(tmWin.locator("[data-tape-cell]")).toHaveCount(6);

  await tmWin.getByTestId("tape-cell-0").click();
  const searchDialog = page.getByRole("dialog");
  const searchInput = searchDialog.getByRole("combobox", { name: "종목 검색" });
  await searchInput.fill("035420");
  await expect(searchDialog.getByRole("option").filter({ hasText: "035420" })).toHaveAttribute("aria-disabled", "false");
  await searchInput.press("Enter");
  const tapeCard = tmWin.getByTestId("tape-cell-0");
  await expect(tapeCard).toHaveAttribute("data-code", "035420");
  await expect(searchDialog).toHaveCount(0);
  await tmWin.getByTestId("tape-cell-1").click();
  const filledBeforeInvalid = await tmWin.locator('[data-tape-cell][data-state="filled"]').count();
  await searchInput.fill("999999");
  await expect(searchDialog.getByRole("option")).toHaveCount(0);
  await searchInput.press("Enter");
  expect(await tmWin.locator('[data-tape-cell][data-state="filled"]').count()).toBe(filledBeforeInvalid);
  await page.keyboard.press("Escape");
  await expect(searchDialog).toHaveCount(0);

  const cardBoxBefore = await tapeCard.boundingBox();
  await tapeCard.hover();
  await expect(tapeCard).toHaveCSS("border-top-width", "0px");
  expect(await tapeCard.boundingBox()).toEqual(cardBoxBefore);

  await tmWin.evaluate((el) => {
    const target = el as HTMLElement;
    target.style.width = "360px";
    target.style.maxWidth = "360px";
  });
  await expect(tmWin.getByTestId("tape-matrix-grid")).toHaveAttribute("data-cols", "3");
  await expect(tmWin.locator("[data-tape-cell]")).toHaveCount(6);
  const headOverflow = await page.getByTestId("tape-matrix-toolbar").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(headOverflow).toBeLessThanOrEqual(0);
  const cardOverflow = await tmWin.getByTestId("tape-cell-0").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(cardOverflow).toBeLessThanOrEqual(0);
});

test("매매 복기 전용 페이지(/journal)가 네비게이션과 직접 경로로 열린다", async ({ page }) => {
  await page.goto("/journal");
  await expect(page.getByRole("main", { name: "매매 복기", exact: true })).toBeVisible();
  await expect(page.getByTestId("journal-page")).toBeVisible();
});

test("순위·테마·고래·미니그리드 창의 머리·열 머리·줄 높이와 글자 크기가 공통 규격을 따른다", async ({ page, scenario }) => {
  await page.addInitScript((key) => localStorage.setItem(key, "regular"), DENSITY_STORAGE_KEY);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    ...layout.windows,
    { id: "ranking", link: null, kind: "ranking", ranking: { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: false, preferred: false }, excludeManaged: false } },
    { id: "themes", link: null, kind: "themes" },
    { id: "whale", link: null, kind: "whale" },
    { id: "tape_matrix", link: null, kind: "tape_matrix" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.on("/api/rankings", () => {
    const figures = { kind: "tradeAmount", tradeAmount: 150_000_000_000, volume: 2_000_000, placesGained: 1 };
    return {
      status: 200,
      body: {
        source: "kiwoom",
        fetchedAt: 1_764_200_000,
        rows: [
          { rank: 1, code: "005930", name: "삼성전자", listed: true, price: 70_000, changeRate: 2.1, figures },
        ],
        hidden: 0,
        end: true,
        limited: false,
      },
    };
  });
  scenario.on("/api/heatmap/board", () => ({ body: themeBoardOf([boardTheme("100", "반도체", 3.1)]) }));
  for (const code of ["005930", "000660", "035420", "035720"]) {
    scenario.on(`/api/symbols/${code}/order-book`, () => ({
      status: 200,
      body: { symbol: code, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null },
    }));
  }

  const measure = async (locator: Locator) => {
    await expect(locator).toBeVisible();
    return locator.evaluate((el) => ({
      height: Math.round(el.getBoundingClientRect().height),
      fontSize: parseFloat(getComputedStyle(el).fontSize),
    }));
  };

  await page.goto("/chart");

  await activateWindowById(page, "ranking");
  expect((await measure(page.locator(".rk-pick"))).height).toBe(28);
  expect(await measure(page.getByTestId("ranking-row").first().locator("td.rk-name"))).toEqual({ height: 52, fontSize: 14 });

  await activateWindowById(page, "themes");
  expect((await measure(page.getByTestId("themes-window").locator(".thm-bar"))).height).toBe(32);
  expect(await measure(page.getByTestId("theme-row-100"))).toEqual({ height: 52, fontSize: 14 });

  await activateWindowById(page, "whale");
  scenario.live.emit({
    type: "whale_snapshot",
    events: [{ id: 1, at: 1_764_200_000, symbol: "005930", side: "buy", price: 70_000, quantity: 3_000, amountWon: 210_000_000 }],
    summaries: [whaleSummaryOf("005930", [210_000_000, 210_000_000, 210_000_000, -120_000_000].map((signedWon) => ({ at: 1_764_200_000, signedWon })))],
    watchedCount: 1,
  });
  const whaleWin = page.getByTestId("whale-window");
  const whaleRow = page.getByTestId("whale-table").locator("tbody tr").first();
  expect((await measure(whaleWin.locator(".win-toolbar"))).height).toBe(32);
  expect((await measure(whaleWin.locator(".wh-table thead th").first())).height).toBe(26);
  expect(await measure(whaleRow)).toEqual({ height: 52, fontSize: 14 });
  await expect(whaleRow.locator(".wh-name")).toHaveText("삼성전자");
  await expect(whaleRow.getByTestId("whale-net")).toContainText("+5.1억");

  await activateWindowById(page, "tape_matrix");
  expect((await measure(page.getByTestId("tape-matrix-toolbar"))).height).toBe(24);

  await page.evaluate((key) => {
    localStorage.setItem(key, "compact");
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: "compact" }));
  }, DENSITY_STORAGE_KEY);
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");

  await activateWindowById(page, "ranking");
  expect((await measure(page.locator(".rk-pick"))).height).toBe(28);
  expect(await measure(page.getByTestId("ranking-row").first().locator("td.rk-name"))).toEqual({ height: 46, fontSize: 14 });

  await activateWindowById(page, "themes");
  expect((await measure(page.getByTestId("themes-window").locator(".thm-bar"))).height).toBe(32);
  expect(await measure(page.getByTestId("theme-row-100"))).toEqual({ height: 46, fontSize: 14 });

  await activateWindowById(page, "whale");
  expect((await measure(whaleWin.locator(".win-toolbar"))).height).toBe(32);
  expect((await measure(whaleWin.locator(".wh-table thead th").first())).height).toBe(22);
  expect(await measure(whaleRow)).toEqual({ height: 46, fontSize: 14 });

  await activateWindowById(page, "tape_matrix");
  expect((await measure(page.getByTestId("tape-matrix-toolbar"))).height).toBe(24);
});
