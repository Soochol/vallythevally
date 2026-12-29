import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { DEFAULT_ORDER_SETTINGS, type OrderSettings } from "../src/layout/windows/orderSettings";
import { type Scenario, activateWindow, cell, DEFAULT_LAYOUT_ID, expect, pickDesktopVenue } from "./harness";
import { BASE, CODE, FUNDAMENTAL_FIGURES, HELD, openOrderWindow, orderConnected, ordersOn, pinQuote, SETTINGS, snapshot, test, tradingApi, win } from "./order-window";

const RATE_WIDTH = 48;
const LIMITS = { upper: 91_000, lower: 49_000 };
const book = (page: Page) => page.getByTestId("book-window");
const rows = (area: Locator) => area.getByTestId("price-ladder").locator(".mw-lr");
const rates = (area: Locator) => rows(area).locator(".mw-px small");
const frame = (page: Page, id: string) => page.locator(`[data-canvas-window="${id}"]`);
const width = async (locator: Locator) => (await locator.boundingBox())!.width;
const left = async (locator: Locator) => (await locator.boundingBox())!.x;
const withBook = (windows: LayoutWindow[]): LayoutWindow[] => [...windows, { id: "book", link: null, kind: "book" }];

async function start(page: Page, scenario: Scenario): Promise<void> {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario, false, "krx", LIMITS, false, undefined, withBook);
}

async function canvasWith(page: Page, scenario: Scenario, rects: Record<string, { x: number; y: number; w: number; h: number }>, afterPin?: () => void, market: { book?: ReturnType<typeof snapshot>; limits?: typeof LIMITS; holdings?: (typeof HELD)[] } = {}): Promise<void> {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  if (market.holdings) api.holdings = market.holdings;
  const limits = market.limits ?? LIMITS;
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "order", link: null, kind: "order", venue: "krx" },
    { id: "book", link: null, kind: "book" },
  ];
  const canvas = { rects: { "cell-0": { x: 0, y: 0, w: 0.2, h: 0.3 }, ...rects }, order: ["cell-0", "book", "order"] };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas", orderSettings: { ...DEFAULT_ORDER_SETTINGS, ladderDensity: "normal" } });
  pinQuote(scenario, CODE, BASE);
  afterPin?.();
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: limits.upper, lowerLimit: limits.lower, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: market.book ?? snapshot(BASE) });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
  await page.setViewportSize({ width: 1440, height: 1500 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await orderConnected(page);
  await expect(rows(win(page))).toHaveCount(20);
  await expect(rows(book(page))).toHaveCount(20);
}

async function setRate(page: Page, on: boolean): Promise<void> {
  await page.getByTestId("order-settings-button").click();
  await page.getByRole("switch", { name: "등락률 표시" }).setChecked(on);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("order-settings")).toHaveCount(0);
}

const rowColors = (area: Locator) => rows(area).evaluateAll((lines) => lines.flatMap((line) => {
  const price = line.querySelector(".mw-px-num");
  const rate = line.querySelector(".mw-px small");
  if (price === null || rate === null) return [];
  return [{ price: getComputedStyle(price).color, rate: getComputedStyle(rate).color }];
}));

test("사다리의 등락률 글자색은 같은 행의 호가 가격 글자색과 같다", async ({ page, scenario }) => {
  await start(page, scenario);
  await activateWindow(page, "10호가");
  for (const area of [book(page), win(page)]) {
    await expect(rows(area)).toHaveCount(20);
    const colors = await rowColors(area);
    expect(colors).toHaveLength(20);
    expect(new Set(colors.map(({ price }) => price)).size).toBe(3);
    for (const { price, rate } of colors) expect(rate).toBe(price);
  }
});

test("자유 배치에서 등락률을 끄면 10호가와 호가주문 창이 48px 좁아지고 켜면 되돌아온다", async ({ page, scenario }) => {
  await canvasWith(page, scenario, { book: { x: 0.02, y: 0.31, w: 0.35, h: 0.6 }, order: { x: 0.5, y: 0.01, w: 0.35, h: 0.7 } });
  const targets = [frame(page, "book"), frame(page, "order")];
  const quantities = [book(page), win(page)].map((area) => rows(area).first().locator(".mw-qty").first());
  const before = await Promise.all(targets.map(width));
  const lefts = await Promise.all(targets.map(left));
  const quantityWidths = await Promise.all(quantities.map(width));
  await expect(rates(book(page))).toHaveCount(20);
  await setRate(page, false);
  for (const area of [book(page), win(page)]) await expect(rates(area)).toHaveCount(0);
  await expect.poll(() => Promise.all(targets.map(width))).toEqual(before.map((w) => expect.closeTo(w - RATE_WIDTH, 0)));
  expect(await Promise.all(targets.map(left))).toEqual(lefts.map((x) => expect.closeTo(x, 0)));
  expect(await Promise.all(quantities.map(width))).toEqual(quantityWidths.map((w) => expect.closeTo(w, 0)));
  await setRate(page, true);
  await expect.poll(() => Promise.all(targets.map(width))).toEqual(before.map((w) => expect.closeTo(w, 0)));
  for (const area of [book(page), win(page)]) await expect(rates(area)).toHaveCount(20);
});

