import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { ServerMessage } from "../src/api/generated/ServerMessage";
import { activateWindowById, cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test } from "./harness";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const addButton = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "창 더하기" });
const kindItem = (page: Page, name: string) => page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: new RegExp(`^${name}`) });

test("고래 체결 단일 표는 1천 프리셋·커스텀 금액·종목명 전용 표기·당일 전량 누적 열·호버 툴팁·차트 연동을 지원한다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await addButton(page).click();
  await kindItem(page, "고래 체결").click();
  await expect(page.getByTestId("whale-window")).toBeVisible();
  await pollSaved(() => scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.some((w) => w.kind === "whale")).toBe(true);

  const snapshot: ServerMessage = {
    type: "whale_snapshot",
    watchedCount: 42,
    events: [
      { id: 3, at: 1_764_205_220, symbol: "000660", side: "buy", price: 196_000, quantity: 1_200, amountWon: 235_200_000 },
      { id: 2, at: 1_764_205_210, symbol: "005930", side: "sell", price: 78_000, quantity: 500, amountWon: 39_000_000 },
      { id: 1, at: 1_764_205_200, symbol: "035420", side: "buy", price: 210_000, quantity: 70, amountWon: 14_700_000 },
    ],
    summaries: [
      { symbol: "000660", buyCount: 15, sellCount: 3, buyWon: 3_620_000_000, sellWon: 520_000_000, netWon: 3_100_000_000, maxBuyWon: 300_000_000, maxSellWon: 200_000_000, lastPrice: 196_000, lastAt: 1_764_205_220 },
      { symbol: "005930", buyCount: 11, sellCount: 5, buyWon: 2_450_000_000, sellWon: 910_000_000, netWon: 1_540_000_000, maxBuyWon: 250_000_000, maxSellWon: 180_000_000, lastPrice: 78_000, lastAt: 1_764_205_210 },
      { symbol: "035420", buyCount: 2, sellCount: 8, buyWon: 290_000_000, sellWon: 1_420_000_000, netWon: -1_130_000_000, maxBuyWon: 150_000_000, maxSellWon: 220_000_000, lastPrice: 210_000, lastAt: 1_764_205_200 },
    ],
  };
  scenario.live.emit(snapshot);

  const win = page.getByTestId("whale-window");
  const table = win.getByTestId("whale-stream-table");
  await expect(win.getByRole("radiogroup", { name: "뷰 모드" })).toHaveCount(0);
  await expect(win.getByTestId("whale-watched-count")).toContainText("42");
  await expect(table.locator("tbody tr")).toHaveCount(1);

  const hynixRow = table.locator('tbody tr[data-symbol="000660"]');
  const hynixNameCell = hynixRow.locator("td").nth(1);
  await expect(hynixNameCell).toHaveText("SK하이닉스");
  await expect(hynixNameCell).not.toContainText("000660");

  const hynixCumCell = hynixRow.getByTestId("whale-cum-cell");
  await expect(hynixCumCell).toContainText("+31.0억");
  await expect(hynixCumCell.locator(".wh-ratio-track")).toBeVisible();

  await hynixCumCell.hover();
  const tooltip = page.getByTestId("whale-summary-tooltip");
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText("SK하이닉스");
  await expect(tooltip).toContainText("36.2억 (15회)");
  await expect(tooltip).toContainText("5.20억 (3회)");
  await expect(tooltip).toContainText("+31.0억");

  await win.getByRole("radiogroup", { name: "최소 금액" }).getByRole("radio", { name: "1천" }).click();
  await expect(table.locator("tbody tr")).toHaveCount(3);
  await expect(table.locator('tbody tr[data-symbol="035420"]').locator("td").nth(1)).toHaveText("NAVER");

  await win.getByRole("radiogroup", { name: "최소 금액" }).getByRole("radio", { name: "3천" }).click();
  await expect(table.locator("tbody tr")).toHaveCount(2);

  await win.getByRole("textbox", { name: "사용자 정의 최소 금액" }).fill("2억");
  await expect(table.locator("tbody tr")).toHaveCount(1);

  await win.getByRole("textbox", { name: "사용자 정의 최소 금액" }).fill("");
  await expect(table.locator("tbody tr")).toHaveCount(2);

  await hynixRow.click();
  await expect(cell(page)).toHaveAccessibleName(/SK하이닉스/);
});

