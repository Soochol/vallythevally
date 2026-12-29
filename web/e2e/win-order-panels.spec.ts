import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { LinkColor } from "../src/api/generated/LinkColor";
import type { TradingExecution } from "../src/api/generated/TradingExecution";
import type { TradingHolding } from "../src/api/generated/TradingHolding";
import type { TradingOpenOrder } from "../src/api/generated/TradingOpenOrder";
import { DEFAULT_ORDER_SETTINGS } from "../src/layout/windows/orderSettings";
import type { Density } from "../src/persist/density";
import { MORNING } from "./fixtures/book-time";
import { sendTo } from "./fixtures/direct-app";
import { tradeFrame } from "./fixtures/kiwoom-direct/synthetic";
import { KEY_ONE } from "./fixtures/vault-engine";
import { type Scenario, activateWindow, cell, DEFAULT_LAYOUT_ID, expect, expectMenuOpened, pollSaved } from "./harness";
import { type Api, accountData, askAtLastSnapshot, orderConnected, SETTINGS, BASE, CODE, cellAt, center, chipAt, commandOf, DIRECT_SECOND_ACCOUNT_REF, dragChip, emitAccountUpdate, holdOrderWrite, INFO_PAGE_1, INFO_PAGE_2, infoCard, infoDots, infoFlip, infoLabels, infoRowTops, infoValues, nxtTraded, openOrder, openOrderWindow, ordersOn, otherAccount, pickLadderSpacing, pinQuote, FUNDAMENTAL_FIGURES, SECOND_ACCOUNT, status, test, tradingApi, win, writesTo } from "./order-window";
import { openSystemSettings } from "./system-menu";
import { useLook } from "./ui-audit-data";
import { addWindow } from "./workspace-overview";

const HOLDING: TradingHolding = { code: CODE, name: "삼성전자", quantity: 120, sellableQuantity: 100, averagePrice: 70_040, currentPrice: BASE, evaluationProfit: -4_800, profitRateCenti: -57 };
const FILL: TradingExecution = { orderNo: "0000010", code: CODE, name: "삼성전자", side: "buy", quantity: 5, price: 70_000, time: "093015", venue: "krx" };

const ladderRows = (page: Page) => page.getByTestId("price-ladder").locator(".mw-lr");
const publicSettings = (scenario: Scenario) => scenario.publicMode.documents.body("settings", "main") as Record<string, unknown> | undefined;
const publicLayout = (scenario: Scenario) => scenario.publicMode.documents.body("layouts", DEFAULT_LAYOUT_ID) as { windows: LayoutWindow[] };

function lastTrade(scenario: Scenario, price: number, seq = 1, qty = 3, venue: "combined" | "krx" = "combined"): void {
  const subs = new Set<string>();
  for (const message of scenario.live.messages) {
    if (message.type === "subscribe_feed" && message.kind === "trades" && message.venue === venue) subs.add(message.sub);
    else if (message.type === "unsubscribe") subs.delete(message.sub);
  }
  if (subs.size === 0) throw new Error("체결 구독이 없습니다");
  for (const sub of subs) {
    scenario.live.emit({ type: "feed_trades", sub, seq, trades: [{ t: scenario.now / 1000 + seq, price, qty, venue: "krx", strength: 101.5 }] });
  }
}

const tops = (locator: Locator) => locator.evaluateAll((elements) => elements.map((element) => Math.round(element.getBoundingClientRect().top * 10) / 10));
const topOf = async (locator: Locator) => (await locator.boundingBox())!.y;
const openedBox = async (panel: Locator) => {
  await panel.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
  return (await panel.boundingBox())!;
};

const FIRST_LADDER_ROW = (page: Page) => ladderRows(page).first();

test("목록 popover가 단추에 붙어 사다리를 밀지 않고 Esc·바깥 누르기·같은 단추로 닫히며 다른 단추로 바뀐다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5)]);
  api.holdings = [HOLDING];
  api.executions = [FILL];
  await openOrderWindow(page, scenario);
  const before = await topOf(FIRST_LADDER_ROW(page));
  const panel = page.getByTestId("account-panel");
  const holdingsTab = page.getByTestId("account-tab-holdings");

  await holdingsTab.click();
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("role", "dialog");
  await expect(page.getByTestId("account-holding")).toContainText("삼성전자");
  expect(await topOf(FIRST_LADDER_ROW(page))).toBe(before);
  const box = await openedBox(panel);
  const windowBox = (await win(page).boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(400);
  expect(box.height).toBeLessThanOrEqual(240);
  expect(box.x).toBeGreaterThanOrEqual(windowBox.x);
  expect(box.x + box.width).toBeLessThanOrEqual(windowBox.x + windowBox.width);
  expect((await holdingsTab.boundingBox())!.y + (await holdingsTab.boundingBox())!.height).toBeLessThanOrEqual(box.y);

  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  await page.getByTestId("account-tab-fills").click();
  const fillsBox = await openedBox(panel);
  expect(fillsBox.x + fillsBox.width).toBeLessThanOrEqual(windowBox.x + windowBox.width);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  await holdingsTab.click();
  await expect(panel).toBeVisible();
  await holdingsTab.click();
  await expect(panel).toHaveCount(0);

  await holdingsTab.click();
  await expect(panel).toBeVisible();
  await page.getByTestId("account-tab-fills").click();
  await expect(panel).toHaveAttribute("data-panel", "fills");
  await expect(page.getByTestId("account-fill")).toContainText("09:30:15");
  await expect(page.getByTestId("account-holding")).toHaveCount(0);

  await page.getByTestId("order-account").click({ position: { x: 4, y: 4 } });
  await expect(panel).toHaveCount(0);
});

test("가리기를 끄면 계좌 줄이 키움 계좌번호를 증권사 이름 없이 4-4로 보인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await page.getByTestId("order-settings-button").click();
  await page.getByRole("switch", { name: "계좌번호 가리기" }).uncheck();
  await expect(page.getByTestId("account-label")).toHaveText("5000-0001");
});

test("보유가 없는 종목의 매입수량 칸에는 툴팁이 없다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario).holdings = [];
  await openOrderWindow(page, scenario);
  await expect(page.getByTestId("summary-quantity")).toContainText("-");
  await expect(page.getByTestId("summary-quantity")).not.toHaveAttribute("title", /.+/);
});

const scrollLadder = (page: Page, top: number | "end") => page.getByTestId("order-ladder").evaluate((element, target) => { element.scrollTop = target === "end" ? element.scrollHeight : target; }, top);

test("평단가 점은 평단가에 가장 가까운 가격 행의 가격 칸 안 가격 숫자 왼쪽에 하나 있고 숫자 x와 행 높이는 다른 행과 같다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario).holdings = [HOLDING];
  await openOrderWindow(page, scenario);
  const marks = page.getByTestId("ladder-mark");
  await expect(marks).toHaveCount(1);
  const marked = ladderRows(page).filter({ has: marks });
  await expect(marked).toHaveCount(1);
  await expect(marked.locator(".mw-px-num")).toHaveText("70,000");
  await expect(marked.locator(".mw-px").getByTestId("ladder-mark")).toHaveCount(1);
  const dot = (await marks.boundingBox())!;
  const markedNumber = (await marked.locator(".mw-px-num").boundingBox())!;
  expect(dot.x + dot.width).toBeLessThanOrEqual(markedNumber.x);
  const rights = await ladderRows(page).locator(".mw-px-num").evaluateAll((numbers) => numbers.map((number) => Math.round(number.getBoundingClientRect().right * 10) / 10));
  expect(rights).toEqual(Array(20).fill(rights[0]));
  const heights = await ladderRows(page).evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
  expect(new Set(heights)).toEqual(new Set([21]));
});

test("칩을 끄는 동안 매도 1호가가 바뀌어도 행의 가격이 움직이지 않고 놓으면 새 매도 1호가 기준이 된다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5)]);
  await openOrderWindow(page, scenario);
  const prices = () => ladderRows(page).locator(".mw-px-num").allTextContents();
  const before = await prices();
  expect(before[0]).toBe("71,000");
  await dragChip(page, chipAt(page, "buy", 70_000), await center(cellAt(page, "buy", 69_800)), false);
  await expect(page.getByTestId("order-ladder")).toHaveAttribute("data-dragging", "");
  const movedAsks = Array.from({ length: 10 }, (_, i) => ({ price: 70_300 + 100 * i, qty: 10 + i }));
  const movedBids = Array.from({ length: 10 }, (_, i) => ({ price: 70_200 - 100 * i, qty: 20 + i }));
  await emitSingleBook(scenario, movedAsks, movedBids);
  expect(await prices()).toEqual(before);
  await page.mouse.up();
  await pollSaved(() => writesTo(api, "modify")).toHaveLength(1);
  expect(writesTo(api, "modify")[0]!.body).toMatchObject({ orderNo: "0000001", price: 69_800 });
  await expect(ladderRows(page).locator(".mw-px-num").first()).toHaveText("71,200");
  await expect(ladderRows(page).locator(".mw-px-num").nth(9)).toHaveText("70,300");
});

test("설정 ⚙의 값이 창 설정으로 저장되고 새로고침해도 유지된다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario).holdings = [HOLDING];
  await openOrderWindow(page, scenario);
  await expect(page.getByRole("group", { name: "금액 프리셋" }).getByRole("button")).toHaveText(["100만", "500만", "1,000만", "5,000만"]);
  await expect(page.getByTestId("order-ladder")).toHaveAttribute("data-divider", "");
  await expect(page.getByTestId("ladder-mark")).toHaveCount(1);
  await page.getByTestId("order-settings-button").click();
  const preset = page.getByRole("textbox", { name: "금액 프리셋 2", exact: true });
  await preset.fill("750");
  await preset.blur();
  await page.getByRole("switch", { name: "구분선" }).uncheck();
  await page.getByRole("switch", { name: "평단가 점" }).uncheck();
  await expect(page.getByRole("group", { name: "금액 프리셋" }).getByRole("button").nth(1)).toHaveText("750만");
  await expect(page.getByTestId("order-ladder")).not.toHaveAttribute("data-divider", "");
  await expect(page.getByTestId("ladder-mark")).toHaveCount(0);
  await pollSaved(() => publicSettings(scenario)?.orderSettings).toMatchObject({ amountPresets: [100, 750, 1000, 5000], averageDot: false, divider: false, rate: true, maskAccount: true });

  await page.reload();
  await orderConnected(page);
  await expect(page.getByRole("group", { name: "금액 프리셋" }).getByRole("button").nth(1)).toHaveText("750만");
  await expect(page.getByTestId("order-ladder")).not.toHaveAttribute("data-divider", "");
  await expect(page.getByTestId("ladder-mark")).toHaveCount(0);
  expect(publicLayout(scenario).windows.some((w) => w.kind === "order")).toBe(true);
});

test("호가주문 설정에서 호가 간격을 바꾸면 행 높이·카드가 바뀌고 새로고침해도 유지된다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const rowHeight = () => ladderRows(page).first().evaluate((row) => Math.round(row.getBoundingClientRect().height * 10) / 10);
  const cardHeight = () => infoCard(page).evaluate((card) => Math.round(card.getBoundingClientRect().height * 10) / 10);

  await expect(win(page)).toHaveAttribute("data-ladder-density", "compact");
  await expect.poll(rowHeight).toBe(21);
  await expect.poll(cardHeight).toBe(210);

  await openSettings(page);
  const pop = page.getByTestId("order-settings");
  await expect(pop.getByRole("group", { name: "호가 간격" }).getByRole("button", { name: "자동", exact: true })).toHaveAttribute("aria-pressed", "true");

  await pickLadderSpacing(pop, "compact");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "compact");
  await expect.poll(rowHeight).toBe(21);
  await expect.poll(cardHeight).toBe(210);
  await pollSaved(() => publicSettings(scenario)?.orderSettings).toMatchObject({ ladderDensity: "compact" });

  await pickLadderSpacing(pop, "spacious");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "spacious");
  await expect.poll(rowHeight).toBe(28);
  await expect.poll(cardHeight).toBe(280);
  await pollSaved(() => publicSettings(scenario)?.orderSettings).toMatchObject({ ladderDensity: "spacious" });

  await page.keyboard.press("Escape");
  await openSettings(page);
  await pickLadderSpacing(pop, "ultra");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "ultra");
  await expect.poll(rowHeight).toBe(18);
  await expect.poll(cardHeight).toBe(180);
  await pollSaved(() => publicSettings(scenario)?.orderSettings).toMatchObject({ ladderDensity: "ultra" });

  await page.reload();
  await orderConnected(page);
  await expect(win(page)).toHaveAttribute("data-ladder-density", "ultra");
  await expect.poll(rowHeight).toBe(18);
  await expect.poll(cardHeight).toBe(180);
});


const openSettings = async (page: Page) => {
  await page.getByTestId("order-settings-button").click();
  await expect(page.getByTestId("order-settings")).toBeVisible();
};

test("등락률 표시를 끄면 사다리 어느 행에도 등락률이 없고 켜면 가격이 있는 모든 행에 있다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const rates = ladderRows(page).locator(".mw-px small");
  await expect(ladderRows(page)).toHaveCount(20);
  await expect(rates).toHaveCount(20);
  await openSettings(page);
  await page.getByRole("switch", { name: "등락률 표시" }).uncheck();
  await expect(rates).toHaveCount(0);
  await page.getByRole("switch", { name: "등락률 표시" }).check();
  await expect(rates).toHaveCount(20);
});

async function cutTexts(area: Locator): Promise<string[]> {
  return area.evaluate((root) => {
    const cut: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      if (!node.textContent?.trim() || text.width === 0 || node.parentElement?.closest(".sr-only")) continue;
      if (getComputedStyle(node.parentElement!).textOverflow === "ellipsis" && node.parentElement!.closest("[title]")) continue;
      for (let box: Element | null = node.parentElement; box && root.contains(box); box = box.parentElement) {
        const edge = box.getBoundingClientRect();
        if (getComputedStyle(box).overflowX !== "visible" && (text.right > edge.right + 1 || text.left < edge.left - 1)) cut.push(`${node.textContent} < ${box.className}`);
      }
    }
    return cut;
  });
}

async function overlappingChildren(row: Locator): Promise<string[]> {
  return row.evaluate((element) => {
    const boxes = [...element.children].map((child) => ({ name: child.className, box: child.getBoundingClientRect() }));
    return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 1 && Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 1).map((b) => `${a.name} | ${b.name}`));
  });
}

async function overlappingTexts(area: Locator): Promise<string[]> {
  return area.evaluate((root) => {
    const texts: { text: string; box: DOMRect }[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim() || node.parentElement?.closest(".sr-only")) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const clip = node.parentElement!.getBoundingClientRect();
      const raw = range.getBoundingClientRect();
      const box = new DOMRect(Math.max(raw.left, clip.left), raw.top, Math.min(raw.right, clip.right) - Math.max(raw.left, clip.left), raw.height);
      if (box.width > 0) texts.push({ text: node.textContent, box });
    }
    return texts.flatMap((a, i) => texts.slice(i + 1).filter((b) => Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 1 && Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 1).map((b) => `${a.text} | ${b.text}`));
  });
}

type Narrowest = { readonly rate?: boolean; readonly ladderDensity?: Density; readonly levelQuantity?: number; readonly openOrders?: readonly TradingOpenOrder[] };