test("호가주문 창 최소 폭은 등락률과 무관하게 280px이고 그 폭에서는 등락률을 끄고 켜도 넓어지지 않는다", async ({ page, scenario }) => {
  await canvasWith(page, scenario, { book: { x: 0.02, y: 0.35, w: 0.25, h: 0.6 }, order: { x: 0.5, y: 0.01, w: 0.1, h: 0.7 } });
  const order = frame(page, "order");
  await expect.poll(() => width(order)).toBeCloseTo(280, 0);
  await setRate(page, false);
  await expect.poll(() => width(order)).toBeCloseTo(280, 0);
  await setRate(page, true);
  await expect.poll(() => width(order)).toBeCloseTo(280, 0);
});

test("등락률을 끈 10호가 창은 W0(300px) 위에서 정보란이 남고 최소 폭 220px에서는 등락률을 끄고 켜도 넓어지지 않는다", async ({ page, scenario }) => {
  await canvasWith(page, scenario, { book: { x: 0.22, y: 0.01, w: 0.274, h: 0.6 }, order: { x: 0.5, y: 0.01, w: 0.35, h: 0.7 } });
  const before = await width(book(page));
  expect(before).toBeGreaterThanOrEqual(350);
  expect(before).toBeLessThan(368);
  await expect(book(page).getByTestId("ladder-info-card")).toBeVisible();
  await setRate(page, false);
  await expect.poll(() => width(book(page))).toBeLessThan(320);
  expect(await width(book(page))).toBeGreaterThanOrEqual(300);
  await expect(book(page).getByTestId("ladder-info-card")).toBeVisible();
});

test("10호가 창 최소 폭은 등락률과 무관하게 200px이고 그 폭에서는 등락률을 끄고 켜도 넓어지지 않는다", async ({ page, scenario }) => {
  await canvasWith(page, scenario, { book: { x: 0.02, y: 0.01, w: 0.05, h: 0.6 }, order: { x: 0.5, y: 0.01, w: 0.35, h: 0.7 } });
  const frameOf = frame(page, "book");
  await expect.poll(() => width(frameOf)).toBeCloseTo(200, 0);
  await setRate(page, false);
  await expect.poll(() => width(frameOf)).toBeCloseTo(200, 0);
  await setRate(page, true);
  await expect.poll(() => width(frameOf)).toBeCloseTo(200, 0);
});

test("10호가와 호가주문 창 모두 거래소에 맞는 시·고·저 뱃지를 가격 왼쪽에 보이고 같은 가격이면 하나만 둔다", async ({ page, scenario }) => {
  await canvasWith(page, scenario, { book: { x: 0.22, y: 0.01, w: 0.275, h: 0.6 }, order: { x: 0.5, y: 0.01, w: 0.35, h: 0.7 } }, () => {
    scenario.on((url) => url.pathname === `/api/symbols/${CODE}/day-summary`, (request) => {
      const venue = new URL(request.url()).searchParams.get("venue") ?? "combined";
      const prices = venue === "krx"
        ? { open: 70_100, high: 70_400, low: 69_900 }
        : { open: 69_900, high: 70_300, low: 69_900 };
      return {
        body: { symbol: CODE, venue, price: BASE, previousClose: BASE, ...prices, volume: 100_000, tradeValueWon: 7_000_000_000, t: 1_700_000_000 },
      };
    });
  });
  const rowOf = (area: Locator, price: string) => rows(area).filter({ has: page.locator(".mw-px-num", { hasText: new RegExp(`^${price}$`) }) });
  for (const area of [book(page), win(page)]) {
    const highRow = rowOf(area, "70,300");
    await expect(highRow.getByTestId("ladder-day-tag-high")).toHaveText("고");
    const overlapRow = rowOf(area, "69,900");
    const overlapTag = overlapRow.locator(".mw-px-tag");
    await expect(overlapTag).toHaveText(["저"]);
    const tagBox = (await overlapTag.boundingBox())!;
    const numBox = (await overlapRow.locator(".mw-px-num").boundingBox())!;
    expect(tagBox.x + tagBox.width).toBeLessThanOrEqual(numBox.x + 1);
  }
  await pickDesktopVenue(page, "KRX");
  for (const area of [book(page), win(page)]) {
    await expect(rowOf(area, "70,400").getByTestId("ladder-day-tag-high")).toHaveText("고");
    await expect(rowOf(area, "70,100").getByTestId("ladder-day-tag-open")).toHaveText("시");
    await expect(rowOf(area, "69,900").getByTestId("ladder-day-tag-low")).toHaveText("저");
    await expect(rowOf(area, "69,900").getByTestId("ladder-day-tag-open")).toHaveCount(0);
  }
});

