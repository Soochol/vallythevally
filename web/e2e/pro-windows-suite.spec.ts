import type { Locator } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { DENSITY_STORAGE_KEY } from "../src/persist/density";
import { activateWindowById, DEFAULT_LAYOUT_ID, expect, test } from "./harness";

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

  const tmWin = page.getByTestId("tape-matrix-window");
  await tmWin.getByRole("button", { name: "3열", exact: true }).click();
  await expect(tmWin.getByTestId("tape-matrix-grid")).toHaveAttribute("data-cols", "3");

  await tmWin.getByTestId("tape-add-btn").click();
  const searchInput = page.getByTestId("tape-add-popover").getByRole("textbox", { name: "종목 검색" });
  await searchInput.fill("042700");
  await searchInput.press("Enter");
  const tapeCard = tmWin.getByTestId("tape-card-042700");
  await expect(tapeCard).toBeVisible();
  const cardBorderBefore = await tapeCard.evaluate((el) => getComputedStyle(el).borderColor);
  await tapeCard.hover();
  await expect(tapeCard).toHaveCSS("border-color", cardBorderBefore);

  const beforeInvalidCount = await tmWin.locator('[data-testid^="tape-card-"]').count();
  await searchInput.fill("999999");
  await searchInput.press("Enter");
  await expect(page.getByText("없는 종목코드입니다")).toBeVisible();
  expect(await tmWin.locator('[data-testid^="tape-card-"]').count()).toBe(beforeInvalidCount);
  await page.keyboard.press("Escape");

  await tmWin.getByRole("button", { name: "4열", exact: true }).click();
  await tmWin.evaluate((el) => {
    const target = el as HTMLElement;
    target.style.width = "360px";
    target.style.maxWidth = "360px";
  });
  await expect(tmWin.getByTestId("tape-matrix-grid")).toHaveAttribute("data-effective-cols", "2");
  await tmWin.getByTestId("tape-settings-btn").click();
  await expect(page.getByTestId("tape-settings-popover").getByRole("button", { name: "4열", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  const headOverflow = await tmWin.locator(".tm-head").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(headOverflow).toBeLessThanOrEqual(0);
  const cardOverflow = await tmWin.getByTestId("tape-card-042700").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(cardOverflow).toBeLessThanOrEqual(0);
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
  scenario.on("/api/rankings", (request) => {
    const body = request.postDataJSON() as { ranking?: { kind?: string } } | null;
    const kind = body?.ranking?.kind;
    const figures =
      kind === "volumeSurge"
        ? { kind: "volumeSurge", surgeRate: 280.4, surgeVolume: 1_200_000, volume: 2_000_000 }
        : kind === "program"
          ? { kind: "netAmounts", net: 150_000_000_000, buy: 180_000_000_000, sell: 30_000_000_000 }
          : kind === "gainers"
            ? { kind: "movers", priceChange: 1_400, volume: 2_000_000 }
            : { kind: "tradeAmount", tradeAmount: 150_000_000_000, volume: 2_000_000, placesGained: 1 };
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

  await activateWindowById(page, "ranking");
  expect((await measure(page.getByTestId("ranking-window").locator(".rk-row").first())).height).toBe(32);
  expect((await measure(page.getByTestId("ranking-window").locator(".rk-table thead th").first())).height).toBe(26);
  expect(await measure(page.getByTestId("ranking-row").first().locator("td").first())).toEqual({ height: 32, fontSize: 13 });

  await activateWindowById(page, "scanner");
  expect((await measure(page.getByTestId("scanner-window").locator(".scn-head"))).height).toBe(32);
  expect((await measure(page.getByTestId("scanner-window").locator(".scn-colhead"))).height).toBe(26);
  expect(await measure(page.getByTestId("scanner-row-005930"))).toEqual({ height: 24, fontSize: 13 });

  await activateWindowById(page, "themes");
  expect((await measure(page.getByTestId("themes-window").locator(".thm-head"))).height).toBe(32);
  expect(await measure(page.getByTestId("theme-row-100"))).toEqual({ height: 32, fontSize: 13 });

  await activateWindowById(page, "whale");
  scenario.live.emit({
    type: "whale_snapshot",
    events: [{ id: 1, at: 1_764_200_000, symbol: "005930", side: "buy", price: 70_000, quantity: 3_000, amountWon: 210_000_000 }],
    summaries: [{ symbol: "005930", buyCount: 3, sellCount: 1, buyWon: 630_000_000, sellWon: 120_000_000, netWon: 510_000_000, maxBuyWon: 210_000_000, maxSellWon: 120_000_000, lastPrice: 70_000, lastAt: 1_764_200_000 }],
    watchedCount: 1,
  });
  const whaleWin = page.getByTestId("whale-window");
  const whaleRow = page.getByTestId("whale-stream-table").locator("tbody tr").first();
  expect((await measure(whaleWin.locator(".wh-head"))).height).toBe(32);
  expect((await measure(whaleWin.locator(".wh-table thead th").first())).height).toBe(26);
  expect(await measure(whaleRow)).toEqual({ height: 24, fontSize: 13 });
  await expect(whaleRow.locator("td").nth(1)).toHaveText("삼성전자");
  await expect(whaleRow.getByTestId("whale-cum-cell")).toContainText("+5.1억");

  await activateWindowById(page, "tape_matrix");
  expect((await measure(page.getByTestId("tape-matrix-window").locator(".tm-head"))).height).toBe(32);

  await page.evaluate((key) => {
    localStorage.setItem(key, "compact");
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: "compact" }));
  }, DENSITY_STORAGE_KEY);
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");

  await activateWindowById(page, "ranking");
  expect((await measure(page.getByTestId("ranking-window").locator(".rk-row").first())).height).toBe(32);
  expect((await measure(page.getByTestId("ranking-window").locator(".rk-table thead th").first())).height).toBe(24);
  expect(await measure(page.getByTestId("ranking-row").first().locator("td").first())).toEqual({ height: 28, fontSize: 13 });

  await activateWindowById(page, "scanner");
  expect((await measure(page.getByTestId("scanner-window").locator(".scn-head"))).height).toBe(32);
  expect((await measure(page.getByTestId("scanner-window").locator(".scn-colhead"))).height).toBe(24);
  expect(await measure(page.getByTestId("scanner-row-005930"))).toEqual({ height: 21, fontSize: 13 });

  await activateWindowById(page, "themes");
  expect((await measure(page.getByTestId("themes-window").locator(".thm-head"))).height).toBe(32);
  expect(await measure(page.getByTestId("theme-row-100"))).toEqual({ height: 28, fontSize: 13 });

  await activateWindowById(page, "whale");
  expect((await measure(whaleWin.locator(".wh-head"))).height).toBe(32);
  expect((await measure(whaleWin.locator(".wh-table thead th").first())).height).toBe(24);
  expect(await measure(whaleRow)).toEqual({ height: 21, fontSize: 13 });

  await activateWindowById(page, "tape_matrix");
  expect((await measure(page.getByTestId("tape-matrix-window").locator(".tm-head"))).height).toBe(32);
});