async function openNarrowest(page: Page, scenario: Scenario, { rate = false, ladderDensity = "normal", levelQuantity = 1_234_567, openOrders = [openOrder("0000001", "buy", 69_900, 10)] }: Narrowest = {}): Promise<Api> {
  const LARGE = 1_234_567;
  ordersOn(scenario);
  const api = tradingApi(scenario, [...openOrders]);
  api.holdings = [{ ...HOLDING, quantity: LARGE, sellableQuantity: LARGE, evaluationProfit: -123_456_789, profitRateCenti: -1234 }];
  api.balanceTotals = { totalPurchase: 1_000_000_000, totalEvaluation: 876_543_211, totalProfit: -123_456_789 };
  nxtTraded(scenario, true);
  pinQuote(scenario, CODE, BASE);
  const large = <T extends object>(levels: T[]): T[] => levels.map((level) => ({ ...level, quantity: levelQuantity }));
  const { asks, bids, ...rest } = askAtLastSnapshot();
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: { ...rest, asks: large(asks), bids: large(bids), totalAskQuantity: 12_345_678, totalBidQuantity: 12_345_678 } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "order", link: null, kind: "order", venue: "krx" },
    { id: "book", link: null, kind: "book" },
  ];
  const canvas = { rects: { "cell-0": { x: 0.8, y: 0, w: 0.2, h: 0.2 }, order: { x: 0.01, y: 0.01, w: 0.1, h: 0.95 }, book: { x: 0.45, y: 0.01, w: 0.1, h: 0.95 } }, order: ["cell-0", "order", "book"] };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas", orderSettings: { ...DEFAULT_ORDER_SETTINGS, ladderDensity, rate } });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("ladder-strength")).toHaveCount(2);
  await expect(page.getByTestId("summary-quantity")).toContainText("1,234,567");
  await expect(page.getByTestId("summary-buyable")).toContainText("500,000,000원");
  lastTrade(scenario, 70_000, 1, 123_456);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(2);
  for (const strength of await page.getByTestId("ladder-strength").all()) await expect(strength).toContainText("체결강도");
  return api;
}

test("등락률을 끈 호가주문 창을 최소 폭 280px로 줄여도 7자리 잔량·글자가 잘리거나 겹치지 않고 금액 프리셋이 한 줄이다", async ({ page, scenario }) => {
  await openNarrowest(page, scenario);
  const quantityRow = page.getByTestId("order-quantity-row");
  expect((await page.locator('[data-canvas-window="order"]').boundingBox())!.width).toBeCloseTo(280, 0);
  expect(new Set(await quantityRow.locator(".od-presets, .od-qty-input, .od-preset-cycle").evaluateAll((parts) => parts.map((part) => Math.round(part.getBoundingClientRect().top)))).size).toBe(1);
  expect(await cutTexts(win(page))).toEqual([]);
  for (const row of [quantityRow, page.getByTestId("order-summary")]) expect(await overlappingChildren(row)).toEqual([]);
});

test("등락률을 켠 280px 호가주문 창은 좁은 폭에서 등락률을 스스로 숨겨 7자리 잔량을 다 보이고 매도·매수 주문 칸·수량이 색을 지킨 채 보이며 더블클릭으로 주문한다", async ({ page, scenario }) => {
  const api = await openNarrowest(page, scenario, { rate: true });
  const order = win(page);
  expect((await page.locator('[data-canvas-window="order"]').boundingBox())!.width).toBeCloseTo(280, 0);
  await expect(order.locator(".mw-px small").first()).toBeHidden();
  expect(await cutTexts(order)).toEqual([]);
  await expect(page.getByTestId("order-quantity-row").locator(".od-qty-input")).toBeVisible();
  const sell = cellAt(page, "sell", 70_100);
  const buy = cellAt(page, "buy", 69_800);
  for (const target of [sell, buy]) {
    await expect(target).toBeVisible();
    expect((await target.boundingBox())!.width).toBeGreaterThanOrEqual(32);
  }
  const band = (target: typeof sell) => target.evaluate((el) => getComputedStyle(el).backgroundImage);
  const sellBand = await band(sell);
  const buyBand = await band(buy);
  expect(sellBand).toContain("linear-gradient");
  expect(buyBand).toContain("linear-gradient");
  expect(buyBand).not.toBe(sellBand);
  await sell.dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  expect(writesTo(api, "place")[0]!.body).toMatchObject({ code: CODE, side: "sell", price: 70_100 });
});

async function assertNarrowOrderWidths(
  page: Page,
  widths: readonly number[],
  padAt300Plus: string,
  extra?: (width: number) => Promise<void>,
): Promise<void> {
  const frame = page.locator('[data-canvas-window="order"]');
  await expect(win(page).locator(".mw-qty").first()).toBeVisible();
  for (const width of widths) {
    await frame.evaluate((element, w) => { (element as HTMLElement).style.width = `${w}px`; }, width);
    await expect.poll(async () => Math.round((await frame.boundingBox())!.width)).toBe(width);
    expect(await win(page).locator(".mw-lr").first().evaluate((row) => getComputedStyle(row).paddingLeft), `${width}`).toBe(width < 300 ? "2px" : padAt300Plus);
    expect(await cutTexts(win(page)), `${width}`).toEqual([]);
    const qtyOverflow = await win(page).locator(".mw-qty").evaluateAll((cells) => cells.filter((qty) => qty.scrollWidth > qty.clientWidth).map((qty) => `${qty.textContent?.trim()}:${qty.scrollWidth}>${qty.clientWidth}`));
    expect(qtyOverflow, `${width}`).toEqual([]);
    if (extra) await extra(width);
  }
}

for (const ladderDensity of ["nano", "micro", "ultra", "compact", "normal", "spacious"] as const) test(`${ladderDensity} 간격 호가주문 창은 280–320px에서 300px 여백 기준선을 지키며 8자리 잔량·1억 넘는 손익 요약·미체결 합계 단추 글자가 잘리거나 겹치지 않는다`, async ({ page, scenario }) => {
  await openNarrowest(page, scenario, { rate: true, ladderDensity, levelQuantity: 12_345_678 });
  await assertNarrowOrderWidths(page, [280, 299, 300, 302, 310, 320], "12px", async (width) => {
    expect(await overlappingTexts(page.getByTestId("order-summary")), `${width}`).toEqual([]);
    expect(await win(page).locator(".mw-qty-value").first().evaluate((value) => getComputedStyle(value).paddingLeft), `${width}`).toBe("0px");
    await expect(page.getByTestId("summary-quantity"), `${width}`).toContainText("1,234,567");
    for (const total of await win(page).locator(".od-total").all()) {
      expect(await total.evaluate((button) => button.scrollWidth <= button.clientWidth), `${width}`).toBe(true);
    }
  });
});

test("좁은 호가주문 창의 짧은 잔량은 막대 끝에서 4px 떨어진다", async ({ page, scenario }) => {
  await openNarrowest(page, scenario, { rate: true, ladderDensity: "normal", levelQuantity: 12 });
  const frame = page.locator('[data-canvas-window="order"]');
  await frame.evaluate((element) => { (element as HTMLElement).style.width = "300px"; });
  await expect.poll(async () => Math.round((await frame.boundingBox())!.width)).toBe(300);
  const gaps = await win(page).locator(".mw-qty:has(> .mw-qty-value)").evaluateAll((cells) => cells.map((cell) => {
    const outer = cell.getBoundingClientRect();
    const inner = cell.querySelector(".mw-qty-value")!.getBoundingClientRect();
    return Math.round(cell.getAttribute("data-side") === "ask" ? outer.right - inner.right : inner.left - outer.left);
  }));
  expect(new Set(gaps)).toEqual(new Set([4]));
});

test("여유 밀도의 여유 간격 호가주문 창은 299–320px에서도 300px 기준선(14px)을 지키고 8자리 잔량이 칸을 넘지 않는다", async ({ page, scenario }) => {
  await useLook(page, "editorial-dark", "spacious");
  await openNarrowest(page, scenario, { rate: true, ladderDensity: "spacious", levelQuantity: 12_345_678 });
  await assertNarrowOrderWidths(page, [299, 300, 302, 310, 320], "14px");
});

test("여유 간격 호가주문 창은 360px 이상 경계 폭에서도 등락률을 유지하며 8자리 잔량이 잔량 칸을 넘지 않는다", async ({ page, scenario }) => {
  await openNarrowest(page, scenario, { rate: true, ladderDensity: "spacious", levelQuantity: 12_345_678, openOrders: [openOrder("0000001", "buy", 69_900, 120_000)] });
  await assertNarrowOrderWidths(page, [360, 380, 409, 410, 411, 429, 430, 468, 480], "12px", async (width) => {
    await expect(win(page).locator(".mw-px small").first(), `${width}`).toBeVisible();
  });
});

test("여유 밀도의 여유 간격 호가주문 창은 360px 이상 경계 폭에서도 등락률을 유지하며 8자리 잔량이 잔량 칸을 넘지 않는다", async ({ page, scenario }) => {
  await useLook(page, "editorial-dark", "spacious");
  await openNarrowest(page, scenario, { rate: true, ladderDensity: "spacious", levelQuantity: 12_345_678, openOrders: [openOrder("0000001", "buy", 69_900, 120_000)] });
  await assertNarrowOrderWidths(page, [360, 380, 409, 410, 411, 429, 430, 468, 480], "14px", async (width) => {
    await expect(win(page).locator(".mw-px small").first(), `${width}`).toBeVisible();
  });
});

test("등락률을 끈 여유 밀도의 여유 간격 호가주문 창은 360px 이상 경계 폭에서도 8자리 잔량이 잔량 칸을 넘지 않는다", async ({ page, scenario }) => {
  await useLook(page, "editorial-dark", "spacious");
  await openNarrowest(page, scenario, { rate: false, ladderDensity: "spacious", levelQuantity: 12_345_678 });
  await assertNarrowOrderWidths(page, [360, 409, 410, 411, 429, 430], "14px");
});

test("합계 줄은 320–400px에서 양쪽 여러 건 큰 미체결 단추와 8자리 총잔량이 함께 있어도 단추가 줄지 않고 창 안에 다 보인다", async ({ page, scenario }) => {
  const sells = [70_100, 70_200, 70_300].map((price, index) => openOrder(`000010${index}`, "sell", price, 4_115_226));
  const buys = [69_900, 69_800, 69_700].map((price, index) => openOrder(`000020${index}`, "buy", price, 4_115_226));
  await openNarrowest(page, scenario, { rate: true, openOrders: [...sells, ...buys] });
  const frame = page.locator('[data-canvas-window="order"]');
  for (const width of [320, 340, 359, 361, 362, 380, 392, 396, 400]) {
    await frame.evaluate((element, w) => { (element as HTMLElement).style.width = `${w}px`; }, width);
    await expect.poll(async () => Math.round((await frame.boundingBox())!.width)).toBe(width);
    const fit = await win(page).evaluate((order) => {
      const edge = order.getBoundingClientRect();
      return [...order.querySelectorAll<HTMLElement>(".od-total")].map((button) => {
        const box = button.getBoundingClientRect();
        return { text: button.textContent, inside: box.left >= edge.left - 1 && box.right <= edge.right + 1, whole: button.scrollWidth <= button.clientWidth };
      });
    });
    expect(fit, `${width}`).toEqual([{ text: "1,234.6만 (3)", inside: true, whole: true }, { text: "1,234.6만 (3)", inside: true, whole: true }]);
    expect(await cutTexts(win(page).locator(".od-footer")), `${width}`).toEqual([]);
  }
});

test("등락률을 켠 체결 상자 가격은 창 폭을 480px에서 줄여 갈 때 한 번 숨으면 다시 나타나지 않는다", async ({ page, scenario }) => {
  await openNarrowest(page, scenario, { rate: true });
  const frame = page.locator('[data-canvas-window="order"]');
  const shown: boolean[] = [];
  for (const width of [480, 460, 440, 431, 430, 429, 411, 410, 409, 380, 361, 360, 359, 340, 321, 320, 319, 301, 300, 299, 280]) {
    await frame.evaluate((element, w) => { (element as HTMLElement).style.width = `${w}px`; }, width);
    await expect.poll(async () => Math.round((await frame.boundingBox())!.width)).toBe(width);
    shown.push(await win(page).locator(".mw-trade-price").first().isVisible());
  }
  const firstHidden = shown.indexOf(false);
  expect(firstHidden).toBeGreaterThanOrEqual(0);
  expect(shown.slice(firstHidden)).toEqual(shown.slice(firstHidden).map(() => false));
});

test("자금 창은 열 때 예상 예수금을 읽어 부족·신용·계좌 전체를 보이고 실패하면 다시 시도하며 좁은 폭에서 넘치지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.holdings = [HOLDING];
  api.balanceTotals = { totalPurchase: 1_000_000_000, totalEvaluation: 876_543_211, totalProfit: -123_456_789, asset: 1_396_543_211 };
  api.funds = { d1: 520_000_000, d2: -1_240_000, withdrawable: 0, loan: 10_000_000, collateralRate: "168.42" };
  api.fundsFail = true;
  await page.setViewportSize({ width: 1440, height: 1100 });
  await openOrderWindow(page, scenario, true);
  await win(page).evaluate((order) => {
    const box = order.closest<HTMLElement>(".dock-window-host")!;
    box.style.flex = "none";
    box.style.height = "600px";
  });
  const fundsReads = () => api.seen.filter((item) => item.path === "/api/trading/funds").length;
  await expect(page.getByTestId("summary-buyable")).toContainText("500,000,000원");
  expect(fundsReads()).toBe(0);

  await page.getByTestId("summary-buyable").click();
  const panel = page.getByTestId("funds-panel");
  await expect(panel.getByTestId("funds-deposit-today")).toContainText("520,000,000원");
  await expect(panel.getByTestId("funds-failure")).toBeVisible({ timeout: 15_000 });
  await expect(panel.getByTestId("funds-cash")).toContainText("500,000,000원");
  await expect(panel.getByTestId("funds-asset")).toContainText("1,396,543,211원");

  api.fundsFail = false;
  await panel.getByRole("button", { name: "다시 시도" }).click();
  await expect(panel.getByTestId("funds-deposit-settled")).toContainText("-1,240,000원");
  await expect(panel.getByTestId("funds-shortage")).toContainText("D+2에 1,240,000원이 모자랍니다");
  await expect(panel.getByTestId("funds-withdrawable")).toContainText("0원");
  await expect(panel.getByTestId("funds-loan")).toContainText("168.42%");
  await expect(panel.getByTestId("funds-failure")).toHaveCount(0);
  expect(await panel.evaluate((box) => box.scrollWidth <= box.clientWidth)).toBe(true);
});

test("높이 440px 아래에서도 보유 요약과 현금 단추는 항상 보이고 연동 종목이 바뀌어도 유지된다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario).holdings = [HOLDING];
  await openOrderWindow(page, scenario, true);
  const host = () => win(page).evaluate((order) => order.closest<HTMLElement>(".dock-window-host")!.style.cssText);
  const setHostHeight = (height: string) => win(page).evaluate((order, h) => {
    const box = order.closest<HTMLElement>(".dock-window-host")!;
    box.style.flex = h === "" ? "" : "none";
    box.style.height = h;
  }, height);
  const summary = page.getByTestId("order-summary");
  const buyable = page.getByTestId("summary-buyable");

  await setHostHeight("600px");
  await expect(summary).toBeVisible();
  await expect(buyable).toBeVisible();
  await expect(page.getByTestId("order-summary-toggle")).toHaveCount(0);

  await buyable.click();
  await expect(page.getByTestId("funds-panel")).toBeVisible();
  await setHostHeight("400px");
  await expect(summary).toBeVisible();
  await expect(buyable).toBeVisible();
  await expect(page.getByTestId("funds-panel")).toBeVisible();
  await expect(page.getByTestId("order-summary-toggle")).toHaveCount(0);

  await page.keyboard.press("Escape");
  await cell(page, 2).click();
  await expect(win(page)).toHaveAttribute("data-symbol", "000660");
  expect(await host()).toContain("height: 400px");
  await expect(summary).toBeVisible();
  await expect(buyable).toBeVisible();
  await setHostHeight("");
});

