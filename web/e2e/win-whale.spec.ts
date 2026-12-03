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
      { symbol: "000660", buyCount: 15, sellCount: 3, buyWon: 3_620_000_000, sellWon: 520_000_000, netWon: 3_100_000_000, lastPrice: 196_000, lastAt: 1_764_205_220 },
      { symbol: "005930", buyCount: 11, sellCount: 5, buyWon: 2_450_000_000, sellWon: 910_000_000, netWon: 1_540_000_000, lastPrice: 78_000, lastAt: 1_764_205_210 },
      { symbol: "035420", buyCount: 2, sellCount: 8, buyWon: 290_000_000, sellWon: 1_420_000_000, netWon: -1_130_000_000, lastPrice: 210_000, lastAt: 1_764_205_200 },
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

  await hynixRow.click();
  await expect(cell(page)).toHaveAccessibleName(/SK하이닉스/);
});

test("정렬 집약(순매수·횟수·총대금)과 종목 필터(⌕·칩)가 단일 표에서 연동되고 행 클릭과 분리 동작한다", async ({ page, scenario }) => {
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
      { symbol: "005930", buyCount: 12, sellCount: 5, buyWon: 2_450_000_000, sellWon: 910_000_000, netWon: 1_540_000_000, lastPrice: 78_400, lastAt: 1_764_205_240 },
      { symbol: "000660", buyCount: 15, sellCount: 3, buyWon: 3_620_000_000, sellWon: 520_000_000, netWon: 3_100_000_000, lastPrice: 198_500, lastAt: 1_764_205_230 },
      { symbol: "035420", buyCount: 2, sellCount: 20, buyWon: 300_000_000, sellWon: 1_700_000_000, netWon: -1_400_000_000, lastPrice: 210_000, lastAt: 1_764_205_210 },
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
  await expect(rows).toHaveCount(1);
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
  await expect(rows).toHaveCount(4);
});

test("좁은 폭 340px와 400px에서도 고래 체결 종목 이름 칸이 64px 이상 확보되고 종목코드 없이 누적 열이 유지된다", async ({ page, scenario }) => {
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

  scenario.live.emit({
    type: "whale_snapshot",
    watchedCount: 10,
    events: [
      { id: 1, at: 1_764_205_210, symbol: "000660", side: "buy", price: 196_000, quantity: 1_200, amountWon: 235_200_000 },
    ],
    summaries: [
      { symbol: "000660", buyCount: 8, sellCount: 2, buyWon: 1_600_000_000, sellWon: 400_000_000, netWon: 1_200_000_000, lastPrice: 196_000, lastAt: 1_764_205_210 },
    ],
  });

  const firstRow = win.getByTestId("whale-stream-table").locator("tbody tr").first();
  const nameCell = firstRow.locator("td").nth(1);
  const cumCell = firstRow.getByTestId("whale-cum-cell");
  await expect(nameCell).toHaveText("SK하이닉스");
  await expect(nameCell).not.toContainText("000660");
  await expect(cumCell).toContainText("+12.0억");

  for (const width of [400, 340]) {
    await win.evaluate((el, w) => {
      const target = el as HTMLElement;
      target.style.width = `${w}px`;
      target.style.maxWidth = `${w}px`;
    }, width);
    await expect.poll(async () => (await nameCell.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(64);
    await expect(cumCell.locator(".wh-ratio-track")).toBeVisible();
  }
});