test("스캐너는 근거 있는 신호·300px 머리 무넘침·미상장 알림·갱신 실패 유지를 지킨다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    ...layout.windows,
    { id: "scanner", link: null, kind: "scanner" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  let volCalls = 0;
  scenario.on("/api/rankings", (request) => {
    const body = request.postDataJSON() as { ranking?: { kind?: string } } | null;
    const kind = body?.ranking?.kind;
    if (kind === "volumeSurge") {
      volCalls += 1;
      if (volCalls > 1) {
        return {
          status: 503,
          body: { error: { code: "kiwoom_unavailable", message: "조회 실패", reason: null, retryAt: null, manualActionRequired: false } },
        };
      }
      return {
        status: 200,
        body: {
          source: "kiwoom",
          fetchedAt: 1_764_200_000,
          rows: [
            { rank: 1, code: "005930", name: "삼성전자", listed: true, price: 70_000, changeRate: 3.1, figures: { kind: "volumeSurge", surgeRate: 280.4, surgeVolume: 1_200_000, volume: 12_345_678 } },
            { rank: 2, code: "999001", name: "미상장", listed: false, price: null, changeRate: null, figures: { kind: "volumeSurge", surgeRate: 120.0, surgeVolume: 100_000, volume: 200_000 } },
          ],
          hidden: 0,
          end: true,
          limited: false,
        },
      };
    }
    if (kind === "program") {
      return {
        status: 200,
        body: {
          source: "kiwoom",
          fetchedAt: 1_764_200_000,
          rows: [
            { rank: 1, code: "000660", name: "SK하이닉스", listed: true, price: 196_000, changeRate: 1.5, figures: { kind: "netAmounts", net: 123_400_000_000, buy: 150_000_000_000, sell: 26_600_000_000 } },
          ],
          hidden: 0,
          end: true,
          limited: false,
        },
      };
    }
    return {
      status: 200,
      body: { source: "kiwoom", fetchedAt: 1_764_200_000, rows: [], hidden: 0, end: true, limited: false },
    };
  });

  await page.clock.install({ time: scenario.now });
  await page.goto("/");
  await activateWindowById(page, "scanner");

  const samsung = page.getByTestId("scanner-row-005930");
  await expect(samsung).toBeVisible();
  await expect(samsung).toContainText("거래급증");
  await expect(samsung).toContainText("1,235만");
  await expect(samsung).toContainText("급증률 280.40%");

  const hynix = page.getByTestId("scanner-row-000660");
  await expect(hynix).toContainText("프로그램");
  await expect(hynix).toContainText("+1,234억");

  const unlisted = page.getByTestId("scanner-row-999001");
  await expect(unlisted).toContainText("—");
  await unlisted.click();
  await expect(page.getByText("차트로 열 수 없는 종목입니다")).toBeVisible();

  await page.getByTestId("scanner-window").evaluate((el) => {
    el.style.width = "300px";
  });
  const headOverflow = await page.getByTestId("scanner-window").locator(".scn-head").evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(headOverflow.scrollWidth).toBeLessThanOrEqual(headOverflow.clientWidth);

  await page.clock.fastForward(11_000);
  await expect(page.getByTestId("scanner-failure")).toBeVisible();
  await expect(samsung).toBeVisible();
});