test("높이 440px 아래 호가주문 창은 보유 요약과 현금 단추를 유지하면서 빈 상태 줄만 접고 주문 결과가 오면 상태 줄이 돌아온다", async ({ page, scenario }) => {
  const api = await openNarrowest(page, scenario, { rate: true });
  const frame = page.locator('[data-canvas-window="order"]');
  const summary = page.getByTestId("order-summary");
  const buyable = page.getByTestId("summary-buyable");
  const slotHeight = () => page.getByTestId("order-status-slot").evaluate((slot) => Math.round(slot.getBoundingClientRect().height));
  await expect(summary).toBeVisible();
  await expect(buyable).toBeVisible();
  await expect(page.getByTestId("order-summary-toggle")).toHaveCount(0);
  expect(await slotHeight()).toBe(24);

  await frame.evaluate((element) => { (element as HTMLElement).style.height = "394px"; });
  await expect(summary).toBeVisible();
  await expect(buyable).toBeVisible();
  await expect(page.getByTestId("order-summary-toggle")).toHaveCount(0);
  await expect.poll(slotHeight).toBe(0);
  expect(await cutTexts(win(page))).toEqual([]);

  await cellAt(page, "sell", 70_100).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  await expect(page.getByTestId("order-status")).toBeVisible();
  expect(await slotHeight()).toBe(24);
});

test("등락률을 끈 10호가 창을 최소 폭 200px로 줄여도 잔량·총잔량 글자가 잘리지 않는다", async ({ page, scenario }) => {
  await openNarrowest(page, scenario);
  const book = page.getByTestId("book-window");
  expect((await page.locator('[data-canvas-window="book"]').boundingBox())!.width).toBeCloseTo(200, 0);
  expect(await cutTexts(book)).toEqual([]);
});

test("호가주문 창은 호가 간격별 20행 최소 높이와 최소 폭 280px을 지키고 300px 아래에서는 정보 카드를 숨기며 체결강도와 프리셋이 잘리지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 69_900, 10)]);
  api.holdings = [HOLDING];
  nxtTraded(scenario, true);
  pinQuote(scenario, CODE, BASE);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: askAtLastSnapshot() });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "order", link: null, kind: "order", venue: "krx" },
  ];
  const canvas = { rects: { "cell-0": { x: 0.7, y: 0, w: 0.3, h: 0.3 }, order: { x: 0.01, y: 0.01, w: 0.05, h: 0.05 } }, order: ["cell-0", "order"] };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas", orderSettings: { ...DEFAULT_ORDER_SETTINGS, ladderDensity: "normal", rate: true } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(ladderRows(page)).toHaveCount(20);
  await expect(page.getByTestId("summary-quantity")).toContainText("120");
  await expect(page.getByTestId("summary-buyable")).toContainText("500,000,000원");
  lastTrade(scenario, BASE, 1, 123);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(1);
  await expect(page.getByTestId("ladder-strength")).toContainText("체결강도");

  const orderFrame = page.locator('[data-canvas-window="order"]');
  const frameSize = async () => {
    const box = (await orderFrame.boundingBox())!;
    return { w: Math.round(box.width), h: Math.round(box.height) };
  };
  await expect.poll(frameSize).toEqual({ w: 280, h: 636 });

  await openSettings(page);
  await pickLadderSpacing(page.getByTestId("order-settings"), "ultra");
  await page.keyboard.press("Escape");
  await expect(win(page)).toHaveAttribute("data-ladder-density", "ultra");
  await expect.poll(frameSize).toEqual({ w: 280, h: 508 });

  const assertCompactLayout = async (label: string) => {
    const ladderBox = (await page.getByTestId("price-ladder").boundingBox())!;
    const priceBox = (await ladderRows(page).first().locator(".mw-px").boundingBox())!;
    const card = infoCard(page);
    const strength = page.getByTestId("ladder-strength");
    await expect(strength, label).toBeVisible();
    if ((await win(page).boundingBox())!.width < 300) {
      await expect(card, label).toBeHidden();
    } else {
      await expect(card, label).toBeVisible();
      const cardBox = (await card.boundingBox())!;
      expect(cardBox.x, label).toBeGreaterThanOrEqual(priceBox.x + priceBox.width - 1);
      expect(cardBox.x + cardBox.width, label).toBeLessThanOrEqual(ladderBox.x + ladderBox.width + 1);
    }
    const strengthBox = (await strength.boundingBox())!;
    expect(strengthBox.x + strengthBox.width, label).toBeLessThanOrEqual(priceBox.x + 1);
    expect(strengthBox.x, label).toBeGreaterThanOrEqual(ladderBox.x - 1);

    const quantityRow = page.getByTestId("order-quantity-row");
    expect(await cutTexts(win(page)), label).toEqual([]);
    for (const row of [quantityRow, page.getByTestId("order-summary")]) {
      expect(await overlappingChildren(row), label).toEqual([]);
    }
    const presetFit = await quantityRow.evaluate((row) => {
      const rowBox = row.getBoundingClientRect();
      const buttons = [...row.querySelectorAll<HTMLElement>(".od-preset")];
      return {
        noHorizontalOverflow: row.scrollWidth <= row.clientWidth + 1,
        count: buttons.length,
        inside: buttons.every((button) => {
          const box = button.getBoundingClientRect();
          return box.width > 0 && box.left >= rowBox.left - 1 && box.right <= rowBox.right + 1;
        }),
      };
    });
    expect(presetFit, label).toEqual({ noHorizontalOverflow: true, count: 4, inside: true });
  };

  await assertCompactLayout("ultra 280px rate on");

  const cycle = page.locator(".od-preset-cycle");
  await expect(cycle).toBeVisible();
  await expect(cycle).toHaveText("금액");
  await cycle.click();
  await expect(cycle).toHaveText("매수");
  await cycle.click();
  await expect(cycle).toHaveText("매도");
  await cycle.click();
  await expect(cycle).toHaveText("금액");

  await openSettings(page);
  await page.getByRole("switch", { name: "등락률 표시" }).uncheck();
  await page.keyboard.press("Escape");
  await expect.poll(frameSize).toEqual({ w: 280, h: 508 });
  await assertCompactLayout("ultra 280px rate off");

  await openSettings(page);
  await page.getByRole("switch", { name: "등락률 표시" }).check();
  await page.keyboard.press("Escape");
  await expect.poll(frameSize).toEqual({ w: 280, h: 508 });
  await orderFrame.evaluate((element) => { element.style.width = "420px"; });
  await expect.poll(async () => Math.round((await orderFrame.boundingBox())!.width)).toBe(420);
  await assertCompactLayout("ultra 420px rate on");
});

test("보유가 없으면 평단가 점 안내 문구가 없고 사다리에도 점이 없다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario).holdings = [];
  await openOrderWindow(page, scenario);
  await openSettings(page);
  await expect(page.getByTestId("order-settings")).not.toContainText("보유 종목일 때 보입니다");
  await expect(page.getByTestId("ladder-mark")).toHaveCount(0);
});

test("보유가 있으면 안내가 없고 평단가 점이 가격 칸 안 가격 숫자 왼쪽에 있으며 끄면 점이 없다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario).holdings = [HOLDING];
  await openOrderWindow(page, scenario);
  await openSettings(page);
  await expect(page.getByTestId("order-settings")).not.toContainText("보유 종목일 때 보입니다");
  const mark = page.getByTestId("price-ladder").locator(".mw-px").getByTestId("ladder-mark");
  await expect(mark).toHaveCount(1);
  const dot = (await mark.boundingBox())!;
  const number = (await ladderRows(page).filter({ has: page.getByTestId("ladder-mark") }).locator(".mw-px-num").boundingBox())!;
  expect(dot.x + dot.width).toBeLessThanOrEqual(number.x);
  await page.getByRole("switch", { name: "평단가 점" }).uncheck();
  await expect(page.getByTestId("ladder-mark")).toHaveCount(0);
});

const stripAt = (page: Page, box: { x: number; y: number; width: number }, down: number) => page.screenshot({ clip: { x: Math.round(box.x) + 2, y: Math.round(box.y) + down, width: Math.max(1, Math.round(box.width) - 4), height: 1 } });
const hasLineOnTop = async (page: Page, box: { x: number; y: number; width: number }) => !(await stripAt(page, box, 0)).equals(await stripAt(page, box, 1));
const boxOfCell = async (locator: Locator) => (await locator.boundingBox())!;

test("구분선을 켜도 상세 정보 카드와 체결 상자 안에는 가로줄이 없고 주문·가격 칸 사이에는 있으며 끄면 어디에도 없다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), orderSettings: { ...DEFAULT_ORDER_SETTINGS, ladderDensity: "normal" } });
  await openOrderWindow(page, scenario);
  const rowDividers = () => ladderRows(page).evaluateAll((rows) => rows.map((row) => {
    const bg = getComputedStyle(row).backgroundImage;
    return bg === "none" ? null : bg;
  }));
  const heights = () => ladderRows(page).evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
  const infoCell = (row: number) => ladderRows(page).nth(row).locator(".mw-qty[data-side=bid]");
  const askCell = (row: number) => ladderRows(page).nth(row).locator(".mw-qty[data-side=ask]");
  const priceCell = (row: number) => ladderRows(page).nth(row).locator(".mw-px");
  const orderCell = (row: number) => ladderRows(page).nth(row).locator(".od-cell").first();
  const boxLayer = page.getByTestId("ladder-box-layer").locator(".mw-box");
  const underRowTop = async (cellLocator: Locator, row: number) => ({ ...(await boxOfCell(cellLocator)), y: (await boxOfCell(ladderRows(page).nth(row))).y });
  await expect(ladderRows(page)).toHaveCount(20);
  await expect(page.getByTestId("ladder-info")).toHaveCount(7);
  await scrollLadder(page, 0);

  const on = await rowDividers();
  expect(on[0]).toBeNull();
  const lines = on.slice(1);
  expect(lines.every((line) => line !== null)).toBe(true);
  const middle = on[10]!;
  expect(lines.filter((line) => line !== middle)).toHaveLength(18);
  expect(new Set(await heights())).toEqual(new Set([24]));

  const card = await boxOfCell(infoCard(page));
  for (const row of [1, 3, 6]) {
    const cell = await boxOfCell(infoCell(row));
    expect(cell.y).toBeGreaterThanOrEqual(card.y);
    expect(cell.y + cell.height).toBeLessThanOrEqual(card.y + card.height);
    expect(await hasLineOnTop(page, cell), `카드 ${row}행`).toBe(false);
    expect(await hasLineOnTop(page, await boxOfCell(askCell(row))), `매도 잔량 칸 ${row}행`).toBe(true);
    expect(await hasLineOnTop(page, await underRowTop(priceCell(row), row)), `가격 칸 ${row}행`).toBe(true);
    expect(await hasLineOnTop(page, await underRowTop(orderCell(row), row)), `주문 칸 ${row}행`).toBe(true);
  }
  await scrollLadder(page, "end");
  expect(await hasLineOnTop(page, await boxOfCell(infoCell(12))), "정보 칸이 없는 행의 매수 잔량 칸").toBe(true);
  const layer = await boxOfCell(boxLayer);
  expect(await hasLineOnTop(page, layer), "체결 상자 위 가장자리의 가운데 선").toBe(true);
  for (const row of [11, 13, 17]) {
    const rowTop = (await boxOfCell(ladderRows(page).nth(row))).y;
    expect(await hasLineOnTop(page, { x: layer.x, y: rowTop, width: layer.width }), `체결 상자 안 ${row}행 위`).toBe(false);
    expect(await hasLineOnTop(page, await underRowTop(priceCell(row), row)), `${row}행 가격 칸`).toBe(true);
  }

  await openSettings(page);
  await page.getByRole("switch", { name: "구분선" }).uncheck();
  expect((await rowDividers()).every((line) => line === null)).toBe(true);
  expect(new Set(await heights())).toEqual(new Set([24]));
  await page.keyboard.press("Escape");
  await scrollLadder(page, 0);
  for (const row of [1, 3, 6]) {
    expect(await hasLineOnTop(page, await boxOfCell(infoCell(row))), `끈 뒤 매수 잔량 칸 ${row}행`).toBe(false);
    expect(await hasLineOnTop(page, await boxOfCell(askCell(row))), `끈 뒤 매도 잔량 칸 ${row}행`).toBe(false);
    expect(await hasLineOnTop(page, await underRowTop(priceCell(row), row)), `끈 뒤 가격 칸 ${row}행`).toBe(false);
  }
  await scrollLadder(page, "end");
  expect(await hasLineOnTop(page, await underRowTop(priceCell(13), 13)), "끈 뒤 가격 칸 13행").toBe(false);
  expect(await hasLineOnTop(page, await boxOfCell(boxLayer)), "끈 뒤 체결 상자 위").toBe(false);
});

test("호가주문창도 매도 1호가가 현재가와 같으면 매도 10단·매수 10단이 가운데 선 양쪽에 모두 보인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario, false, "krx", undefined, false, askAtLastSnapshot());
  const prices = ladderRows(page).locator(".mw-px-num");
  await expect(prices.nth(0)).toHaveText("70,900");
  await expect(prices.nth(9)).toHaveText("70,000");
  await expect(prices.nth(10)).toHaveText("69,900");
  await expect(prices.nth(19)).toHaveText("69,000");
  await expect(ladderRows(page).locator(".mw-qty[data-side=ask] .mw-qty-value")).toHaveCount(10);
  await expect(ladderRows(page).locator(".mw-qty[data-side=bid] .mw-qty-value")).toHaveCount(10);
  for (let row = 0; row < 10; row++) await expect(ladderRows(page).nth(row).locator(".mw-qty[data-side=ask] .mw-qty-value")).toHaveCount(1);
  for (let row = 10; row < 20; row++) await expect(ladderRows(page).nth(row).locator(".mw-qty[data-side=bid] .mw-qty-value")).toHaveCount(1);
  await expect(page.locator(".mw-lr[data-current]")).toContainText("70,000");
});

test("호가 사이 빈 가격 건너뛰기를 켜면 벌어진 호가에서도 매도 10단·매수 10단이 모두 보이고 설정이 저장되며 끄면 빈 가격 행이 돌아온다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario, false, "krx", undefined, false, askAtLastSnapshot(200));
  const prices = ladderRows(page).locator(".mw-px-num");
  const bids = ladderRows(page).locator(".mw-qty[data-side=bid] .mw-qty-value");
  await expect(prices.nth(10)).toHaveText("69,900");
  await expect(bids).toHaveCount(8);
  await openSettings(page);
  const option = page.getByRole("switch", { name: "호가 사이 빈 가격 건너뛰기" });
  await expect(option).not.toBeChecked();
  await expect(option).not.toHaveAttribute("title");
  await option.check();
  await expect(prices.nth(9)).toHaveText("70,000");
  await expect(prices.nth(10)).toHaveText("69,700");
  await expect(prices.nth(19)).toHaveText("68,800");
  await expect(bids).toHaveCount(10);
  await expect(ladderRows(page).locator(".mw-qty[data-side=ask] .mw-qty-value")).toHaveCount(10);
  await pollSaved(() => publicSettings(scenario)?.orderSettings).toMatchObject({ skipSpreadGap: true });
  await option.uncheck();
  await expect(prices.nth(10)).toHaveText("69,900");
  await expect(bids).toHaveCount(8);
  await pollSaved(() => publicSettings(scenario)?.orderSettings).toMatchObject({ skipSpreadGap: false });
});

