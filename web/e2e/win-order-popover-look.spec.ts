import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { TradingExecution } from "../src/api/generated/TradingExecution";
import type { TradingHolding } from "../src/api/generated/TradingHolding";
import { activateWindow, type Scenario, expect, expectMenuOpened, fixedWait } from "./harness";
import { BASE, CODE, openOrder, openOrderWindow, ordersOn, snapshot, test, tradingApi } from "./order-window";
import { captureThemes, expectOpensUnderButton, expectSettingsPopoverFits } from "./settings-popover";

const TABS = ["open", "holdings", "fills"] as const;
const LIMITS = { upper: 91_000, lower: 49_000 };
const HOLDINGS: TradingHolding[] = [
  { code: CODE, name: "삼성전자", quantity: 120, sellableQuantity: 100, averagePrice: 60_340, currentPrice: 70_000, evaluationProfit: 1_159_200, profitRateCenti: 1_601 },
  { code: "034020", name: "두산에너빌리티", quantity: 12, sellableQuantity: 12, averagePrice: 90_000, currentPrice: 87_400, evaluationProfit: -31_200, profitRateCenti: -289 },
  { code: "012450", name: "한화에어로스페이스", quantity: 12, sellableQuantity: 12, averagePrice: 902_000, currentPrice: 881_000, evaluationProfit: -252_000, profitRateCenti: -233 },
];
const FILLS: TradingExecution[] = [
  { orderNo: "0000010", code: CODE, name: "삼성전자", side: "buy", quantity: 5, price: 179_700, time: "093015", venue: "krx" },
  { orderNo: "0000011", code: "034020", name: "두산에너빌리티", side: "sell", quantity: 3, price: 881_000, time: "101502", venue: "krx" },
];

async function openAccount(page: Page, scenario: Scenario, width: number, filled = true): Promise<Locator> {
  ordersOn(scenario);
  const api = tradingApi(scenario, filled ? [
    { ...openOrder("0000001", "buy", 70_000, 1_200), code: "034020", name: "두산에너빌리티", quantity: 5_000 },
    { ...openOrder("0000002", "buy", 874_000, 3, true), code: "034020", name: "두산에너빌리티" },
    openOrder("0000003", "sell", 80_100, 4),
  ] : []);
  api.holdings = filled ? HOLDINGS : [];
  api.executions = filled ? FILLS : [];
  await openOrderWindow(page, scenario, false, "krx", LIMITS, false, snapshot(BASE), (windows) => windows, true, width);
  return page.getByTestId("account-panel");
}

const rowProblems = (panel: Locator): Promise<string[]> => panel.locator("li").evaluateAll((rows) => rows.flatMap((row) => {
  const shown = [...row.querySelectorAll<HTMLElement>(".symbol-mark, .od-symbol, .od-side, .od-time, .od-t-quantity b, .od-t-progress, .od-t-price b, .od-t-amount, .od-t-narrow-quantity, .od-row-cancel, .od-h-px, .od-h-buy, .od-h-profit")].filter((el) => el.getClientRects().length > 0);
  const problems = shown.filter((el) => !el.matches(".od-symbol, .symbol-mark") && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== "inline").map((el) => `잘림 ${el.className} ${el.textContent}`);
  const box = row.getBoundingClientRect();
  shown.forEach((first, index) => {
    const a = first.getBoundingClientRect();
    if (a.left < box.left - 0.5 || a.right > box.right + 0.5) problems.push(`줄 밖 ${first.textContent}`);
    for (const second of shown.slice(index + 1)) {
      const b = second.getBoundingClientRect();
      if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) problems.push(`겹침 ${first.textContent}|${second.textContent}`);
    }
  });
  return problems;
}));