test("테마 리더보드는 갱신 실패 유지·주도 표지·누락 안내·300px 비율 무넘침을 지킨다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    ...layout.windows,
    { id: "themes", link: null, kind: "themes" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  let themeCalls = 0;
  scenario.on("/api/kiwoom-themes", () => {
    themeCalls += 1;
    if (themeCalls > 1) {
      return {
        status: 500,
        body: { error: { code: "internal", message: "일시 오류", reason: null, retryAt: null, manualActionRequired: false } },
      };
    }
    return {
      status: 200,
      body: {
        periodDays: 1,
        fetchedAt: 1_764_200_000,
        themes: [
          { code: "319", name: "조선기자재", stockCount: 345, changeRate: 3.21, periodReturn: 8.0, rising: 120, falling: 180, leaders: ["한화오션"] },
        ],
        pages: 2,
        complete: false,
        skipped: 3,
      },
    };
  });
  scenario.on("/api/kiwoom-themes/319", () => ({
    status: 200,
    body: {
      code: "319",
      periodDays: 1,
      fetchedAt: 1_764_200_000,
      members: [
        { symbol: "010140", name: "삼성중공업", price: 12_000, changeRate: 5.5, periodReturn: 6.0, volume: 1_200_000, limit: "none" },
        { symbol: "042660", name: "한화오션", price: 42_000, changeRate: 2.1, periodReturn: 4.0, volume: 900_000, limit: "none" },
      ],
    },
  }));

  await page.clock.install({ time: scenario.now });
  await page.goto("/");
  await activateWindowById(page, "themes");

  const win = page.getByTestId("themes-window");
  const row = win.getByTestId("theme-row-319");
  await expect(row).toBeVisible();
  await expect(win).toContainText("일부만 받음 · 3개 빠짐");
  await expect(win.getByTestId("themes-live-status")).toBeVisible();

  await row.click();
  await expect(win.getByTestId("theme-member-010140").locator(".ui-badge")).toHaveText("1");
  await expect(win.getByTestId("theme-member-010140").locator(".ui-badge")).toHaveAttribute("data-tone", "neutral");
  await expect(win.getByTestId("theme-member-042660").locator(".ui-badge")).toHaveText("주도");
  await expect(win.getByTestId("theme-member-042660").locator(".ui-badge")).toHaveAttribute("data-tone", "accent");

  await win.evaluate((el) => {
    const target = el as HTMLElement;
    target.style.width = "300px";
    target.style.maxWidth = "300px";
  });
  const rowOverflow = await row.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(rowOverflow).toBeLessThanOrEqual(0);

  await page.clock.fastForward(46_000);
  await expect(win.getByTestId("themes-stale")).toBeVisible();
  await expect(row).toBeVisible();
});