test("평단가 점은 평단가의 호가 행이 사라지면 옆 행으로 옮기지 않고 함께 사라지며 그 행이 돌아오면 다시 찍힌다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario).holdings = [{ ...HOLDING, averagePrice: 70_110 }];
  const gappedSnapshot = {
    ...askAtLastSnapshot(),
    asks: [0, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((step, i) => ({ price: 70_000 + 100 * step, quantity: 10 + i })),
  };
  await openOrderWindow(page, scenario, false, "krx", undefined, false, gappedSnapshot);
  const prices = ladderRows(page).locator(".mw-px-num");
  const markedPrices = ladderRows(page).filter({ has: page.getByTestId("ladder-mark") }).locator(".mw-px-num");
  await expect(prices.nth(8)).toHaveText("70,100");
  await expect(markedPrices).toHaveText(["70,100"]);

  await openSettings(page);
  const skipGaps = page.getByRole("switch", { name: "호가 사이 빈 가격 건너뛰기" });
  await skipGaps.check();
  await expect(prices.nth(8)).toHaveText("70,200");
  await expect(markedPrices).toHaveCount(0);
  await skipGaps.uncheck();
  await expect(markedPrices).toHaveText(["70,100"]);
});

test("호가 사이 빈 가격 건너뛰기를 켜면 1호가가 붙어 있어도 매도·매수 단 사이의 빈 가격 행을 건너뛰고 새로고침 뒤에도 유지된다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  const gappedSnapshot = {
    ...askAtLastSnapshot(),
    asks: [0, 2, 5, 6, 9, 11, 14, 15, 18, 22].map((step, i) => ({ price: 70_000 + 100 * step, quantity: 10 + i })),
    bids: [0, 2, 4, 7, 10, 12, 15, 17, 20, 25].map((step, i) => ({ price: 69_900 - 100 * step, quantity: 20 + i })),
  };
  await openOrderWindow(page, scenario, false, "krx", undefined, false, gappedSnapshot);
  const prices = ladderRows(page).locator(".mw-px-num");
  const asks = ladderRows(page).locator(".mw-qty[data-side=ask] .mw-qty-value");
  const bids = ladderRows(page).locator(".mw-qty[data-side=bid] .mw-qty-value");
  await expect(prices.nth(8)).toHaveText("70,100");
  await expect(asks).toHaveCount(5);
  await expect(bids).toHaveCount(4);

  await openSettings(page);
  await page.getByRole("switch", { name: "호가 사이 빈 가격 건너뛰기" }).check();
  await expect(prices.nth(9)).toHaveText("70,000");
  await expect(prices.nth(8)).toHaveText("70,200");
  await expect(prices.nth(7)).toHaveText("70,500");
  await expect(prices.nth(0)).toHaveText("72,200");
  await expect(prices.nth(10)).toHaveText("69,900");
  await expect(prices.nth(11)).toHaveText("69,700");
  await expect(prices.nth(19)).toHaveText("67,400");
  await expect(asks).toHaveCount(10);
  await expect(bids).toHaveCount(10);
  await pollSaved(() => publicSettings(scenario)?.orderSettings).toMatchObject({ skipSpreadGap: true });

  await page.reload();
  await orderConnected(page);
  await expect(prices.nth(8)).toHaveText("70,200");
  await expect(prices.nth(11)).toHaveText("69,700");
  await expect(asks).toHaveCount(10);
  await expect(bids).toHaveCount(10);
});

test("금액 프리셋 2에 750을 입력하고 Enter를 누르면 단추가 바로 750만이 되고 새로고침해도 유지되며 틀린 값은 되돌린다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await openSettings(page);
  const preset = page.getByRole("textbox", { name: "금액 프리셋 2", exact: true });
  const buttons = page.getByRole("group", { name: "금액 프리셋" }).getByRole("button");
  await preset.fill("750");
  await expect(buttons.nth(1)).toHaveText("750만");
  await preset.press("Enter");
  await page.reload();
  await orderConnected(page);
  await expect(buttons.nth(1)).toHaveText("750만");
  await openSettings(page);
  await preset.fill("0");
  await expect(buttons.nth(1)).toHaveText("750만");
  await preset.blur();
  await expect(preset).toHaveValue("750");
});

test("주문 입력은 한 줄로 사다리 위에, 총잔량 띠와 그 위 접수 합계 줄은 사다리 아래에 있다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await win(page).evaluate((element) => { element.style.width = "421px"; });
  const ladder = page.getByTestId("order-ladder");
  const ladderTop = await topOf(ladder);
  const ladderBottom = ladderTop + (await ladder.boundingBox())!.height;
  const inputLine = [page.getByRole("textbox", { name: "수량" }), ...(await page.getByRole("group", { name: "금액 프리셋" }).getByRole("button").all())];
  expect(inputLine).toHaveLength(5);
  const topsInLine = await Promise.all(inputLine.map(topOf));
  expect(new Set(topsInLine.map(Math.round)).size).toBe(1);
  expect(Math.round(await topOf(page.getByTestId("order-settings-button")))).toBeLessThan(Math.round(topsInLine[0]!));
  const firstRow = ladderRows(page).first();
  await expect(page.getByTestId("order-status")).toHaveCount(0);
  await expect(win(page)).not.toContainText("호가 칸을 더블클릭해 주문합니다");
  const quantityBottom = await page.getByRole("textbox", { name: "수량" }).evaluate((element) => element.getBoundingClientRect().bottom);
  await expect(page.getByTestId("order-colhead")).toHaveCount(0);
  expect((await topOf(firstRow)) - quantityBottom).toBeLessThan(16);
  expect(await topOf(page.getByTestId("order-total-ask"))).toBeGreaterThanOrEqual(ladderBottom);
  expect(await topOf(page.getByTestId("order-total-sell"))).toBeGreaterThanOrEqual(ladderBottom);
  expect(Math.abs((await topOf(page.getByTestId("order-total-sell"))) - (await topOf(page.getByTestId("order-total-ask"))))).toBeLessThanOrEqual(6);
  await expect(page.getByTestId("order-tape")).toHaveCount(0);
  await expect(page.getByTestId("order-quote")).toHaveCount(0);
});

test("기본 프리셋은 같은 줄에 100만·500만·1000만·5000만이다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await win(page).evaluate((element) => { element.style.width = "421px"; });
  const presets = page.getByRole("group", { name: "금액 프리셋" }).getByRole("button");
  await expect(presets).toHaveText(["100만", "500만", "1,000만", "5,000만"]);
  const input = Math.round(await topOf(page.getByRole("textbox", { name: "수량" })));
  expect((await tops(presets)).map(Math.round)).toEqual([input, input, input, input]);
});

test("금액 프리셋 4개는 글자 폭만큼 놓이고 더 긴 값도 잘리지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await win(page).evaluate((element) => { element.style.width = "421px"; });
  const row = page.getByTestId("order-quantity-row");
  const presets = row.getByRole("group", { name: "금액 프리셋" }).getByRole("button");
  const sizes = () => presets.evaluateAll((buttons) => buttons.map((button) => { const box = button.getBoundingClientRect(); return { width: Math.round(box.width * 2) / 2, height: Math.round(box.height), cut: button.scrollWidth > button.clientWidth }; }));
  await page.evaluate(() => document.fonts.ready);
  const initial = await sizes();
  for (const item of initial) {
    expect(item.height).toBe(24);
    expect(item.cut).toBe(false);
  }
  await openSettings(page);
  await page.getByRole("textbox", { name: "금액 프리셋 4" }).fill("99999");
  await page.keyboard.press("Escape");
  await expect(presets.last()).toHaveText("99,999만");
  const widened = await sizes();
  expect(widened[3]!.width).toBeGreaterThan(widened[0]!.width);
  expect(widened[3]!.cut).toBe(false);
});

const quantityField = (page: Page) => page.getByRole("textbox", { name: "수량" });
const amountPresetButtons = (page: Page) => page.getByRole("group", { name: "금액 프리셋" }).getByRole("button");

test("수량 칸 가운데에 숫자 아닌 글자를 쳐도 커서가 제자리에 있고 싼 종목의 큰 수량도 칸 안에 다 보인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  lastTrade(scenario, 1_000);
  const field = quantityField(page);
  await field.fill("1234");
  await field.evaluate((element: HTMLInputElement) => element.setSelectionRange(2, 2));
  await page.keyboard.type("a");
  await page.keyboard.type("5");
  await expect(field).toHaveValue("12534");
  await field.fill("1234");
  await field.evaluate((element: HTMLInputElement) => element.setSelectionRange(1, 3));
  await page.keyboard.type("a");
  await expect(field).toHaveValue("14");
  expect(await field.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(1);
  await amountPresetButtons(page).last().click();
  await expect(field).toHaveValue("50000");
  expect(await field.evaluate((element: HTMLInputElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test("폭 420px에서 6·7자리 수량이 잘리지 않고 창이 넓으면 수량 칸이 84px까지 넓어진다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const field = quantityField(page);
  await win(page).evaluate((element) => { element.style.width = "420px"; });
  const width = (await field.boundingBox())!.width;
  expect(width).toBeGreaterThanOrEqual(60);
  expect(width).toBeLessThanOrEqual(84);
  for (const digits of ["100000", "1000000"]) {
    await field.fill(digits);
    await expect(field).toHaveValue(digits);
    expect(await field.evaluate((element: HTMLInputElement) => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
  await win(page).evaluate((element) => { element.style.width = "340px"; });
  await expect.poll(async () => (await field.boundingBox())!.width).toBeLessThan(84);
  expect((await field.boundingBox())!.width).toBeGreaterThanOrEqual(60);
  await win(page).evaluate((element) => { element.style.width = "600px"; });
  await expect.poll(async () => Math.round((await field.boundingBox())!.width)).toBe(84);
});

test("수량 칸을 클릭하면 기존 값이 모두 선택되어 바로 덮어쓸 수 있다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const field = quantityField(page);
  await expect(field).toHaveValue("10");

  await field.click();
  expect(await field.evaluate((element: HTMLInputElement) => ({ start: element.selectionStart, end: element.selectionEnd }))).toEqual({ start: 0, end: 2 });
  await page.keyboard.type("250");
  await expect(field).toHaveValue("250");

  await field.click();
  expect(await field.evaluate((element: HTMLInputElement) => ({ start: element.selectionStart, end: element.selectionEnd }))).toEqual({ start: 0, end: 3 });
  await page.keyboard.type("75");
  await expect(field).toHaveValue("75");
});

test("상세 정보 카드가 사다리 1~10행 자리에 있고 시세 쪽에 시가·고가·저가·KRX종가·기준가·거래량·거래대금 값이 맞다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const info = page.getByTestId("ladder-info");
  await expect(info).toHaveCount(7);
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_1);
  await expect(infoValues(page)).toHaveText(["69,900", "70,400", "69,400", "—", "70,000", "123만", "864억"]);
  const rowTops = await tops(ladderRows(page));
  expect(await tops(info)).toEqual([0, 1, 2, 3, 4, 5, 6].map((row) => rowTops[row]));
  const card = (await infoCard(page).boundingBox())!;
  const price = (await ladderRows(page).first().locator(".mw-px").boundingBox())!;
  expect(card.y).toBeCloseTo(rowTops[0]!, 0);
  expect(card.height).toBe(10 * 21);
  expect(card.x).toBeGreaterThanOrEqual(price.x + price.width - 1);
});

test("정보란은 점 두 개와 빈 영역 어디를 눌러도 서로 바뀌고 높이와 점 자리는 그대로다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_1);
  const beforeHeight = (await infoCard(page).boundingBox())!.height;
  const dots = [await center(infoDots(page).nth(0)), await center(infoDots(page).nth(1))];
  const emptyBelowRows = async () => {
    const flip = (await infoFlip(page).boundingBox())!;
    return { x: flip.x + 4, y: flip.y + 4 };
  };
  const spots = [dots[0]!, dots[0]!, dots[1]!, dots[1]!, await emptyBelowRows()];
  for (const [index, spot] of spots.entries()) {
    await page.mouse.click(spot.x, spot.y);
    await expect(infoLabels(page)).toHaveText(index % 2 === 0 ? INFO_PAGE_2 : INFO_PAGE_1);
    expect((await infoCard(page).boundingBox())!.height).toBe(beforeHeight);
    expect([await center(infoDots(page).nth(0)), await center(infoDots(page).nth(1))]).toEqual(dots);
  }
  const back = await emptyBelowRows();
  await page.mouse.click(back.x, back.y);
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_1);
});

test("정보란 넘김 단추는 초점을 지키며 Enter·Space로 바뀐다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await infoFlip(page).focus();
  await page.keyboard.press("Enter");
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_2);
  await expect(infoFlip(page)).toBeFocused();
  await expect(infoFlip(page)).toHaveAccessibleName("시세 정보 보기");
  await page.keyboard.press("Space");
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_1);
});

test("호가주문창에서 카드를 더블클릭해도 주문 요청이 없다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const info = page.getByTestId("ladder-info");
  await info.first().dblclick();
  await info.last().dblclick();
  await infoCard(page).dblclick({ position: { x: 3, y: 3 } });
  await infoFlip(page).dblclick();
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_1);
  await expect(page.getByTestId("order-ladder")).not.toHaveAttribute("data-dragging", "");
  expect(api.writes).toEqual([]);
  expect(writesTo(api, "place")).toHaveLength(0);
});

test("체결강도는 11행, 체결은 12행부터 같은 top에 있고 새 체결이 맨 위이며 왼쪽 테두리와 대량 글자·막대가 없다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const before = await tops(ladderRows(page));
  lastTrade(scenario, 70_000, 1, 3);
  lastTrade(scenario, 70_100, 2, 1_200_000);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(2);
  await expect(page.getByTestId("ladder-strength")).toContainText("체결강도");
  const rowTops = await tops(ladderRows(page));
  expect(rowTops).toEqual(before);
  expect(await tops(page.getByTestId("ladder-strength"))).toEqual([rowTops[10]]);
  expect(await tops(page.getByTestId("ladder-trade"))).toEqual(rowTops.slice(11, 13));
  await expect(page.getByTestId("ladder-trade").first()).toHaveAttribute("data-price", "70100");
  const tradeParts = await page.getByTestId("ladder-trade").evaluateAll((rows) => rows.map((row) => ({ count: row.children.length, text: row.textContent ?? "", border: getComputedStyle(row).borderLeftWidth, priceRight: row.children[0]!.getBoundingClientRect().right, qtyLeft: row.children[1]!.getBoundingClientRect().left })));
  for (const part of tradeParts) {
    expect(part.count).toBe(2);
    expect(part.border).toBe("0px");
    expect(part.text).not.toMatch(/\d{2}:\d{2}:\d{2}/);
    expect(part.priceRight).toBeLessThanOrEqual(part.qtyLeft);
  }
  const columns = await page.getByTestId("ladder-trade").evaluateAll((rows) => rows.map((row) => [row.children[0]!.getBoundingClientRect().left, row.children[1]!.getBoundingClientRect().right].map((x) => Math.round(x * 10) / 10)));
  expect(columns[0]).toEqual(columns[1]);
  lastTrade(scenario, 70_200, 3, 3);
  await expect(page.getByTestId("ladder-trade").first()).toHaveAttribute("data-price", "70200");
  await expect(win(page)).not.toContainText("대량");
  await expect(page.locator(".mw-trade i")).toHaveCount(0);
});