test("정렬 집약(순매수·횟수·총대금)·종목 필터(⌕·칩)·스크롤 초기화·키보드 포커스 유지가 단일 표에서 동작한다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "whale", link: "a", kind: "whale" },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindowById(page, "whale");

  const win = page.getByTestId("whale-window");
  const table = win.getByTestId("whale-stream-table");
  await expect(win).toBeVisible();

  scenario.live.emit({
    type: "whale_snapshot",
    watchedCount: 1900,
    events: [
      { id: 4, at: 1_764_205_240, symbol: "005930", side: "buy", price: 78_400, quantity: 2_000, amountWon: 156_800_000 },
      { id: 3, at: 1_764_205_230, symbol: "000660", side: "buy", price: 198_500, quantity: 1_500, amountWon: 297_750_000 },
      { id: 2, at: 1_764_205_220, symbol: "005930", side: "sell", price: 78_200, quantity: 1_500, amountWon: 117_300_000 },
      { id: 1, at: 1_764_205_210, symbol: "035420", side: "sell", price: 210_000, quantity: 900, amountWon: 189_000_000 },
    ],
    summaries: [
      { symbol: "005930", buyCount: 12, sellCount: 5, buyWon: 2_450_000_000, sellWon: 910_000_000, netWon: 1_540_000_000, maxBuyWon: 250_000_000, maxSellWon: 180_000_000, lastPrice: 78_400, lastAt: 1_764_205_240 },
      { symbol: "000660", buyCount: 15, sellCount: 3, buyWon: 3_620_000_000, sellWon: 520_000_000, netWon: 3_100_000_000, maxBuyWon: 300_000_000, maxSellWon: 200_000_000, lastPrice: 198_500, lastAt: 1_764_205_230 },
      { symbol: "035420", buyCount: 2, sellCount: 20, buyWon: 300_000_000, sellWon: 1_700_000_000, netWon: -1_400_000_000, maxBuyWon: 150_000_000, maxSellWon: 220_000_000, lastPrice: 210_000, lastAt: 1_764_205_210 },
    ],
  });

  const rows = table.locator("tbody tr");
  await expect(rows).toHaveCount(4);

  const sortGroup = win.getByRole("radiogroup", { name: "정렬" });
  await sortGroup.getByRole("radio", { name: "순매수" }).click();
  await expect(win.getByTestId("whale-sort-banner")).toContainText("당일 순매수순");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAttribute("data-symbol", "000660");
  await expect(rows.nth(1)).toHaveAttribute("data-symbol", "005930");
  await expect(rows.nth(2)).toHaveAttribute("data-symbol", "035420");

  await rows.nth(0).focus();
  await expect(rows.nth(0)).toBeFocused();
  scenario.live.emit({
    type: "whale_tick",
    watchedCount: 1900,
    event: { id: 5, at: 1_764_205_250, symbol: "000660", side: "buy", price: 199_000, quantity: 1_000, amountWon: 199_000_000 },
    summary: { symbol: "000660", buyCount: 16, sellCount: 3, buyWon: 3_819_000_000, sellWon: 520_000_000, netWon: 3_299_000_000, maxBuyWon: 300_000_000, maxSellWon: 200_000_000, lastPrice: 199_000, lastAt: 1_764_205_250 },
  });
  await expect(rows.nth(0)).toHaveAttribute("data-symbol", "000660");
  await expect(rows.nth(0)).toBeFocused();

  await sortGroup.getByRole("radio", { name: "횟수" }).click();
  await expect(rows.nth(0)).toHaveAttribute("data-symbol", "035420");
  await expect(rows.nth(1)).toHaveAttribute("data-symbol", "000660");
  await expect(rows.nth(2)).toHaveAttribute("data-symbol", "005930");

  await sortGroup.getByRole("radio", { name: "총대금" }).click();
  await expect(rows.nth(0)).toHaveAttribute("data-symbol", "000660");
  await expect(rows.nth(1)).toHaveAttribute("data-symbol", "005930");
  await expect(rows.nth(2)).toHaveAttribute("data-symbol", "035420");

  await table.locator('tbody tr[data-symbol="000660"]').getByTestId("whale-pin-btn").click();
  await expect(win.getByTestId("whale-focus-chip")).toContainText("SK하이닉스");
  await expect(rows).toHaveCount(2);
  await expect(cell(page)).toHaveAccessibleName(/삼성전자/);

  await win.getByTestId("whale-focus-chip").click();
  await expect(win.getByTestId("whale-focus-chip")).toHaveCount(0);
  await expect(rows).toHaveCount(3);

  await table.locator('tbody tr[data-symbol="005930"]').getByTestId("whale-pin-btn").click();
  await expect(win.getByTestId("whale-focus-chip")).toContainText("삼성전자");
  await expect(win.getByTestId("whale-sort-banner")).toHaveCount(0);
  await expect(rows).toHaveCount(2);

  await win.getByTestId("whale-focus-chip").click();
  await expect(win.getByTestId("whale-sort-banner")).toBeVisible();
  await win.getByTestId("whale-sort-banner").getByRole("button", { name: "최신순 복귀" }).click();
  await expect(win.getByTestId("whale-sort-banner")).toHaveCount(0);
  await expect(rows).toHaveCount(5);
});