test("400px 계좌 팝오버는 17px 합계 하나와 회사 로고를 보이고 줄 안에서 글자가 잘리거나 겹치지 않는다", async ({ page, scenario }, testInfo) => {
  const panel = await openAccount(page, scenario, 460);
  const totals = { open: "86,942,400원", holdings: "+876,000원", fills: "3,541,500원" };
  for (const tab of TABS) {
    await page.getByTestId(`account-tab-${tab}`).click();
    await expect(panel).toHaveAttribute("data-panel", tab);
    await expect.poll(async () => (await panel.boundingBox())!.width).toBe(400);
    const total = panel.getByTestId(tab === "holdings" ? "holdings-total-profit" : "trade-total");
    await expect(total).toHaveText(totals[tab]);
    if (tab === "open") await expect(panel.locator(".od-t-quantity b").first()).toHaveText("1,200 / 5,000주");
    const large = await panel.evaluate((el) => [...el.querySelectorAll<HTMLElement>("*")].filter((node) => node.childElementCount === 0 && node.textContent !== "" && getComputedStyle(node).fontSize === "17px").length);
    expect(large, tab).toBe(1);
    await expect(panel.locator(".symbol-mark")).toHaveCount(await panel.locator("li").count());
    expect(await rowProblems(panel), tab).toEqual([]);
    await captureThemes(page, panel, `account-${tab}`, testInfo);
  }
});

test("280px 창의 계좌 팝오버는 로고가 빠지고 이름·가격·수량·취소가 겹치지 않는다", async ({ page, scenario }, testInfo) => {
  const panel = await openAccount(page, scenario, 280);
  for (const tab of TABS) {
    await page.getByTestId(`account-tab-${tab}`).click();
    await expect(panel).toHaveAttribute("data-panel", tab);
    await expect(panel.locator(".symbol-mark")).toHaveCount(0);
    if (tab === "open") await expect(panel.locator(".od-t-narrow-quantity").first()).toHaveText("1,200 / 5,000주");
    expect(await rowProblems(panel), tab).toEqual([]);
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), tab).toBe(true);
    await captureThemes(page, panel, `account-narrow-${tab}`, testInfo);
  }
});

test("0건인 계좌 팝오버는 합계와 막대 없이 안내 문구만 가운데에 보인다", async ({ page, scenario }) => {
  const panel = await openAccount(page, scenario, 440, false);
  for (const [tab, text] of [["open", "미체결 주문이 없습니다"], ["holdings", "보유종목이 없습니다"], ["fills", "오늘 체결이 없습니다"]] as const) {
    await page.getByTestId(`account-tab-${tab}`).click();
    await expect(panel.locator(".pop-frame-body")).toHaveText(text);
    await expect(panel.locator(".od-side-bar, .od-list-total, .od-holdings-summary, .pop-frame-aside")).toHaveCount(0);
    const offset = await panel.locator(".od-list-empty").evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const words = range.getBoundingClientRect();
      const box = el.closest(".ui-popover")!.getBoundingClientRect();
      return Math.abs((words.left + words.right) / 2 - (box.left + box.right) / 2);
    });
    expect(offset, tab).toBeLessThanOrEqual(1);
  }
});

const SETTINGS_POPOVERS = [
  { name: "호가주문 설정", window: "호가주문", opener: '[data-testid="order-settings-button"]' },
  { name: "10호가 설정", window: "10호가", opener: '[data-testid="book-settings-button"]' },
  { name: "체결 설정", window: "체결", opener: '[data-testid="trades-settings-button"]' },
  { name: "표시 설정", window: "호가 미니 그리드", opener: '[data-testid="tape-settings-btn"]' },
  { name: "지수 당일 설정", window: "지수 당일", opener: '[data-testid="index-intraday-settings-button"]' },
  { name: "관심종목 열 설정", window: "관심종목", opener: '[aria-label="관심종목 열 설정"]' },
] as const;
const WIDTHS: Readonly<Record<string, number>> = { "체결 설정": 340, "지수 당일 설정": 444, "관심종목 열 설정": 250 };
const EXTRA_WINDOWS: Readonly<Record<string, LayoutWindow["kind"]>> = { "10호가": "book", "체결": "trades", "호가 미니 그리드": "tape_matrix", "지수 당일": "index_intraday", "관심종목": "watchlist" };

for (const target of SETTINGS_POPOVERS) {
  test(`${target.name} 팝오버는 정한 폭이고 안쪽이 넘치지 않으며 휴대폰 폭에서 단추 높이가 44px 이상이다`, async ({ page, scenario }, testInfo) => {
    ordersOn(scenario);
    tradingApi(scenario);
    const kind = EXTRA_WINDOWS[target.window];
    await openOrderWindow(page, scenario, false, "krx", LIMITS, false, snapshot(BASE), (windows) => (kind === undefined ? windows : [...windows, { id: "extra", link: null, kind } as LayoutWindow]));
    if (kind !== undefined) await activateWindow(page, target.window);
    await page.locator(target.opener).first().click();
    const pop = page.getByRole("dialog", { name: target.name });
    await expect(pop).toBeVisible();
    await expectSettingsPopoverFits(page, pop, testInfo, WIDTHS[target.name]);
  });
}