const LONG_BASE = 1_156_000;
const LONG_AVERAGE = 1_160_000;
const longBook = () => {
  const levels = Array.from({ length: 10 }, (_, i) => i);
  return { ...snapshot(LONG_BASE), asks: levels.map((i) => ({ price: LONG_BASE + 1_000 * (i + 1), quantity: 1_000 + i })), bids: levels.map((i) => ({ price: LONG_BASE - 1_000 * i, quantity: 1_000 + i })) };
};
const WIDTH_CASES = [
  { name: "넓은 창", book: 0.4, order: 0.4, tags: true },
  { name: "중간 창", book: 0.275, order: 0.275, tags: true },
  { name: "가장 좁은 창", book: 0.05, order: 0.1, tags: false },
] as const;

const longMarket = { book: longBook(), limits: { upper: 1_474_000, lower: 794_000 }, holdings: [{ ...HELD, averagePrice: LONG_AVERAGE, currentPrice: LONG_BASE }] };
const pinLongPrice = (scenario: Scenario, density: OrderSettings["ladderDensity"], rate: boolean) => () => {
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), orderSettings: { ...DEFAULT_ORDER_SETTINGS, ladderDensity: density, rate } });
  pinQuote(scenario, CODE, LONG_BASE);
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/day-summary`, (request) => ({
    body: { symbol: CODE, venue: new URL(request.url()).searchParams.get("venue") ?? "combined", price: LONG_BASE, previousClose: 1_134_000, open: 1_152_000, high: LONG_AVERAGE, low: 1_148_000, volume: 100_000, tradeValueWon: 7_000_000_000, t: 1_700_000_000 },
  }));
};

for (const rate of [true, false]) for (const density of ["normal", "spacious"] as const) for (const { name, book: bookWidth, order: orderWidth, tags } of WIDTH_CASES) {
  test(`7자리 가격은 ${name}·${density}·등락률 ${rate ? "켬" : "끔"}에서 칸을 넘지 않고 뱃지·평단가 점과 겹치지 않는다`, async ({ page, scenario }) => {
    await canvasWith(page, scenario, { book: { x: 0.02, y: 0.01, w: bookWidth, h: 0.7 }, order: { x: 0.5, y: 0.01, w: orderWidth, h: 0.8 } }, pinLongPrice(scenario, density, rate), longMarket);
    await expect(win(page).getByTestId("ladder-mark")).toHaveCount(1);
    for (const area of [book(page), win(page)]) {
      await expect(area.locator(".mw-px-tag")).toHaveCount(3);
      for (const kind of ["open", "high", "low"]) await expect(area.getByTestId(`ladder-day-tag-${kind}`)).toBeVisible({ visible: tags });
      const problems = await rows(area).evaluateAll((lines) => lines.flatMap((line) => {
        const cellLeft = line.querySelector(".mw-px")!.getBoundingClientRect().left;
        const number = line.querySelector(".mw-px-num")!;
        const numberLeft = number.getBoundingClientRect().left;
        const tag = line.querySelector(".mw-px-tag")?.getBoundingClientRect();
        const mark = line.querySelector(".mw-px-mark")?.getBoundingClientRect();
        const shownTag = tag && tag.width > 0 ? tag : undefined;
        return [
          ...(numberLeft < cellLeft + 1 ? [`${number.textContent} 칸 밖`] : []),
          ...(shownTag && shownTag.right > numberLeft ? [`${number.textContent} 뱃지`] : []),
          ...(mark && (mark.left < cellLeft || mark.right > (shownTag?.left ?? numberLeft)) ? [`${number.textContent} 평단가 점`] : []),
        ];
      }));
      expect(problems).toEqual([]);
    }
  });
}

test("7자리 가격에서 호가주문 창을 줄여도 정보란의 이름과 값이 잘리거나 겹치지 않는다", async ({ page, scenario }) => {
  await canvasWith(page, scenario, { book: { x: 0.02, y: 0.35, w: 0.25, h: 0.6 }, order: { x: 0.5, y: 0.01, w: 0.4, h: 0.8 } }, pinLongPrice(scenario, "normal", true), longMarket);
  const labels = win(page).getByTestId("ladder-info");
  for (const target of [440, 412, 392, 364, 340, 304]) {
    await frame(page, "order").evaluate((element, px) => { (element as HTMLElement).style.width = `${px}px`; }, target);
    await expect.poll(() => width(frame(page, "order"))).toBeCloseTo(target, 0);
    await expect(labels.first()).toBeVisible();
    const problems = await labels.evaluateAll((lines) => lines.flatMap((line) => {
      const label = line.querySelector("span")!;
      const range = document.createRange();
      range.selectNodeContents(line.querySelector("b")!);
      const cut = label.scrollWidth > label.clientWidth;
      return cut || range.getBoundingClientRect().left < label.getBoundingClientRect().right - 0.5 ? [line.textContent] : [];
    }));
    expect(problems, `${target}px`).toEqual([]);
  }
});