type TradePart = { gapToScrollbar: number; price: string | null; shown: string | null; fontSize: string; qtyScrollWidth: number; qtyClientWidth: number; qtyLeft: number; qtyRight: number; boxLeft: number; boxRight: number; priceLeft: number; priceRight: number; qtyZ: string; priceZ: string; qtyBackground: string; topAtOverlap: string | null };

const readTradeParts = (page: Page): Promise<TradePart[]> => page.getByTestId("ladder-trade").evaluateAll((rows) => rows.map((row) => {
  const [price, qty] = [row.children[0]!, row.children[1]!];
  const box = row.parentElement!.getBoundingClientRect();
  const [priceRect, qtyRect] = [price.getBoundingClientRect(), qty.getBoundingClientRect()];
  const priceText = document.createRange();
  priceText.selectNodeContents(price.firstChild!);
  const priceRight = priceText.getBoundingClientRect().right;
  const overlaps = priceRight > qtyRect.left;
  const point = [qtyRect.left + 1, qtyRect.top + qtyRect.height / 2] as const;
  const stack = overlaps ? document.elementsFromPoint(point[0], point[1]) : [];
  const topAtOverlap = !overlaps ? null : !stack.includes(row) ? "offscreen" : stack[0] === qty ? "qty" : "other";
  return { gapToScrollbar: box.left + row.parentElement!.clientWidth - qtyRect.right, price: price.textContent, shown: qty.textContent, fontSize: getComputedStyle(qty).fontSize, qtyScrollWidth: qty.scrollWidth, qtyClientWidth: qty.clientWidth, qtyLeft: qtyRect.left, qtyRight: qtyRect.right, boxLeft: box.left, boxRight: box.right, priceLeft: priceRect.left, priceRight, qtyZ: getComputedStyle(qty).zIndex, priceZ: getComputedStyle(price).zIndex, qtyBackground: getComputedStyle(qty).backgroundColor, topAtOverlap };
}));

const OVERLAP_TRADES: [number, number][] = [[70_000, 7], [70_100, 600], [70_200, 9_999], [70_300, 12_345], [70_400, 999_999], [70_500, 9_999_999]];

test("470px 호가주문창에서 수량은 쉼표 숫자 그대로 끝까지 상자 안에 보이고 겹친 가격 위에 불투명 배경으로 놓이며 열이 정렬된다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await win(page).evaluate((element) => { element.style.width = "470px"; });
  OVERLAP_TRADES.forEach(([price, qty], index) => lastTrade(scenario, price, index + 1, qty));
  await expect(page.getByTestId("ladder-trade")).toHaveCount(OVERLAP_TRADES.length);
  const parts = await readTradeParts(page);
  expect(parts.map((part) => part.shown)).toEqual(["9,999,999", "999,999", "12,345", "9,999", "600", "7"]);
  for (const part of parts) {
    const note = JSON.stringify(part);
    expect(part.fontSize).toBe("12px");
    expect(part.qtyScrollWidth, note).toBeLessThanOrEqual(part.qtyClientWidth);
    expect(part.qtyLeft, note).toBeGreaterThanOrEqual(part.boxLeft);
    expect(part.qtyRight, note).toBeLessThanOrEqual(part.boxRight);
    expect(part.gapToScrollbar, note).toBeGreaterThanOrEqual(5.99);
    expect(Number(part.qtyZ), note).toBeGreaterThan(Number(part.priceZ === "auto" ? 0 : part.priceZ));
    expect(part.qtyBackground, note).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
    if (part.topAtOverlap !== null && part.topAtOverlap !== "offscreen") expect(part.topAtOverlap, note).toBe("qty");
  }
  expect(parts.filter((part) => part.topAtOverlap === "qty").length).toBeGreaterThan(0);
  expect(new Set(parts.map((part) => Math.round(part.priceLeft * 10))).size).toBe(1);
  expect(new Set(parts.map((part) => Math.round(part.qtyRight * 10))).size).toBe(1);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: "../target/ux-screens/order-470.png" });
});

test("421px 호가주문창에서는 체결 상자가 가격을 빼고 수량만 상자 안에 쉼표 숫자 그대로 보인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await win(page).evaluate((element) => { element.style.width = "421px"; });
  OVERLAP_TRADES.forEach(([price, qty], index) => lastTrade(scenario, price, index + 1, qty));
  await expect(page.getByTestId("ladder-trade")).toHaveCount(OVERLAP_TRADES.length);
  await expect(page.locator(".mw-trade-price").first()).toBeHidden();
  const parts = await readTradeParts(page);
  expect(parts.map((part) => part.shown)).toEqual(["9,999,999", "999,999", "12,345", "9,999", "600", "7"]);
  for (const part of parts) {
    const note = JSON.stringify(part);
    expect(part.fontSize).toBe("12px");
    expect(part.qtyScrollWidth, note).toBeLessThanOrEqual(part.qtyClientWidth);
    expect(part.qtyLeft, note).toBeGreaterThanOrEqual(part.boxLeft);
    expect(part.qtyRight, note).toBeLessThanOrEqual(part.boxRight);
    expect(part.gapToScrollbar, note).toBeGreaterThanOrEqual(5.99);
  }
  expect(new Set(parts.map((part) => Math.round(part.qtyRight * 10))).size).toBe(1);
});

test("호가주문창 체결이 8건보다 많아 스크롤바가 보일 때 체결량 오른쪽 끝과 스크롤바 왼쪽 사이가 6px 이상이다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  for (let i = 0; i < 14; i++) lastTrade(scenario, 70_000 + i, i + 1, 1_000 + i);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(14);
  const gaps = await page.getByTestId("ladder-trade").evaluateAll((rows) => rows.map((row) => {
    const scroller = row.parentElement!;
    return scroller.getBoundingClientRect().left + scroller.clientWidth - row.children[1]!.getBoundingClientRect().right;
  }));
  for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(5.99);
});

test("호가주문창 체결 가격 왼쪽 끝과 같은 행 매도 주문 칸 오른쪽 끝 사이가 6px 이상이다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  lastTrade(scenario, 70_000, 1, 3);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(1);
  const gap = await page.evaluate(() => {
    const price = document.querySelector("[data-testid=ladder-trade]")!.children[0]!.getBoundingClientRect();
    const cells = [...document.querySelectorAll("[data-order-cell][data-side=sell]")].map((cell) => cell.getBoundingClientRect()).filter((rect) => rect.top < price.bottom && rect.bottom > price.top);
    return price.left - Math.max(...cells.map((rect) => rect.right));
  });
  expect(gap).toBeGreaterThanOrEqual(5.99);
});

test("체결 상자 아래 10행에서도 매도 주문 칸 더블클릭은 주문을 보낸다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await win(page).evaluate((element) => { element.style.width = "421px"; });
  lastTrade(scenario, 70_000, 1, 3);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(1);
  const lowest = ladderRows(page).nth(19).locator('[data-order-cell][data-side="sell"]');
  const lowestPrice = Number(await lowest.getAttribute("data-price"));
  await lowest.dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  expect(writesTo(api, "place")[0]!.body).toMatchObject({ code: CODE, side: "sell", price: lowestPrice });
});

test("호가주문창이 넓으면 가격과 수량이 겹치지 않고 둘 다 쉼표 숫자 전체로 보인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await win(page).evaluate((element) => { element.style.width = "900px"; });
  lastTrade(scenario, 70_000, 1, 999_999);
  lastTrade(scenario, 70_100, 2, 12_345);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(2);
  const parts = await readTradeParts(page);
  expect(parts.map((part) => part.shown)).toEqual(["12,345", "999,999"]);
  for (const part of parts) {
    expect(part.priceRight).toBeLessThan(part.qtyLeft);
    expect(part.topAtOverlap).toBeNull();
  }
});

test("창을 열면 지난 체결을 pages=1로 받아 보이고 종목을 바꾸면 새 종목으로 같은 요청을 한 번 하고 그 체결을 보인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario, true);
  const tradeRequests = (code: string) => scenario.requests.map((r) => new URL(r.url())).filter((url) => url.pathname === `/api/symbols/${code}/trades`);
  expect([...new Set(tradeRequests(CODE).map((url) => url.searchParams.get("pages")))]).toEqual(["1"]);
  scenario.on((url) => url.pathname === "/api/symbols/000660/trades", () => ({ body: { symbol: "000660", venue: "krx", trades: [{ time: "09:31:02", price: 110_000, quantity: 5, exchange: "krx" }, { time: "09:31:01", price: 109_900, quantity: -2, exchange: "krx" }], skippedRows: 0 } }));
  await cell(page, 2).click();
  await expect(win(page)).toHaveAttribute("data-symbol", "000660");
  await expect(page.getByTestId("ladder-trade")).toHaveCount(2);
  await expect(page.getByTestId("ladder-trade").first()).toHaveAttribute("data-price", "110000");
  expect(tradeRequests("000660").map((url) => url.searchParams.get("pages"))).toEqual(["1"]);
});

const SINGLE_PRICE_ASKS = [{ price: 69_600, qty: 50 }, { price: 69_700, qty: 40 }, { price: 69_800, qty: 30 }];
const SINGLE_PRICE_BIDS = [{ price: 69_500, qty: 80 }, { price: 69_400, qty: 60 }, { price: 69_300, qty: 40 }];

async function emitSingleBook(scenario: Scenario, asks: typeof SINGLE_PRICE_ASKS, bids: typeof SINGLE_PRICE_BIDS): Promise<void> {
  let sub = "";
  await pollSaved(() => {
    const message = scenario.live.messages.find((m) => m.type === "subscribe_feed" && m.kind === "book" && m.symbol === CODE);
    sub = message?.type === "subscribe_feed" ? message.sub : "";
    return sub;
  }).not.toBe("");
  scenario.live.emit({ type: "feed_book", sub, book: { t: MORNING + 1, asks, bids, totalAskQty: 0, totalBidQty: 0, expected: null } });
}

test("단일가 호가에서 호가주문창은 6호가만 가운데 선 위·아래에 그리고 가격 있는 행의 주문 칸만 더블클릭 주문이 나간다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await emitSingleBook(scenario, SINGLE_PRICE_ASKS, SINGLE_PRICE_BIDS);
  await expect(ladderRows(page).locator(".mw-px-num")).toHaveCount(6);
  await expect(ladderRows(page).nth(7).locator(".mw-px-num")).toHaveText("69,800");
  await expect(ladderRows(page).nth(9).locator(".mw-px-num")).toHaveText("69,600");
  await expect(ladderRows(page).nth(10).locator(".mw-px-num")).toHaveText("69,500");
  await expect(ladderRows(page).nth(12).locator(".mw-px-num")).toHaveText("69,300");
  await expect(page.getByTestId("ladder-info")).toHaveCount(7);

  await ladderRows(page).nth(0).locator("[data-empty]").first().dblclick();
  await ladderRows(page).nth(19).locator("[data-empty]").first().dblclick();
  await cellAt(page, "buy", 69_500).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  expect(writesTo(api, "place")[0]!.body).toMatchObject({ code: CODE, side: "buy", price: 69_500 });
});

test("단일가 호가에서 칩을 끄는 도중 단 가격이 바뀌어도 놓은 행의 정정 가격은 끌기 시작 때 그 행의 가격이다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 69_500, 5)]);
  await openOrderWindow(page, scenario);
  await emitSingleBook(scenario, SINGLE_PRICE_ASKS, SINGLE_PRICE_BIDS);
  await expect(ladderRows(page).nth(10).locator(".mw-px-num")).toHaveText("69,500");
  await expect(chipAt(page, "buy", 69_500)).toBeVisible();
  await dragChip(page, chipAt(page, "buy", 69_500), await center(cellAt(page, "buy", 69_400)), false);
  await expect(cellAt(page, "buy", 69_400).getByTestId("order-drop")).toHaveText("+5");
  await emitSingleBook(scenario, SINGLE_PRICE_ASKS.map((l) => ({ ...l, price: l.price + 100 })), [{ price: 69_600, qty: 11 }, { price: 69_500, qty: 777 }, { price: 69_400, qty: 22 }]);
  await expect(ladderRows(page).nth(10).locator(".mw-qty[data-side=bid] .mw-qty-value")).toHaveText("777");
  await expect(ladderRows(page).nth(10).locator(".mw-px-num")).toHaveText("69,500");
  await expect(ladderRows(page).nth(11).locator(".mw-px-num")).toHaveText("69,400");
  await page.mouse.up();
  await pollSaved(() => writesTo(api, "modify")).toHaveLength(1);
  expect(writesTo(api, "modify")[0]!.body).toMatchObject({ orderNo: "0000001", price: 69_400 });
});

test("교차 단일가 호가에서 같은 가격이 두 행에 있어도 주문 하나는 칩 하나이고 두 행 모두 그 가격으로 주문 칸이 열린다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "sell", 70_000, 5)]);
  await openOrderWindow(page, scenario);
  await emitSingleBook(scenario, [{ price: 70_000, qty: 5 }, { price: 70_100, qty: 6 }, { price: 70_200, qty: 7 }], [{ price: 70_100, qty: 8 }, { price: 70_000, qty: 9 }, { price: 69_900, qty: 10 }]);
  await expect(ladderRows(page).locator(".mw-px-num")).toHaveCount(6);
  await expect(page.getByTestId("order-chip")).toHaveCount(1);
  await expect(page.getByTestId("order-chip")).toHaveAttribute("data-price", "70000");
  await expect(page.locator(".mw-lr[data-current]")).toHaveCount(1);
  await cellAt(page, "buy", 70_100).last().dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  expect(writesTo(api, "place")[0]!.body).toMatchObject({ side: "buy", price: 70_100 });
});

test("교차 호가에서도 매수 잔량은 아래 열 줄에 놓여 정보란에 가려지지 않고 같은 가격 올림 미리보기는 한 줄에만 뜬다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const beforeHeight = (await infoCard(page).boundingBox())!.height;
  let sub = "";
  await pollSaved(() => {
    const message = scenario.live.messages.find((m) => m.type === "subscribe_feed" && m.kind === "book" && m.symbol === CODE);
    sub = message?.type === "subscribe_feed" ? message.sub : "";
    return sub;
  }).not.toBe("");
  scenario.live.emit({ type: "feed_book", sub, book: { t: MORNING + 1, asks: [{ price: 70_100, qty: 50 }, { price: 70_200, qty: 40 }, { price: 70_300, qty: 30 }, { price: 70_400, qty: 20 }], bids: [{ price: 70_700, qty: 33 }, { price: 70_000, qty: 80 }], totalAskQty: 140, totalBidQty: 113, expected: null } });
  const bestBidRow = ladderRows(page).nth(10);
  await expect(bestBidRow.locator(".mw-px-num")).toHaveText("70,700");
  await expect(bestBidRow.locator(".mw-qty[data-side=bid] .mw-qty-value")).toHaveText("33");
  const rowTop = (await bestBidRow.boundingBox())!.y;
  const card = (await infoCard(page).boundingBox())!;
  expect(card.y + card.height).toBeLessThanOrEqual(rowTop + 0.5);
  expect(card.height).toBe(beforeHeight);
  await bestBidRow.locator('[data-order-cell][data-side="buy"]').hover();
  await expect(page.getByTestId("order-preview")).toHaveCount(1);
});