test("호가주문 설정의 등락률은 가리켜도 그대로이고 누르면 바뀐다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario, false, "krx", LIMITS, false, snapshot(BASE));
  await page.getByTestId("order-settings-button").click();
  const pop = page.getByTestId("order-settings");
  await expectMenuOpened(pop);
  const rate = pop.getByRole("switch", { name: "등락률 표시" });
  const order = page.getByTestId("order-window");
  await expect(order).not.toHaveAttribute("data-rate-hidden");
  await rate.hover();
  await fixedWait(page, 200, "가리킨 뒤 등락률이 그대로인지 본다");
  await expect(order).not.toHaveAttribute("data-rate-hidden");
  await rate.click();
  await expect(order).toHaveAttribute("data-rate-hidden");
  await expect(rate).toHaveAttribute("aria-checked", "false");
});

for (const target of [
  { name: "호가주문", window: "order-window", button: "order-settings-button", panel: "order-settings", extra: [] },
  { name: "10호가", window: "book-window", button: "book-settings-button", panel: "book-settings", extra: [{ id: "extra", link: null, kind: "book" } as LayoutWindow] },
]) test(`${target.name} 설정의 간격은 가리켜도 그대로이고 누르면 바뀐다`, async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario, false, "krx", LIMITS, false, snapshot(BASE), (windows) => [...windows, ...target.extra]);
  if (target.extra.length > 0) await activateWindow(page, target.name);
  await page.getByTestId(target.button).click();
  const pop = page.getByTestId(target.panel);
  await expectMenuOpened(pop);
  const widest = pop.getByRole("button", { name: /^6 / });
  const row = page.getByTestId(target.window).locator(".mw-lr").first();
  const rowHeight = () => row.evaluate((element) => element.getBoundingClientRect().height);
  const before = await rowHeight();
  await widest.hover();
  await fixedWait(page, 200, "가리킨 뒤 호가 줄 높이가 그대로인지 본다");
  expect(await rowHeight()).toBe(before);
  await widest.click();
  await expect(widest).toHaveAttribute("aria-pressed", "true");
  await expect.poll(rowHeight).toBeGreaterThan(before);
});

test("설정 판은 창 옆에 열려 창을 가리지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario, false, "krx", LIMITS, false, snapshot(BASE), (windows) => windows, true, 380);
  await page.getByTestId("order-settings-button").click();
  const pop = page.getByTestId("order-settings");
  await expectMenuOpened(pop);
  const [panel, order] = [(await pop.boundingBox())!, (await page.getByTestId("order-window").boundingBox())!];
  expect(panel.x >= order.x + order.width || panel.x + panel.width <= order.x).toBe(true);
});

test("관심종목 열 설정은 누른 단추 바로 아래에 열린다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario, false, "krx", LIMITS, false, snapshot(BASE), (windows) => [...windows, { id: "extra", link: null, kind: "watchlist" } as LayoutWindow]);
  await activateWindow(page, "관심종목");
  await expectOpensUnderButton(page, "관심종목 열 설정");
});

test("잔량 막대는 가격 쪽이 직선이고 바깥쪽만 둥글다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario, false, "krx", LIMITS, false, snapshot(BASE));
  const corners = (side: "ask" | "bid") => page.getByTestId("order-window").locator(`.mw-qty[data-side=${side}] .mw-qty-bar`).first().evaluate((bar) => {
    const style = getComputedStyle(bar);
    return { left: [style.borderTopLeftRadius, style.borderBottomLeftRadius], right: [style.borderTopRightRadius, style.borderBottomRightRadius] };
  });
  expect(await corners("ask")).toEqual({ left: ["12px", "12px"], right: ["0px", "0px"] });
  expect(await corners("bid")).toEqual({ left: ["0px", "0px"], right: ["12px", "12px"] });
});