test("좁은 폭 340px~460px에서 머리 무넘침·종목명 64px 확보·누적 수치 무잘림·정렬 전환 시 상단 복귀를 지킨다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "whale", link: "a", kind: "whale" },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  await page.goto("/");
  await activateWindowById(page, "whale");
  const win = page.getByTestId("whale-window");
  await expect(win).toBeVisible();

  const manyEvents = Array.from({ length: 80 }, (_, i) => ({
    id: 80 - i,
    at: 1_764_205_500 - i,
    symbol: i % 2 === 0 ? "000660" : "005930",
    side: "buy" as const,
    price: i % 2 === 0 ? 196_000 : 78_000,
    quantity: 1_500,
    amountWon: 235_200_000,
  }));

  scenario.live.emit({
    type: "whale_snapshot",
    watchedCount: 1900,
    events: manyEvents,
    summaries: [
      { symbol: "000660", buyCount: 150, sellCount: 82, buyWon: 18_500_000_000, sellWon: 6_160_000_000, netWon: 12_340_000_000, maxBuyWon: 300_000_000, maxSellWon: 200_000_000, lastPrice: 196_000, lastAt: 1_764_205_500 },
      { symbol: "005930", buyCount: 80, sellCount: 40, buyWon: 9_000_000_000, sellWon: 3_000_000_000, netWon: 6_000_000_000, maxBuyWon: 250_000_000, maxSellWon: 180_000_000, lastPrice: 78_000, lastAt: 1_764_205_499 },
    ],
  });

  const body = win.locator(".wh-body");
  await body.evaluate((el) => {
    el.scrollTop = 900;
    el.dispatchEvent(new Event("scroll"));
  });
  const netHeader = win.getByTestId("whale-sort-net").locator("..");
  const headerBox = await netHeader.boundingBox();
  expect(headerBox).not.toBeNull();
  await page.mouse.click(headerBox!.x + 2, headerBox!.y + headerBox!.height / 2);
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(win.getByTestId("whale-stream-table").locator("tbody tr").first()).toHaveAttribute("data-symbol", "000660");

  const firstRow = win.getByTestId("whale-stream-table").locator("tbody tr").first();
  const nameCell = firstRow.locator("td").nth(1);
  const cumCell = firstRow.getByTestId("whale-cum-cell");
  await expect(nameCell).toHaveText("SK하이닉스");
  await expect(nameCell).not.toContainText("000660");
  await expect(cumCell).toContainText("+123.4억");

  for (const width of [460, 420, 380, 340]) {
    await win.evaluate((el, w) => {
      const target = el as HTMLElement;
      target.style.width = `${w}px`;
      target.style.maxWidth = `${w}px`;
    }, width);
    await expect.poll(async () => (await nameCell.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(64);
    await expect(cumCell.locator(".wh-ratio-track")).toBeVisible();
    const headOverflow = await win.locator(".wh-head-bar").evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(headOverflow).toBeLessThanOrEqual(0);
    const cumOverflow = await cumCell.locator(".wh-cum-top").evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(cumOverflow).toBeLessThanOrEqual(0);
    const winBox = await win.boundingBox();
    const clearBox = await win.getByTestId("whale-clear").boundingBox();
    expect(winBox && clearBox && clearBox.x + clearBox.width <= winBox.x + winBox.width + 1).toBe(true);
  }
});

test("소액 전용 종목은 1억 순위표에 누출되지 않고 스크롤 뒤 0행 전환 후 필터 해제 시 상단 여백이 남지 않는다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "whale", link: "a", kind: "whale" },
    ...layout.windows.filter((w) => w.kind !== "chart"),
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });

  await page.goto("/");
  await activateWindowById(page, "whale");
  const win = page.getByTestId("whale-window");
  await expect(win).toBeVisible();

  const manyEvents = Array.from({ length: 80 }, (_, i) => ({
    id: 80 - i,
    at: 1_764_205_500 - i,
    symbol: i % 2 === 0 ? "000660" : "005930",
    side: "buy" as const,
    price: i % 2 === 0 ? 196_000 : 78_000,
    quantity: 1_500,
    amountWon: 235_200_000,
  }));

  scenario.live.emit({
    type: "whale_snapshot",
    watchedCount: 1900,
    events: manyEvents,
    summaries: [
      { symbol: "000660", buyCount: 40, sellCount: 0, buyWon: 9_400_000_000, sellWon: 0, netWon: 9_400_000_000, maxBuyWon: 235_200_000, maxSellWon: 0, lastPrice: 196_000, lastAt: 1_764_205_500 },
      { symbol: "005930", buyCount: 40, sellCount: 0, buyWon: 9_400_000_000, sellWon: 0, netWon: 9_400_000_000, maxBuyWon: 235_200_000, maxSellWon: 0, lastPrice: 78_000, lastAt: 1_764_205_499 },
      { symbol: "035420", buyCount: 25, sellCount: 0, buyWon: 375_000_000, sellWon: 0, netWon: 375_000_000, maxBuyWon: 15_000_000, maxSellWon: 0, lastPrice: 210_000, lastAt: 1_764_205_501 },
    ],
  });

  const sortGroup = win.getByRole("radiogroup", { name: "정렬" });
  await sortGroup.getByRole("radio", { name: "순매수" }).click();
  const table = win.getByTestId("whale-stream-table");
  await expect(table.locator("tbody tr")).toHaveCount(2);
  await expect(table.locator('tbody tr[data-symbol="035420"]')).toHaveCount(0);

  await sortGroup.getByRole("radio", { name: "최신" }).click();
  const body = win.locator(".wh-body");
  await body.evaluate((el) => {
    el.scrollTop = 900;
    el.dispatchEvent(new Event("scroll"));
  });
  await expect(table.locator("tbody tr.wh-spacer-row").first()).toBeVisible();

  const search = win.getByTestId("whale-search");
  await search.fill("존재하지않는종목");
  await expect(win.getByText("조건에 맞는 체결이 없습니다")).toBeVisible();

  await win.getByRole("button", { name: "필터 지우기" }).click();
  await expect(table).toBeVisible();
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(table.locator("tbody > tr").first()).not.toHaveClass(/wh-spacer-row/);
  await expect(table.locator("tbody > tr").first()).toHaveAttribute("data-symbol", "000660");
});