test.describe("수요일 08:55 동시호가", () => {
  test.use({ clockStart: "20261118085500" });

  test.beforeEach(async ({ page, scenario }) => {
    await page.clock.setFixedTime(new Date(scenario.now));
  });

  test("호가주문창에 예상가와 수량이 한 번만 보이고 70,000원 행이 강조된다", async ({ page, scenario }) => {
    ordersOn(scenario);
    tradingApi(scenario);
    await openOrderWindow(page, scenario);
    let sub = "";
    await pollSaved(() => {
      const message = scenario.live.messages.find((m) => m.type === "subscribe_feed" && m.kind === "book" && m.symbol === CODE);
      sub = message?.type === "subscribe_feed" ? message.sub : "";
      return sub;
    }).not.toBe("");
    scenario.live.emit({ type: "feed_book", sub, book: { t: scenario.now / 1000, asks: [{ price: 70_100, qty: 50 }, { price: 70_200, qty: 40 }, { price: 70_300, qty: 30 }, { price: 70_400, qty: 20 }], bids: [{ price: 70_000, qty: 80 }], totalAskQty: 140, totalBidQty: 80, expected: { price: 70_000, qty: 300 } } });
    await expect(page.getByTestId("order-auction-expected-latest").locator("b")).toHaveText("70,000");
    await expect(page.getByTestId("order-auction-expected-latest").locator("small")).toHaveText("300주");
    await expect(ladderRows(page).locator(".mw-px-num")).toHaveCount(20);
    await expect(page.locator(".mw-lr[data-expected]")).toHaveCount(1);
    await expect(page.locator(".mw-lr[data-expected]")).toContainText("70,000");
  });
});

test.describe("수요일 15:35 NXT 동시호가", () => {
  test.use({ clockStart: "20261118153500" });

  test.beforeEach(async ({ page, scenario }) => {
    await page.clock.setFixedTime(new Date(scenario.now));
  });

  test("NXT 가능 종목의 호가주문창은 통합·NXT에서 6호가와 예상체결을 표시한다", async ({ page, scenario }) => {
    nxtTraded(scenario, true);
    ordersOn(scenario);
    tradingApi(scenario);
    await openOrderWindow(page, scenario, false, "combined");
    let sub = "";
    await pollSaved(() => {
      const message = scenario.live.messages.find((m) => m.type === "subscribe_feed" && m.kind === "book" && m.symbol === CODE && m.venue === "combined");
      sub = message?.type === "subscribe_feed" ? message.sub : "";
      return sub;
    }).not.toBe("");
    const asks = Array.from({ length: 10 }, (_, i) => ({ price: 70_100 + 100 * i, qty: 50 + i }));
    const bids = Array.from({ length: 10 }, (_, i) => ({ price: 70_000 - 100 * i, qty: 80 + i }));
    scenario.live.emit({ type: "feed_book", sub, book: { t: scenario.now / 1000, asks, bids, totalAskQty: 545, totalBidQty: 845, expected: { price: 70_000, qty: 320 } } });
    await expect(ladderRows(page).locator(".mw-px-num")).toHaveText(["70,300", "70,200", "70,100", "70,000", "69,900", "69,800"]);
    await expect(page.getByTestId("order-auction-expected-latest").locator("b")).toHaveText("70,000");
    await expect(page.getByTestId("order-auction-expected-latest").locator("small")).toHaveText("320주");
    await expect(page.locator(".mw-lr[data-expected]")).toHaveCount(1);
    await expect(page.locator(".mw-lr[data-expected]")).toContainText("70,000");
  });
});

test.describe("정규장 마감 뒤", () => {
  test.use({ clockStart: "20261118170000" });

  test("호가주문창은 KRX종가를 받기 전에도 칸을 대시로 두고 받은 뒤에도 아래 줄이 밀리지 않는다", async ({ page, scenario }) => {
    const closeBars = scenario.hold((url) => url.pathname === "/api/bars" && url.searchParams.get("venue") === "krx" && url.searchParams.get("period") === "1m");
    ordersOn(scenario);
    tradingApi(scenario);
    await openOrderWindow(page, scenario);
    await closeBars.received;
    await expect(infoLabels(page)).toHaveText(INFO_PAGE_1);
    const close = page.getByTestId("ladder-info").and(page.locator('[data-label="KRX종가"]')).locator("b");
    await expect(close).toHaveText("—");
    const before = await infoRowTops(page);

    const t = Date.parse("2026-11-18T15:30:00+09:00") / 1000;
    closeBars.reply({ body: { symbol: CODE, venue: "krx", period: "1m", bars: [{ t, o: 70_200, h: 70_200, l: 70_200, c: 70_200, v: 100 }], current: null, nextBefore: null, seq: null } });
    await expect(close).toHaveText("70,200");
    expect(await infoRowTops(page)).toEqual(before);
  });
});

test.describe("수요일 08:35 시간외 종가 잔량", () => {
  test.use({ clockStart: "20261118083500" });

  test.beforeEach(async ({ page, scenario }) => {
    const state = scenario.documents.uiState();
    scenario.documents.saveUiState({ ...state, venue: "krx", revision: state.revision + 1 });
    await page.clock.setFixedTime(new Date(scenario.now));
  });

  test("호가주문창 총잔량 띠는 진행 중인 시간외 잔량을 먼저 보이고 가운데 글자를 누르면 정규 총잔량으로 바뀐다", async ({ page, scenario }) => {
    ordersOn(scenario);
    tradingApi(scenario);
    await openOrderWindow(page, scenario);
    let sub = "";
    await pollSaved(() => {
      const message = scenario.live.messages.find((m) => m.type === "subscribe_feed" && m.kind === "book" && m.symbol === CODE);
      sub = message?.type === "subscribe_feed" ? message.sub : "";
      return sub;
    }).not.toBe("");
    await expect(page.getByTestId("footer-clock")).toHaveText("장전 시간외");
    await expect(page.getByTestId("order-total-ask")).toHaveAttribute("data-source", "after-hours");
    await expect(page.getByTestId("order-total-ask")).toHaveText("-");
    scenario.live.emit({ type: "feed_after_hours", sub, totals: { t: scenario.now / 1000, askQty: 13_770, bidQty: 0 } });
    await expect(page.getByTestId("order-total-ask")).toHaveText("13,770");
    await expect(page.getByTestId("order-total-bid")).toHaveAttribute("data-source", "after-hours");
    await expect(page.getByTestId("order-total-bid")).toHaveText("0");
    await expect(page.getByTestId("order-total-ask")).not.toContainText("매도");
    await expect(page.getByTestId("order-total-sell")).toHaveText("매도");
    await page.getByTestId("footer-clock").click();
    await expect(page.getByTestId("order-total-ask")).toHaveAttribute("data-source", "regular");
    await expect(page.getByTestId("footer-clock")).toHaveText("장전 동시호가", { useInnerText: true });
  });
});

const OTHER = "000660";
const OTHER_HOLDING: TradingHolding = { ...HOLDING, code: OTHER, name: "SK하이닉스" };
const OTHER_FILL: TradingExecution = { ...FILL, orderNo: "0000011", code: OTHER, name: "SK하이닉스", time: "101500" };

const chartWindow = (id: string, link: LinkColor | null, symbol: string): LayoutWindow => ({ id, link, kind: "chart", symbol, venue: "combined", period: "D", chartSettings: SETTINGS });
const draftSymbols = (page: Page) => page.evaluate((id) => {
  const key = Object.keys(localStorage).find((stored) => stored.endsWith(`vv.layout.draft.${id}`));
  const raw = key === undefined ? null : localStorage.getItem(key);
  if (!raw) return [];
  const body = JSON.parse((JSON.parse(raw) as { body: string }).body) as { windows: LayoutWindow[] };
  return body.windows.flatMap((w) => (w.kind === "chart" ? [[w.id, w.symbol]] : []));
}, DEFAULT_LAYOUT_ID);

function linkedArrangement(orderLink: LinkColor | null, orderSymbol?: string): (windows: LayoutWindow[]) => LayoutWindow[] {
  return (windows) => [
    chartWindow("cell-0", "a", CODE),
    chartWindow("cell-1", "a", CODE),
    chartWindow("cell-2", "b", "035420"),
    ...windows.filter((w) => w.kind !== "chart" && w.kind !== "order"),
    { id: "book", link: orderLink, kind: "book" },
    { id: "order", link: orderLink, kind: "order", venue: "krx", ...(orderSymbol ? { symbol: orderSymbol } : {}) },
  ];
}

test("보유종목 이름을 누르면 같은 연동 그룹의 차트와 따르는 창이 모두 그 종목으로 바뀐다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.holdings = [HOLDING, OTHER_HOLDING];
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, linkedArrangement("a"));
  await page.getByTestId("account-tab-holdings").click();
  await page.getByRole("button", { name: "SK하이닉스로 이동" }).click();
  await expect(page.getByTestId("account-panel")).toHaveCount(0);
  await expect(win(page)).toHaveAttribute("data-symbol", OTHER);
  await expect.poll(() => draftSymbols(page)).toEqual([["cell-0", OTHER], ["cell-1", OTHER], ["cell-2", "035420"]]);
  await activateWindow(page, "10호가");
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-symbol", OTHER);
  await expect(page.getByRole("status").filter({ hasText: "SK하이닉스" })).toHaveCount(0);
});

test("보유종목을 우클릭하면 종목 이름이 있는 메뉴가 열리고, Esc는 메뉴만 닫는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario).holdings = [HOLDING, OTHER_HOLDING];
  await openOrderWindow(page, scenario);
  await page.getByTestId("account-tab-holdings").click();
  await page.getByTestId("account-holding").filter({ hasText: "SK하이닉스" }).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "SK하이닉스 행 동작" });
  await expect(menu.locator(".pop-frame-title")).toContainText("SK하이닉스");
  await expect(menu.getByRole("menuitem")).toHaveText([/^관심종목에 넣기/, /^코드 복사/]);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId("account-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("account-panel")).toHaveCount(0);
});

test("내 체결과 미체결의 종목명도 같은 방식으로 이동한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [{ ...openOrder("0000002", "sell", 71_000, 7), code: OTHER, name: "SK하이닉스" }]);
  api.executions = [OTHER_FILL];
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, linkedArrangement("a"));
  await page.getByTestId("account-tab-fills").click();
  await page.getByRole("button", { name: "SK하이닉스로 이동" }).click();
  await expect(win(page)).toHaveAttribute("data-symbol", OTHER);
  await expect.poll(() => draftSymbols(page)).toEqual([["cell-0", OTHER], ["cell-1", OTHER], ["cell-2", "035420"]]);

  await page.getByTestId("account-tab-open").click();
  await page.getByRole("button", { name: "취소" }).waitFor();
  await page.getByRole("button", { name: "SK하이닉스로 이동" }).click();
  await expect(page.getByTestId("account-panel")).toHaveCount(0);
  await expect(win(page)).toHaveAttribute("data-symbol", OTHER);
  await expect(page.getByTestId("account-tab-open")).toBeVisible();
  expect(writesTo(api, "cancel")).toHaveLength(0);
});

test("연동 끔인 호가주문창에서 누르면 활성 칸 차트와 이 창이 그 종목으로 바뀐다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.holdings = [HOLDING, OTHER_HOLDING];
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, (windows) => [
    chartWindow("cell-0", null, CODE),
    chartWindow("cell-1", null, "035420"),
    ...windows.filter((w) => w.kind !== "chart"),
  ]);
  await page.getByTestId("account-tab-holdings").click();
  await page.getByRole("button", { name: "SK하이닉스로 이동" }).click();
  await expect(win(page)).toHaveAttribute("data-symbol", OTHER);
  await expect.poll(() => draftSymbols(page)).toEqual([["cell-0", OTHER], ["cell-1", "035420"]]);
});

test("고정 종목이 있는 호가주문창에서 누르면 고정이 풀리고 그 종목으로 바뀐다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.holdings = [HOLDING, OTHER_HOLDING];
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, linkedArrangement(null, CODE));
  await expect(win(page)).toHaveAttribute("data-symbol", CODE);
  await page.getByTestId("account-tab-holdings").click();
  await page.getByRole("button", { name: "SK하이닉스로 이동" }).click();
  await expect(win(page)).toHaveAttribute("data-symbol", OTHER);
  await page.keyboard.press("Control+s");
  await pollSaved(() => publicLayout(scenario).windows.find((w) => w.id === "order")).not.toHaveProperty("symbol");
});

test("종목명은 키보드로 누를 수 있고 이름이 \"…로 이동\"이다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.holdings = [HOLDING, OTHER_HOLDING];
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, linkedArrangement("a"));
  await page.getByTestId("account-tab-holdings").click();
  const name = page.getByRole("button", { name: "SK하이닉스로 이동" });
  await expect(page.getByRole("button", { name: "삼성전자로 이동" })).toBeVisible();
  await name.focus();
  await expect(name).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(win(page)).toHaveAttribute("data-symbol", OTHER);
  await page.getByTestId("account-tab-holdings").click();
  await page.getByRole("button", { name: "삼성전자로 이동" }).focus();
  await page.keyboard.press("Space");
  await expect(win(page)).toHaveAttribute("data-symbol", CODE);
});

const keptEntries = (scenario: Scenario) => publicSettings(scenario)?.orderEntries;
const entryKeyOf = (windowId: string, code = CODE) => `${DEFAULT_LAYOUT_ID}|${windowId}|${code}`;

async function expectStart(page: Page, quantity: string) {
  await expect(quantityField(page)).toHaveValue(quantity);
}

async function placeKept(page: Page, api: ReturnType<typeof tradingApi>, quantity: string, count: number) {
  await quantityField(page).fill(quantity);
  await cellAt(page, "buy", BASE).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(count);
}

test("수량 줄에 수량·유지 라벨과 수량 방식 선택이 없고 마지막 수량 유지 설정은 그대로 켜고 끈다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const row = page.getByTestId("order-quantity-row");
  await expect(row.getByRole("textbox", { name: "수량", exact: true })).toBeVisible();
  await expect(row.locator("label")).toHaveCount(0);
  await expect(row.getByRole("group", { name: "수량 방식" })).toHaveCount(0);
  await expect(row).not.toContainText("유지");
  await openSettings(page);
  const keep = page.getByRole("switch", { name: /마지막 수량 유지/ });
  await expect(keep).toBeChecked();
  await expect(page.getByTestId("order-settings")).not.toContainText("창·종목마다 따로 기억합니다");
  await expect(page.getByTestId("order-settings")).not.toContainText("매수·매도 접수, 체결 시 소리");
  const order = await page.getByTestId("order-settings").locator("input, [role=switch]").evaluateAll((controls) => controls.map((control) => (control as HTMLButtonElement).labels?.[0]?.textContent ?? control.getAttribute("aria-label") ?? control.textContent ?? ""));
  const keepAt = order.findIndex((name) => name.includes("마지막 수량 유지"));
  const presetsAt = order.indexOf("금액 프리셋 1");
  expect(presetsAt).toBeGreaterThanOrEqual(0);
  expect(presetsAt).toBeLessThan(keepAt);
  expect(order.slice(presetsAt, presetsAt + 4)).toEqual(["금액 프리셋 1", "금액 프리셋 2", "금액 프리셋 3", "금액 프리셋 4"]);
  await keep.uncheck();
  await pollSaved(() => publicSettings(scenario)?.orderSettings).toMatchObject({ keepLastEntry: false });
});

