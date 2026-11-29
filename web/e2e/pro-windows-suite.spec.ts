import type { Locator } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { DENSITY_STORAGE_KEY } from "../src/persist/density";
import { DEFAULT_LAYOUT_ID, expect, test } from "./harness";

test("신규 창 3종(스캐너·테마·미니그리드)을 창 더하기에서 열고 미니그리드 열·종목을 편집한다", async ({ page, scenario }) => {
  scenario.on("/api/rankings", () => ({
    status: 200,
    body: {
      source: "kiwoom",
      fetchedAt: 1_764_200_000,
      rows: [],
      hidden: 0,
      end: true,
      limited: false,
    },
  }));
  scenario.on("/api/kiwoom-themes", () => ({
    status: 200,
    body: {
      periodDays: 1,
      fetchedAt: 1_764_200_000,
      themes: [],
      pages: 1,
      complete: true,
      skipped: 0,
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
  await page.goto("/");
  await page.getByRole("button", { name: "창 더하기", exact: true }).click();
  await page.getByRole("menuitem", { name: "실시간 스캐너" }).click();
  await expect(page.getByTestId("scanner-window")).toBeVisible();

  await page.getByRole("button", { name: "창 더하기", exact: true }).click();
  await page.getByRole("menuitem", { name: "테마 리더보드" }).click();
  await expect(page.getByTestId("themes-window")).toBeVisible();

  await page.getByRole("button", { name: "창 더하기", exact: true }).click();
  await page.getByRole("menuitem", { name: "호가 미니 그리드" }).click();
  await expect(page.getByTestId("tape-matrix-window")).toBeVisible();

  await page.getByRole("button", { name: "3열", exact: true }).click();
  await expect(page.getByTestId("tape-matrix-grid")).toHaveAttribute("data-cols", "3");

  await page.getByLabel("종목코드 추가").fill("042700");
  await page.getByRole("button", { name: "추가", exact: true }).click();
  await expect(page.getByTestId("tape-card-042700")).toBeVisible();
});

test("매매 복기 전용 페이지(/journal)가 네비게이션과 직접 경로로 열린다", async ({ page, scenario }) => {
  scenario.on(
    (url) => url.pathname === "/api/trading/executions/history",
    () => ({
      status: 200,
      body: {
        accountRef: "acc-1",
        today: "2026-11-27",
        from: "2026-11-01",
        to: "2026-11-30",
        days: [],
        pendingDays: 0,
      },
    }),
  );
  scenario.on(
    (url) => url.pathname === "/api/trading/executions/forensics",
    () => ({
      status: 200,
      body: {
        date: "20261127",
        account: "acc-1",
        items: [],
      },
    }),
  );
  await page.goto("/journal");
  await expect(page.getByRole("main", { name: "매매 복기", exact: true })).toBeVisible();
  await expect(page.getByTestId("journal-page")).toBeVisible();
});

test("순위·스캐너·테마·고래·미니그리드 창의 머리·열 머리·줄 높이와 글자 크기가 공통 규격을 따른다", async ({ page, scenario }) => {
  await page.addInitScript((key) => localStorage.setItem(key, "regular"), DENSITY_STORAGE_KEY);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    ...layout.windows,
    { id: "ranking", link: null, kind: "ranking", ranking: { kind: "tradeAmount", market: "all", venue: "combined", excludes: { etfEtn: false, preferred: false }, excludeManaged: false } },
    { id: "scanner", link: null, kind: "scanner" },
    { id: "themes", link: null, kind: "themes" },
    { id: "whale", link: null, kind: "whale" },
    { id: "tape_matrix", link: null, kind: "tape_matrix" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.on("/api/rankings", () => ({
    status: 200,
    body: {
      source: "kiwoom",
      fetchedAt: 1_764_200_000,
      rows: [
        { rank: 1, code: "005930", name: "삼성전자", listed: true, price: 70_000, changeRate: 2.1, figures: { kind: "tradeAmount", tradeAmount: 150_000_000_000, volume: 2_000_000, places: 1 } },
      ],
      hidden: 0,
      end: true,
      limited: false,
    },
  }));
  scenario.on("/api/kiwoom-themes", () => ({
    status: 200,
    body: {
      periodDays: 1,
      fetchedAt: 1_764_200_000,
      themes: [{ code: "100", name: "반도체", changeRate: 3.1, stockCount: 10, rising: 8, falling: 2 }],
      pages: 1,
      complete: true,
      skipped: 0,
    },
  }));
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

  await page.goto("/");

  await page.locator('[role=tab][data-window-id="ranking"]').click();
  expect((await measure(page.getByTestId("ranking-window").locator(".rk-row").first())).height).toBe(32);
  expect((await measure(page.getByTestId("ranking-window").locator(".rk-table thead th").first())).height).toBe(24);
  expect(await measure(page.getByTestId("ranking-row").first().locator("td").first())).toEqual({ height: 34, fontSize: 13 });

  await page.locator('[role=tab][data-window-id="scanner"]').click();
  expect((await measure(page.getByTestId("scanner-window").locator(".scn-head"))).height).toBe(32);
  expect((await measure(page.getByTestId("scanner-window").locator(".scn-colhead"))).height).toBe(24);
  expect(await measure(page.getByTestId("scanner-row-005930"))).toEqual({ height: 34, fontSize: 13 });

  await page.locator('[role=tab][data-window-id="themes"]').click();
  expect((await measure(page.getByTestId("themes-window").locator(".thm-head"))).height).toBe(32);
  expect(await measure(page.getByTestId("theme-row-100"))).toEqual({ height: 34, fontSize: 13 });

  await page.locator('[role=tab][data-window-id="whale"]').click();
  scenario.live.emit({
    type: "whale_snapshot",
    events: [{ id: 1, at: 1_764_200_000, symbol: "005930", side: "buy", price: 70_000, quantity: 3_000, amountWon: 210_000_000 }],
    summaries: [{ symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 210_000_000, sellWon: 0, netWon: 210_000_000, lastPrice: 70_000, lastAt: 1_764_200_000 }],
    watchedCount: 1,
  });
  expect((await measure(page.getByTestId("whale-window").locator(".wh-head"))).height).toBe(32);
  expect((await measure(page.getByTestId("whale-window").locator(".wh-table thead th").first())).height).toBe(24);
  expect(await measure(page.getByTestId("whale-stream-table").locator("tbody tr").first())).toEqual({ height: 24, fontSize: 13 });

  await page.locator('[role=tab][data-window-id="tape_matrix"]').click();
  expect((await measure(page.getByTestId("tape-matrix-window").locator(".tm-head"))).height).toBe(32);
});