test("유지가 켜져 있으면 A 종목에서 수량 37로 주문하고 B 종목으로 바꾸면 B는 10으로 시작하고, A로 돌아오거나 새로 고치면 37이다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario, true);
  await expectStart(page, "10");
  await placeKept(page, api, "37", 1);
  expect(writesTo(api, "place")[0]!.body).toMatchObject({ quantity: 37 });
  await pollSaved(() => keptEntries(scenario)).toMatchObject({ [entryKeyOf("order")]: { quantity: 37 } });
  await cell(page, 2).click();
  await expect(win(page)).toHaveAttribute("data-symbol", OTHER);
  await expectStart(page, "10");
  await cell(page, 1).click();
  await expect(win(page)).toHaveAttribute("data-symbol", CODE);
  await expectStart(page, "37");
  await page.reload();
  await orderConnected(page);
  await expect(win(page)).toHaveAttribute("data-symbol", CODE);
  await expectStart(page, "37");
});

test("호가주문창 둘에서 같은 종목: 1번 창에서 37로 주문해도 2번 창은 10으로 시작한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await addWindow(page, /^호가주문/);
  await expect(page.locator('[data-canvas-window="order-2"]')).toBeVisible();
  await page.keyboard.press("Control+s");
  await pollSaved(() => publicLayout(scenario).windows.some((w) => w.id === "order-2")).toBe(true);
  await activateWindow(page, "호가주문 1");
  const first = page.locator('[data-canvas-window="order"]');
  await first.getByLabel("수량", { exact: true }).fill("37");
  await first.locator(`[data-order-cell][data-side="buy"][data-price="${BASE}"]`).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  await pollSaved(() => keptEntries(scenario)).toMatchObject({ [entryKeyOf("order")]: { quantity: 37 } });
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, "호가주문 2");
  await expect(page.locator('[data-canvas-window="order-2"]').getByLabel("수량", { exact: true })).toHaveValue("10");
  await activateWindow(page, "호가주문 1");
  await expect(page.locator('[data-canvas-window="order"]').getByLabel("수량", { exact: true })).toHaveValue("37");
});

test("새로 연 둘째 호가주문창은 원본의 기억 없이 10으로 시작한다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await placeKept(page, api, "37", 1);
  await pollSaved(() => keptEntries(scenario)).toMatchObject({ [entryKeyOf("order")]: { quantity: 37 } });
  await addWindow(page, /^호가주문/);
  await expect(page.locator('[data-canvas-window="order-2"]')).toBeVisible();
  await expect(page.locator('[data-canvas-window="order-2"]').getByLabel("수량", { exact: true })).toHaveValue("10");
});

test("유지가 켜져 있으면 주문 없이 금액 프리셋을 누르기만 해도 창·종목별로 유지된다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario, true);
  lastTrade(scenario, BASE);
  await expectStart(page, "10");
  await amountPresetButtons(page).first().click();
  await expectStart(page, "14");
  expect(writesTo(api, "place")).toHaveLength(0);
  await pollSaved(() => keptEntries(scenario)).toMatchObject({ [entryKeyOf("order")]: { quantity: 14 } });

  await cell(page, 2).click();
  await expect(win(page)).toHaveAttribute("data-symbol", OTHER);
  await expectStart(page, "10");
  await quantityField(page).fill("50");
  await expectStart(page, "50");
  await pollSaved(() => keptEntries(scenario)).toMatchObject({ [entryKeyOf("order", OTHER)]: { quantity: 50 } });

  await cell(page, 1).click();
  await expect(win(page)).toHaveAttribute("data-symbol", CODE);
  await expectStart(page, "14");

  await page.reload();
  await orderConnected(page);
  await expect(win(page)).toHaveAttribute("data-symbol", CODE);
  await expectStart(page, "14");
  await cell(page, 2).click();
  await expect(win(page)).toHaveAttribute("data-symbol", OTHER);
  await expectStart(page, "50");
});

test("정정·취소는 유지 값을 바꾸지 않고 막힌 주문 뒤 줄여 보내기는 줄인 수량을 남긴다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 69_800, 5)]);
  api.orderable = { cashAmount: 700_000, cashQuantity: 10 };
  await openOrderWindow(page, scenario);
  await placeKept(page, api, "7", 1);
  await pollSaved(() => keptEntries(scenario)).toMatchObject({ [entryKeyOf("order")]: { quantity: 7 } });

  await dragChip(page, chipAt(page, "buy", 69_800), await center(cellAt(page, "buy", 69_900)));
  await pollSaved(() => writesTo(api, "modify")).toHaveLength(1);
  await page.getByTestId("account-tab-open").click();
  await page.getByTestId("account-open-order").first().getByRole("button", { name: "취소" }).click();
  await pollSaved(() => writesTo(api, "cancel")).toHaveLength(1);
  expect(keptEntries(scenario)).toEqual({ [entryKeyOf("order")]: expect.objectContaining({ quantity: 7 }) });

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("account-panel")).toHaveCount(0);
  await quantityField(page).fill("11");
  await pollSaved(() => keptEntries(scenario)).toMatchObject({ [entryKeyOf("order")]: { quantity: 11 } });
  await cellAt(page, "buy", BASE).dblclick();
  await expect(status(page)).toContainText("최대 10");
  expect(writesTo(api, "place")).toHaveLength(1);

  await page.getByTestId("order-status-action").click();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(2);
  expect(writesTo(api, "place")[1]!.body).toMatchObject({ quantity: 10 });
  await pollSaved(() => keptEntries(scenario)).toMatchObject({ [entryKeyOf("order")]: { quantity: 10 } });
});

const SELL_HOLDING: TradingHolding = { ...HOLDING, quantity: 120, sellableQuantity: 120 };

async function expectHeldFill(page: Page, quantity: string): Promise<void> {
  await expect(async () => {
    await quantityField(page).fill("1");
    await page.getByTestId("summary-quantity").click({ timeout: 1_000 });
    await expect(quantityField(page)).toHaveValue(quantity, { timeout: 500 });
  }).toPass();
}

test("보내는 중 매도도 뺀다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "sell", 70_800, 50)]);
  api.holdings = [SELL_HOLDING];
  await openOrderWindow(page, scenario);
  const held = holdOrderWrite(scenario, "place");
  await quantityField(page).fill("10");
  await cellAt(page, "sell", 70_900).dblclick();
  await held.received;
  await expectHeldFill(page, "60");
  await expect(page.getByTestId("summary-quantity")).toHaveText("수량120주");
  held.reply({ body: commandOf("sell", { price: 70_900, quantity: 10 }) });
});

test("모두 매도 주문 중이면 보유 칸과 매도 비율 단추가 꺼지고 비활성 보유 칸 호버 시 매입금액 풍선 도움말이 뜬다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "sell", 70_800, 120)]);
  api.holdings = [SELL_HOLDING];
  await openOrderWindow(page, scenario);
  const qty = page.getByTestId("summary-quantity");
  const tooltip = page.getByRole("tooltip");
  await expect(qty).toBeDisabled();
  await expect(qty).toHaveAttribute("title", "8,404,800원");

  await qty.hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText("8,404,800원");

  await page.mouse.move(4, 4);
  await expect(tooltip).toHaveCount(0);

  await qty.hover();
  await expect(tooltip).toBeVisible();
  const qtyBox = (await qty.boundingBox())!;
  await page.mouse.click(qtyBox.x + qtyBox.width / 2, qtyBox.y + qtyBox.height / 2);
  await expect(tooltip).toHaveCount(0);

  const row = page.getByTestId("order-quantity-row");
  await row.getByRole("group", { name: "프리셋 기준" }).getByRole("button", { name: "매도", exact: true }).click();
  const sellAll = row.getByRole("group", { name: "매도 비율 프리셋" }).getByRole("button", { name: "전량", exact: true });
  await expect(sellAll).toBeDisabled();
  await expect(sellAll).not.toHaveAttribute("title", /.+/);
});

test("설정 단추는 제목줄 tools 슬롯에 톱니바퀴 아이콘만 두고 단추 이름과 툴팁에 주문 경로를 담는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario, false, "combined");
  const button = page.locator('[data-head-slot="tools"]').getByTestId("order-settings-button");
  await expect(button).toBeVisible();
  await expect(page.getByTestId("order-account").getByTestId("order-settings-button")).toHaveCount(0);
  await expect(button).toHaveText("");
  await expect(button.locator(".od-gear-route")).toHaveCount(0);
  await expect(button).toHaveAccessibleName("호가주문 설정 · 주문 경로 SOR");
  await expect(button).toHaveAttribute("title", "호가주문 설정 · 주문 경로 SOR");
  const teeth = await button.locator("svg path").evaluate((path) => (path.getAttribute("d")?.match(/L/g)?.length ?? 0) + 1);
  expect(teeth).toBe(24);
  await expect(button.locator("svg circle")).toHaveCount(1);
  await expect(button.locator("svg")).toHaveAttribute("width", "14");
});

test("접수된 매도와 같은 가격에 보내는 중인 매도도 보유를 눌러 채우는 수량에서 뺀다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "sell", 70_800, 50)]);
  api.holdings = [SELL_HOLDING];
  await openOrderWindow(page, scenario);
  await expectHeldFill(page, "70");
  const held = holdOrderWrite(scenario, "place");
  await quantityField(page).fill("30");
  await cellAt(page, "sell", 70_800).dblclick();
  await held.received;
  await expectHeldFill(page, "40");
  held.reply({ body: commandOf("sell", { price: 70_800, quantity: 30 }) });
});

test("응답 전에 미체결 목록에 오른 보내는 중 매도는 보유를 눌러 채우는 수량에서 두 번 빼지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "sell", 70_800, 50)]);
  api.holdings = [SELL_HOLDING];
  await openOrderWindow(page, scenario);
  const held = holdOrderWrite(scenario, "place");
  await quantityField(page).fill("30");
  await cellAt(page, "sell", 70_800).dblclick();
  await held.received;
  await expectHeldFill(page, "40");
  api.open = [openOrder("0000001", "sell", 70_800, 50), openOrder("0000002", "sell", 70_800, 30)];
  emitAccountUpdate(scenario);
  await expect(chipAt(page, "sell", 70_800)).toHaveText("80");
  await expectHeldFill(page, "40");
  held.reply({ body: commandOf("sell", { price: 70_800, quantity: 30 }) });
});

const accountButton = (page: Page) => page.locator('button[data-testid="account-label"]');
const accountOptions = (page: Page) => page.getByTestId("account-option");
const accountMenu = (page: Page) => page.getByTestId("account-menu");
const bAccount = () => accountData({ open: [openOrder("0000011", "sell", 71_000, 3)], holdings: [{ ...HOLDING, quantity: 777 }], executions: [{ ...FILL, orderNo: "0000020", quantity: 9 }], orderable: { cashAmount: 12_000_000 } });
const savedAccount = (scenario: Scenario) => ((scenario.publicMode.documents.body("settings", "main") as Record<string, unknown> | undefined)?.orderSettings as { account?: string | null } | undefined)?.account ?? null;

async function pickAccount(page: Page, text: RegExp | string): Promise<void> {
  await accountButton(page).click();
  await accountOptions(page).filter({ hasText: text }).click();
}

test("계좌가 하나면 계좌 글자는 단추가 아니고 지금과 같다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  const label = page.getByTestId("account-label");
  await expect(label).toHaveText("****-**01");
  await expect(accountButton(page)).toHaveCount(0);
  await label.click();
  await expect(accountMenu(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /\*\*\*\*-\*\*01/ })).toHaveCount(0);
});

test("계좌 둘이면 계좌 단추로 목록을 열어 B를 고르면 미체결·보유·주문가능 조회와 주문이 B 참조로 나가고 다른 호가주문창도 B를 보인다; 새로 고쳐도 B다", async ({ page, scenario }) => {
  ordersOn(scenario, [otherAccount()], "01", "키 1");
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 70_000, 5)]);
  api.accounts[SECOND_ACCOUNT] = bAccount();
  await openOrderWindow(page, scenario);
  await expect(accountButton(page)).toHaveText("키 1");
  await expect(page.getByTestId("account-tab-open")).toContainText("1");

  await accountButton(page).click();
  await expect(accountOptions(page)).toHaveText(["키 1****-**01", "위탁 2****-**05"]);
  await expect(accountOptions(page).first()).toHaveAttribute("aria-checked", "true");
  await accountOptions(page).nth(1).click();
  await expect(accountMenu(page)).toHaveCount(0);
  await expect(accountButton(page)).toHaveText("위탁 2");
  await expect(page.getByTestId("summary-quantity")).toContainText("777");
  await expect(page.getByTestId("account-tab-open")).toContainText("1");
  await expect(page.getByTestId("account-tab-fills")).toContainText("1");
  await expect(cellAt(page, "sell", 71_000)).toBeVisible();
  const forB = (path: string) => api.seen.filter((request) => request.path === path && request.account === DIRECT_SECOND_ACCOUNT_REF);
  await pollSaved(() => ["/api/trading/open-orders", "/api/trading/balance", "/api/trading/executions", "/api/trading/orderable"].map((path) => forB(path).length > 0)).toEqual([true, true, true, true]);
  await pollSaved(() => savedAccount(scenario)).toBe(DIRECT_SECOND_ACCOUNT_REF);

  await cellAt(page, "buy", 70_000).dblclick();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  expect(writesTo(api, "place")[0]!.body.account).toBe(DIRECT_SECOND_ACCOUNT_REF);

  await addWindow(page, /^호가주문/);
  await expect(page.locator('[data-canvas-window="order-2"]')).toBeVisible();
  await page.keyboard.press("Control+s");
  await pollSaved(() => publicLayout(scenario).windows.some((w) => w.id === "order-2")).toBe(true);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  for (const name of ["호가주문 2", "호가주문 1"]) {
    await activateWindow(page, name);
    const frame = page.locator(`[data-canvas-window="${name === "호가주문 2" ? "order-2" : "order"}"]`);
    await expect(frame.locator('button[data-testid="account-label"]')).toHaveText("위탁 2");
    await expect(frame.getByTestId("summary-quantity")).toHaveText(/777/);
  }
});

test("계좌 목록의 계좌 관리 이어가기가 시스템 설정 창을 연다", async ({ page, scenario }) => {
  ordersOn(scenario, [otherAccount()]);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await accountButton(page).click();
  await expect(accountMenu(page)).toBeVisible();
  await page.getByTestId("account-manage").click();
  await expect(accountMenu(page)).toHaveCount(0);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(dialog).toBeVisible();
});

test("고른 계좌가 없어지면 시세 키 계좌로 돌아가고 상태줄이 한 번 알린다", async ({ page, scenario }) => {
  ordersOn(scenario, [otherAccount()]);
  const api = tradingApi(scenario);
  api.accounts[SECOND_ACCOUNT] = bAccount();
  await openOrderWindow(page, scenario);
  await pickAccount(page, "위탁 2");
  await expect(accountButton(page)).toHaveText("위탁 2");
  await pollSaved(() => savedAccount(scenario)).toBe(DIRECT_SECOND_ACCOUNT_REF);

  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await dialog.getByRole("switch", { name: "위탁 2 이 기기에서 쓰기" }).click();

  await expect(page.getByTestId("account-label")).toHaveText("****-**01");
  await expect(accountButton(page)).toHaveCount(0);
  await expect(status(page)).toHaveText("고른 계좌가 꺼져 시세 키 계좌로 돌아갑니다");
  await expect(page.getByTestId("summary-quantity")).not.toContainText("777");
  await pollSaved(() => savedAccount(scenario)).toBeNull();
  await expect(status(page)).toHaveCount(0);
});

test("계좌를 바꾸면 보내는 중 칩이 사라진다", async ({ page, scenario }) => {
  ordersOn(scenario, [otherAccount()]);
  const api = tradingApi(scenario);
  api.accounts[SECOND_ACCOUNT] = bAccount();
  await openOrderWindow(page, scenario);
  const place = holdOrderWrite(scenario, "place");
  await cellAt(page, "buy", BASE).dblclick();
  await place.received;
  await expect(chipAt(page, "buy", BASE)).toHaveAttribute("data-pending", "sending");
  await pickAccount(page, "위탁 2");
  await expect(accountButton(page)).toHaveText("위탁 2");
  await expect(chipAt(page, "buy", BASE)).toHaveCount(0);
  place.reply({ body: commandOf("buy") });
});

test("보내는 중에 미체결을 다시 읽어도 같은 가격 보내는 중 매도가 보유를 눌러 채우는 수량에서 빠진다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "sell", 70_800, 50)]);
  api.holdings = [SELL_HOLDING];
  await openOrderWindow(page, scenario);
  const held = holdOrderWrite(scenario, "place");
  await quantityField(page).fill("30");
  await cellAt(page, "sell", 70_800).dblclick();
  await held.received;
  await expectHeldFill(page, "40");
  api.open = [openOrder("0000001", "sell", 70_800, 50), openOrder("0000003", "buy", 69_800, 7)];
  emitAccountUpdate(scenario);
  await expect(chipAt(page, "buy", 69_800)).toHaveText("7");
  await expectHeldFill(page, "40");
  held.reply({ body: commandOf("sell", { price: 70_800, quantity: 30 }) });
});

test("280px 호가주문 창 보유종목 팝오버는 56px 세 줄 행으로 매입·평가금액과 신용 수량을 잘림과 가로 스크롤 없이 보이고 현재 종목을 면과 굵기로 구분한다", async ({ page, scenario, kiwoom }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.holdings = [
    HOLDING,
    { code: "000660", name: "SK하이닉스", quantity: 10, sellableQuantity: 10, averagePrice: 180_000, currentPrice: 185_000, evaluationProfit: 50_000, profitRateCenti: 278 },
    { code: "034020", name: "두산에너빌리티", quantity: 1_500, sellableQuantity: 1_500, averagePrice: 84_200, currentPrice: 83_377, evaluationProfit: -1_234_567, profitRateCenti: -98 },
  ];
  api.creditHoldings = [
    { code: CODE, name: "삼성전자", quantity: 30, sellableQuantity: 30, averagePrice: 71_700, currentPrice: BASE, evaluationProfit: -51_000, profitRateCenti: -237 },
  ];
  nxtTraded(scenario, true);
  pinQuote(scenario, CODE, BASE);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: askAtLastSnapshot() });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "order", link: null, kind: "order", venue: "krx" },
  ];
  const canvas = { rects: { "cell-0": { x: 0.7, y: 0, w: 0.3, h: 0.3 }, order: { x: 0.01, y: 0.01, w: 0.05, h: 0.9 } }, order: ["cell-0", "order"] };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), density: "compact", placementMode: "canvas" });

  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("summary-quantity")).toContainText("120");
  expect(Math.round((await page.locator('[data-canvas-window="order"]').boundingBox())!.width)).toBe(280);

  await page.getByTestId("account-tab-holdings").click();
  const panel = page.getByTestId("account-panel");
  await expect(panel).toBeVisible();
  await expectMenuOpened(panel);
  await pollSaved(() => kiwoom.liveSockets().some((socket) => {
    const registered = kiwoom.registered(socket);
    return registered.includes("0B:000660_AL") && registered.includes("0B:034020_AL");
  })).toBe(true);
  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame("000660", 185_000, { "20": "100020", "11": "+5000", "12": "+2.78" }));
  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame("034020", 83_377, { "20": "100020", "11": "-823", "12": "-0.98" }));
  const list = page.getByTestId("account-holdings");
  const rows = page.getByTestId("account-holding");
  await expect(rows).toHaveCount(3);

  const panelBox = await openedBox(panel);
  const windowBox = (await win(page).boundingBox())!;
  expect(panelBox.width).toBeLessThan(340);
  expect(panelBox.x).toBeGreaterThanOrEqual(windowBox.x);
  expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(windowBox.x + windowBox.width);

  await expect(panel.locator(".od-h-head-cost")).toBeHidden();
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  const samsungRow = rows.filter({ hasText: "삼성전자" });
  const hynixRow = rows.filter({ hasText: "SK하이닉스" });
  const doosanRow = rows.filter({ hasText: "두산에너빌리티" });
  await expect(samsungRow).toHaveAttribute("data-current", "");
  await expect(hynixRow).not.toHaveAttribute("data-current", /.*/);
  await expect(samsungRow).toHaveAttribute("title", /삼성전자.*120주.*70,040원.*신용 30주/);

  expect(Math.round((await samsungRow.boundingBox())!.height)).toBe(56);
  expect(Math.round((await hynixRow.boundingBox())!.height)).toBe(56);
  expect(Math.round((await doosanRow.boundingBox())!.height)).toBe(56);

  await expect(samsungRow.locator(".od-h-buy")).toHaveText("매입 8,404,800");
  await expect(samsungRow.locator(".od-h-eval")).toHaveText("평가 8,400,000");
  await expect(doosanRow.getByTestId("holding-purchase")).toHaveText("126,300,000");
  await expect(doosanRow.locator(".od-h-profit")).toHaveText("−1,234,567원");
  const colorOf = (locator: Locator) => locator.evaluate((el) => getComputedStyle(el).color);
  expect(await colorOf(doosanRow.locator(".od-h-profit"))).toBe(await colorOf(doosanRow.locator(".od-h-pnl .od-h-rate")));

  const thirdLineOrder = await samsungRow.evaluate((row) => {
    const main = row.querySelector<HTMLElement>(".od-h-main")!.getBoundingClientRect();
    const cost = row.querySelector<HTMLElement>(".od-h-cost")!.getBoundingClientRect();
    return cost.top >= main.bottom - 1;
  });
  expect(thirdLineOrder).toBe(true);

  for (const name of ["삼성전자로 이동", "SK하이닉스로 이동"]) {
    const button = panel.getByRole("button", { name });
    expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth), name).toBe(true);
  }

  for (const row of [samsungRow, hynixRow, doosanRow]) {
    const cutTexts = await row.evaluate((el) =>
      [".od-h-buy", ".od-h-eval", ".od-h-profit"].filter((selector) => {
        const node = el.querySelector<HTMLElement>(selector)!;
        return node.scrollWidth > node.clientWidth;
      }),
    );
    expect(cutTexts).toEqual([]);
  }

  const counterpart = samsungRow.locator(".od-h-other");
  await expect(counterpart).toHaveText(/신용 30/);
  const counterpartFit = await samsungRow.evaluate((row) => {
    const meta = row.querySelector<HTMLElement>(".od-h-meta")!;
    const other = row.querySelector<HTMLElement>(".od-h-other")!;
    const metaBox = meta.getBoundingClientRect();
    const otherBox = other.getBoundingClientRect();
    return { whole: other.scrollWidth <= other.clientWidth, inside: otherBox.right <= metaBox.right + 1 };
  });
  expect(counterpartFit).toEqual({ whole: true, inside: true });

  const rowStyles = await rows.evaluateAll((items) => items.map((item) => ({
    code: item.getAttribute("data-code"),
    background: getComputedStyle(item).backgroundColor,
    symbolWeight: getComputedStyle(item.querySelector(".od-symbol")!).fontWeight,
  })));
  const currentStyle = rowStyles.find((s) => s.code === CODE)!;
  const otherStyle = rowStyles.find((s) => s.code === "000660")!;
  expect(currentStyle.background).not.toBe(otherStyle.background);
  expect(currentStyle.symbolWeight).toBe("600");
  expect(otherStyle.symbolWeight).toBe("400");
});

test("440px 호가주문 창 보유종목 팝오버는 44px 4열로 매입·평가금액을 보이고 9자리 매입·7자리 손익이 잘리지 않으며 실시간 시세에 평가금액만 바뀐다", async ({ page, scenario, kiwoom }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  api.holdings = [
    HOLDING,
    { code: "000660", name: "SK하이닉스", quantity: 10, sellableQuantity: 10, averagePrice: 180_000, currentPrice: 180_000, evaluationProfit: 0, profitRateCenti: 0 },
    { code: "034020", name: "두산에너빌리티", quantity: 1_500, sellableQuantity: 1_500, averagePrice: 84_200, currentPrice: 83_377, evaluationProfit: -1_234_567, profitRateCenti: -98 },
  ];
  await openOrderWindow(page, scenario, false, "krx", { upper: 91_000, lower: 49_000 }, false, askAtLastSnapshot(), (windows) => windows, true, 440);
  await page.getByTestId("account-tab-holdings").click();

  const panel = page.getByTestId("account-panel");
  await expect(panel).toBeVisible();
  await expectMenuOpened(panel);
  await pollSaved(() => kiwoom.liveSockets().some((socket) => {
    const registered = kiwoom.registered(socket);
    return registered.includes("0B:000660_AL") && registered.includes("0B:034020_AL");
  })).toBe(true);
  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame("000660", 180_000, { "20": "100020", "11": "0", "12": "0.00" }));
  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame("034020", 83_377, { "20": "100020", "11": "-823", "12": "-0.98" }));
  const panelBox = await openedBox(panel);
  expect(panelBox.width).toBeGreaterThanOrEqual(340);

  const head = panel.locator(".od-rows-head");
  const headCells = head.locator(":scope > span");
  await expect(headCells).toHaveCount(4);
  await expect(headCells.nth(1)).toHaveText("현재가");
  await expect(headCells.nth(2)).toHaveText("매입 · 평가");
  await expect(headCells.nth(3)).toHaveText("평가손익");
  await expect(headCells.nth(2).locator("button")).toHaveCount(0);

  const list = page.getByTestId("account-holdings");
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  const rows = page.getByTestId("account-holding");
  await expect(rows).toHaveCount(3);
  const samsungRow = rows.filter({ hasText: "삼성전자" });
  const hynixRow = rows.filter({ hasText: "SK하이닉스" });
  const doosanRow = rows.filter({ hasText: "두산에너빌리티" });

  expect(Math.round((await samsungRow.boundingBox())!.height)).toBe(44);
  expect(Math.round((await doosanRow.boundingBox())!.height)).toBe(44);

  const samsungPurchase = samsungRow.getByTestId("holding-purchase");
  const samsungEvaluation = samsungRow.getByTestId("holding-evaluation");
  await expect(samsungPurchase).toHaveText("8,404,800");
  await expect(samsungEvaluation).toHaveText("8,400,000");
  expect((await samsungPurchase.boundingBox())!.y).toBeLessThan((await samsungEvaluation.boundingBox())!.y);
  await expect(samsungRow.locator(".od-h-cost-label").first()).toBeHidden();

  await expect(doosanRow.getByTestId("holding-purchase")).toHaveText("126,300,000");
  await expect(doosanRow.locator(".od-h-profit")).toHaveText("−1,234,567원");

  for (const row of [samsungRow, hynixRow, doosanRow]) {
    const cutTexts = await row.evaluate((el) =>
      [".od-h-buy", ".od-h-eval", ".od-h-profit"].filter((selector) => {
        const node = el.querySelector<HTMLElement>(selector)!;
        return node.scrollWidth > node.clientWidth;
      }),
    );
    expect(cutTexts).toEqual([]);
  }

  await expect(hynixRow.getByTestId("holding-purchase")).toHaveText("1,800,000");
  await expect(hynixRow.getByTestId("holding-evaluation")).toHaveText("1,800,000");
  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame("000660", 185_000, { "20": "100021", "11": "+5000", "12": "+2.78" }));
  await expect(hynixRow.getByTestId("holding-evaluation")).toHaveText("1,850,000");
  await expect(hynixRow.getByTestId("holding-purchase")).toHaveText("1,800,000");
});

test("보유 요약 수량 칸 호버 시 매입금액만 풍선 도움말로 뜨고 벗어나거나 누르면 사라지며 창 머리 단추는 이름을 띄운다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario).holdings = [HOLDING];
  await openOrderWindow(page, scenario);

  const qty = page.getByTestId("summary-quantity");
  const tooltip = page.getByRole("tooltip");

  await qty.hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText("8,404,800원");

  await page.mouse.move(4, 4);
  await expect(tooltip).toHaveCount(0);

  await qty.hover();
  await expect(tooltip).toBeVisible();
  await qty.click();
  await expect(tooltip).toHaveCount(0);
  await expect(quantityField(page)).toHaveValue("100");

  const settingsBtn = page.locator('[data-head-slot="tools"]').getByTestId("order-settings-button");
  await settingsBtn.hover();
  await expect(tooltip).toHaveText((await settingsBtn.getAttribute("aria-label"))!);
});

test("줄이 많을 때 보유종목·미체결·내 체결 팝오버는 폭과 높이가 400px로 제한된다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const manyOpen = Array.from({ length: 12 }, (_, index) => openOrder(`00001${String(index).padStart(2, "0")}`, "buy", 70_000 - index * 100, 5));
  const api = tradingApi(scenario, manyOpen);
  api.holdings = Array.from({ length: 12 }, (_, index) => ({
    code: String(100000 + index),
    name: `테스트종목${index + 1}`,
    quantity: 10 + index,
    sellableQuantity: 10 + index,
    averagePrice: 50_000 + index * 1_000,
    currentPrice: 51_000 + index * 1_000,
    evaluationProfit: (10 + index) * 1_000,
    profitRateCenti: 200,
  }));
  api.executions = Array.from({ length: 12 }, (_, index) => ({
    ...FILL,
    orderNo: `00002${String(index).padStart(2, "0")}`,
    time: `0930${String(10 + index).padStart(2, "0")}`,
  }));
  await openOrderWindow(page, scenario);

  const panel = page.getByTestId("account-panel");
  const windowBox = (await win(page).boundingBox())!;

  await page.getByTestId("account-tab-holdings").click();
  await expect(panel).toBeVisible();
  await expectMenuOpened(panel);
  await expect(page.getByTestId("account-holding")).toHaveCount(12);
  const holdingsBox = await openedBox(panel);
  expect(holdingsBox.width).toBeLessThanOrEqual(400);
  expect(holdingsBox.height).toBeGreaterThan(240);
  expect(holdingsBox.height).toBeLessThanOrEqual(400);
  expect(holdingsBox.x).toBeGreaterThanOrEqual(windowBox.x);
  expect(holdingsBox.x + holdingsBox.width).toBeLessThanOrEqual(windowBox.x + windowBox.width);

  await page.getByTestId("account-tab-open").click();
  await expect(panel).toHaveAttribute("data-panel", "open");
  await expect(page.getByTestId("account-open-order")).toHaveCount(12);
  expect((await openedBox(panel)).height).toBeLessThanOrEqual(400);

  await page.getByTestId("account-tab-fills").click();
  await expect(panel).toHaveAttribute("data-panel", "fills");
  await expect(page.getByTestId("account-fill")).toHaveCount(12);
  expect((await openedBox(panel)).height).toBeLessThanOrEqual(400);
});
