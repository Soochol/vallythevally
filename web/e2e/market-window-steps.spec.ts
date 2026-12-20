import type { Locator, Page, TestInfo } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { OrderBook } from "../src/api/generated/OrderBook";
import type { Period } from "../src/api/generated/Period";
import type { ProgramTradePoint } from "../src/api/generated/ProgramTradePoint";
import type { TradePrint } from "../src/api/generated/TradePrint";
import { DENSITY_STORAGE_KEY } from "../src/persist/density";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test } from "./harness";
import { DEFAULT_ORDER_SETTINGS, type OrderSettings } from "../src/layout/windows/orderSettings";
import { FUNDAMENTAL_FIGURES, pinQuote } from "./order-window";

test.use({ viewport: { width: 1440, height: 900 } });

const CODE = "005930";
const BASE = 1_234_000;
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const TRADES: TradePrint[] = [
  { time: "10:00:03", price: BASE, quantity: -20, exchange: "krx" },
  { time: "10:00:02", price: BASE + 1000, quantity: 1_500_000, exchange: "krx" },
];
const point = (time: string, netQuantity: number): ProgramTradePoint => ({ time, price: BASE, buyQuantity: 100, sellQuantity: 60, netQuantity, buyAmount: 0, sellAmount: 0, netAmount: netQuantity * 70_000_000 });

const snapshot: OrderBook = {
  symbol: CODE,
  asks: Array.from({ length: 10 }, (_, i) => ({ price: BASE + 1000 * (i + 1), quantity: 12_345_678 - i })),
  bids: Array.from({ length: 10 }, (_, i) => ({ price: BASE - 1000 * i, quantity: 11_765_432 - i })),
  totalAskQuantity: 98_765_432,
  totalBidQuantity: 87_654_321,
  afterHoursAskQuantity: null,
  afterHoursBidQuantity: null,
  bookTime: null,
  expected: null,
};

type Rects = Record<string, { x: number; y: number; w: number; h: number }>;

function seed(scenario: Scenario, rects: Rects, ladderDensity: OrderSettings["ladderDensity"] = "normal", period: Period = "D") {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period, chartSettings: SETTINGS },
    { id: "book", link: "a", kind: "book" },
    { id: "trades", link: "a", kind: "trades" },
    { id: "program", link: "a", kind: "program" },
  ];
  const canvas = { rects, order: Object.keys(rects) };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas", orderSettings: { ...DEFAULT_ORDER_SETTINGS, ladderDensity } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 1_600_000, lowerLimit: 870_000, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshot });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: TRADES, skippedRows: 0 } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/program-trades`, { body: { symbol: CODE, points: [point("09:01:00", 100), point("09:02:00", 250), point("09:03:00", 180)], skippedRows: 0 } });
  pinQuote(scenario, CODE, BASE, 1000);
}

const SPREAD: Rects = {
  "cell-0": { x: 0, y: 0, w: 0.3, h: 0.9 },
  book: { x: 0.31, y: 0, w: 0.25, h: 0.9 },
  trades: { x: 0.57, y: 0, w: 0.32, h: 0.45 },
  program: { x: 0.57, y: 0.46, w: 0.32, h: 0.45 },
};

const frame = (page: Page, id: string) => page.locator(`section[data-canvas-window="${id}"]`);
const resize = (page: Page, id: string, size: { w?: number; h?: number }) => frame(page, id).evaluate((el, { w, h }) => {
  if (w !== undefined) (el as HTMLElement).style.width = `${w}px`;
  if (h !== undefined) (el as HTMLElement).style.height = `${h}px`;
}, size);
const hostSize = (page: Page, id: string) => frame(page, id).locator(".dock-window-host").evaluate((el) => ({ w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) }));
const shot = async (page: Page, info: TestInfo, id: string, name: string) => info.attach(name, { body: await frame(page, id).screenshot(), contentType: "image/png" });
const shown = (locator: Locator) => locator.evaluateAll((els) => els.filter((el) => el.getClientRects().length > 0).length);

const clippedTexts = (root: Locator) => root.evaluate((rootEl) => {
  const cut: string[] = [];
  for (const el of rootEl.querySelectorAll<HTMLElement>(".mw-qty-value, .mw-px-num, .mw-head-name, .mw-head-price, .mw-footer-side b, .tr-time, .tr-price, .tr-qty, .pg-summary .win-figure-value, .pg-date, .pg-time, .pg-change em")) {
    if (el.getClientRects().length === 0 || !el.textContent) continue;
    const box = el.getBoundingClientRect();
    let clip = el.parentElement;
    while (clip && clip !== rootEl.parentElement) {
      const style = getComputedStyle(clip);
      if (style.overflowX !== "visible") {
        const outer = clip.getBoundingClientRect();
        if (box.left < outer.left - 0.5 || box.right > outer.right + 0.5) cut.push(el.textContent);
        break;
      }
      clip = clip.parentElement;
    }
    if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow !== "ellipsis") cut.push(el.textContent);
  }
  return cut;
});

test("10호가는 최소 200×568까지 줄어들고 W0에서 세 열만 남기며 낮은 높이에서 빈 상태 줄을 접고 20행을 유지하며 열 머리는 예상체결 머리와 같은 자리로 남긴다", async ({ page, scenario }, info) => {
  seed(scenario, { ...SPREAD, book: { x: 0.31, y: 0, w: 0.01, h: 0.01 } });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const book = frame(page, "book").getByTestId("book-window");
  await expect(book.locator(".mw-qty-value").first()).toHaveText(/\d/);
  await expect.poll(async () => { const box = (await frame(page, "book").boundingBox())!; return { w: Math.round(box.width), h: Math.round(box.height) }; }).toEqual({ w: 200, h: 596 });
  await expect.poll(() => hostSize(page, "book")).toEqual({ w: 200, h: 568 });
  expect(await shown(book.locator(".mw-box-layer"))).toBe(0);
  expect(await shown(book.locator(".mw-info-layer"))).toBe(0);
  expect(await shown(book.getByTestId("footer-clock"))).toBe(1);
  await expect(book.getByTestId("book-column-head")).toHaveCount(0);
  await expect(book.getByTestId("book-status-slot")).toHaveJSProperty("offsetHeight", 24);
  expect(await shown(book.locator(".mw-lr[data-side=ask]:not([data-empty])"))).toBe(10);
  expect(await clippedTexts(book)).toEqual([]);
  await shot(page, info, "book", "book-200x568");

  await resize(page, "book", { w: 340, h: 700 });
  await expect(book.getByTestId("book-column-head")).toHaveCount(0);
  await expect(book.getByTestId("book-status-slot")).toHaveJSProperty("offsetHeight", 24);
  await expect.poll(() => shown(book.locator(".mw-box-layer"))).toBe(1);
  await expect.poll(() => shown(book.locator(".mw-info-layer"))).toBe(1);

  await resize(page, "book", { w: 310 });
  await expect.poll(() => shown(book.locator(".mw-info-layer"))).toBe(0);
  expect(await shown(book.locator(".mw-box-layer"))).toBe(1);
  expect(await clippedTexts(book)).toEqual([]);
  await shot(page, info, "book", "book-W1");

  await resize(page, "book", { w: 290 });
  await expect.poll(() => shown(book.locator(".mw-box-layer"))).toBe(0);
  expect(await clippedTexts(book)).toEqual([]);
  await shot(page, info, "book", "book-W0");

  const ladderRows = book.locator(".mw-lr");
  await resize(page, "book", { h: 389 });
  await expect.poll(() => hostSize(page, "book").then((size) => size.h)).toBe(361);
  await expect(book.getByTestId("book-status-slot")).toHaveJSProperty("offsetHeight", 24);
  await resize(page, "book", { h: 378 });
  await expect.poll(() => hostSize(page, "book").then((size) => size.h)).toBe(350);
  await expect(book.getByTestId("book-status-slot")).toHaveJSProperty("offsetHeight", 0);
  await expect(book.getByTestId("book-column-head")).toHaveCount(0);
  await expect.poll(() => shown(ladderRows)).toBe(20);
  await expect.poll(() => book.locator(".bk-ladder").evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
});

for (const density of ["spacious", "micro", "nano"] as const) {
  test(`${density} 호가 간격의 최소 폭 10호가도 7자리 가격과 8자리 잔량이 잘리지 않는다`, async ({ page, scenario }, info) => {
    seed(scenario, { ...SPREAD, book: { x: 0.31, y: 0, w: 0.01, h: 0.5 } }, density);
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    const book = frame(page, "book").getByTestId("book-window");
    await expect(book).toHaveAttribute("data-ladder-density", density);
    await expect(book.locator(".mw-qty-value").first()).toHaveText(/^12,345,6\d\d$/);
    await expect.poll(async () => Math.round((await frame(page, "book").boundingBox())!.width)).toBe(200);
    expect(await clippedTexts(book)).toEqual([]);
    expect(await book.locator(".mw-px").first().evaluate((el) => getComputedStyle(el).paddingLeft)).toBe("2px");
    await shot(page, info, "book", `book-200-${density}`);
  });
}

for (const [density, expectedHeight] of [["normal", 568], ["spacious", 648]] as const) {
  test(`${density} 호가 간격의 최소 높이 10호가는 상태 줄에 거절 글이 올라와도 총잔량 띠가 잘리지 않는다`, async ({ page, scenario }) => {
    seed(scenario, { ...SPREAD, book: { x: 0.31, y: 0, w: 0.01, h: 0.01 } }, density);
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    const book = frame(page, "book").getByTestId("book-window");
    await expect(book.locator(".mw-qty-value").first()).toHaveText(/\d/);
    await expect.poll(() => hostSize(page, "book")).toEqual({ w: 200, h: expectedHeight });
    await pollSaved(() => scenario.live.messages.some((m) => m.type === "subscribe_feed" && m.kind === "book")).toBe(true);
    for (const m of scenario.live.messages) if (m.type === "subscribe_feed" && m.kind === "book") scenario.live.emit({ type: "sub_error", sub: m.sub, code: "realtime_limit" });
    await expect(book.getByTestId("feed-rejected")).toBeVisible();
    await expect(book.getByTestId("book-status-slot")).toHaveJSProperty("offsetHeight", 24);
    const host = (await frame(page, "book").locator(".dock-window-host").boundingBox())!;
    const totals = (await book.getByTestId("book-totals").boundingBox())!;
    expect(totals.y + totals.height).toBeLessThanOrEqual(host.y + host.height + 0.5);
    expect(await shown(book.locator(".mw-lr"))).toBeGreaterThanOrEqual(2);
  });
}

const timeCells = (trades: Locator) => trades.getByTestId("trade-row").evaluateAll((rows) => rows.map((row) => {
  const textBox = (selector: string) => {
    const range = document.createRange();
    range.selectNodeContents(row.querySelector(selector)!);
    return range.getBoundingClientRect();
  };
  const cellBox = row.querySelector(".tr-time")!.getBoundingClientRect();
  const time = textBox(".tr-time");
  return {
    shown: row.querySelector<HTMLElement>(".tr-time")!.innerText,
    fitsColumn: time.right <= cellBox.right + 0.5,
    clearOfPrice: time.right <= textBox(".tr-price").left,
  };
}));

const FULL_TIMES = TRADES.map((trade) => ({ shown: trade.time, fitsColumn: true, clearOfPrice: true }));

for (const density of ["nano", "micro", "normal", "spacious"] as const) {
  test(`${density} 목록 밀도의 최소 폭 체결은 시각을 HH:MM:SS 전체로 보이고 가격·수량이 잘리지 않는다`, async ({ page, scenario }, info) => {
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [DENSITY_STORAGE_KEY, density] as const);
    seed(scenario, { ...SPREAD, trades: { x: 0.57, y: 0, w: 0.01, h: 0.45 } });
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(page.locator("html")).toHaveAttribute("data-density", density);
    const trades = frame(page, "trades").getByTestId("trades-window");
    await expect(trades.getByTestId("trade-row")).toHaveCount(TRADES.length);
    await expect.poll(async () => Math.round((await frame(page, "trades").boundingBox())!.width)).toBe(220);
    expect(await timeCells(trades)).toEqual(FULL_TIMES);
    expect(await clippedTexts(trades)).toEqual([]);
    await shot(page, info, "trades", `trades-220-${density}`);
  });
}

test("체결은 좁은 폭 경계 앞뒤에서 시각을 HH:MM:SS 전체로 보인다", async ({ page, scenario }) => {
  seed(scenario, SPREAD);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const trades = frame(page, "trades").getByTestId("trades-window");
  await expect(trades.getByTestId("trade-row")).toHaveCount(TRADES.length);
  for (const w of [320, 290, 230]) {
    await resize(page, "trades", { w });
    await expect.poll(() => hostSize(page, "trades").then((size) => size.w)).toBe(w);
    expect(await timeCells(trades)).toEqual(FULL_TIMES);
    expect(await clippedTexts(trades)).toEqual([]);
  }
});

test("프로그램 체결은 폭 240px보다 좁으면 현재가 열을 숨기고 행 풍선말에 보인다", async ({ page, scenario }, info) => {
  seed(scenario, SPREAD);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const program = frame(page, "program").getByTestId("program-window");
  const row = program.getByTestId("program-row").first();
  await expect(row).toBeVisible();
  await expect(program.locator(".pg-th .pg-price")).toBeVisible();
  await resize(page, "program", { w: 350 });
  await expect.poll(() => hostSize(page, "program").then((size) => size.w)).toBe(350);
  await expect(program.locator(".pg-th .pg-price")).toBeVisible();
  expect(await clippedTexts(program)).toEqual([]);
  await resize(page, "program", { w: 230 });
  await expect(program.locator(".pg-th .pg-price")).toBeHidden();
  await expect(row.locator(".pg-price")).toBeHidden();
  await expect(row).toHaveAttribute("title", /현재가 1,234,000/);
  const rowBox = (await row.boundingBox())!;
  const changeBox = (await row.getByTestId("program-change").boundingBox())!;
  expect(changeBox.x + changeBox.width).toBeGreaterThan(rowBox.x + rowBox.width - 16);
  expect(changeBox.width).toBeGreaterThan(rowBox.width / 2);
  expect(await clippedTexts(program)).toEqual([]);
  await shot(page, info, "program", "program-W1");
});

test("프로그램 체결은 최소 200×240까지 줄어들고 좁은 폭에서 금액·접미를 접어 헤더·배지·표가 겹치거나 넘치지 않는다", async ({ page, scenario }, info) => {
  seed(scenario, { ...SPREAD, program: { x: 0.57, y: 0.46, w: 0.01, h: 0.01 } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/program-trades`, {
    body: {
      symbol: CODE,
      date: "20261106",
      truncated: true,
      points: [
        point("09:01:00", 10_000_000),
        point("09:02:00", 11_234_567),
        point("09:03:00", 12_345_678),
      ],
      skippedRows: 0,
    },
  });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const program = frame(page, "program").getByTestId("program-window");
  await expect(program.getByTestId("program-row")).toHaveCount(2);
  await expect.poll(async () => {
    const box = (await frame(page, "program").boundingBox())!;
    return { w: Math.round(box.width), h: Math.round(box.height) };
  }).toEqual({ w: 200, h: 268 });
  await expect.poll(() => hostSize(page, "program")).toEqual({ w: 200, h: 240 });

  await expect(program.getByTestId("market-symbol-name")).toHaveCount(0);
  await expect(program.locator(".pg-toolbar")).toHaveCount(0);
  await expect(program.getByTestId("program-net-qty")).toBeVisible();
  await expect(program.getByTestId("program-net-amount")).toHaveCount(0);
  const trend = program.getByTestId("program-trend");
  const trendWidth = () => trend.evaluate((el) => Math.round(el.getBoundingClientRect().width));
  await expect(trend).toBeVisible();
  await expect.poll(trendWidth).toBe(36);
  await expect(program.locator(".pg-th .pg-price")).toBeHidden();
  await expect(program.getByTestId("program-fallback-date")).toBeVisible();
  await expect.poll(() => program.getByTestId("program-fallback-date").innerText()).toBe("11-06");
  await expect(program.getByTestId("program-truncated")).toBeVisible();

  const [netBox, dateBox, trendBox, summaryBox] = await Promise.all([
    program.getByTestId("program-net-toggle").boundingBox(),
    program.getByTestId("program-fallback-date").boundingBox(),
    trend.boundingBox(),
    program.locator(".pg-summary").boundingBox(),
  ]);
  expect(netBox!.x + netBox!.width).toBeLessThanOrEqual(dateBox!.x + 0.5);
  expect(dateBox!.x + dateBox!.width).toBeLessThanOrEqual(trendBox!.x + 0.5);
  expect(trendBox!.x + trendBox!.width).toBeLessThanOrEqual(summaryBox!.x + summaryBox!.width + 0.5);

  const overflows = await program.evaluate((root) =>
    [root, ...root.querySelectorAll<HTMLElement>(".pg-toolbar, .pg-summary, .pg-table, .pg-body, .pg-th, .pg-tr, .pg-truncated")]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => `${el.className}:${el.scrollWidth}>${el.clientWidth}`),
  );
  expect(overflows).toEqual([]);
  const netLabel = program.locator(".pg-summary .win-figure-label");
  const assertNetSummary = async (label: string, expectLabel: boolean, expectedDate: string) => {
    await expect.poll(() => program.getByTestId("program-fallback-date").innerText()).toBe(expectedDate);
    if (expectLabel) {
      await expect(netLabel).toBeVisible();
      await expect(netLabel).toHaveText("순매수");
    } else {
      await expect(netLabel).toBeHidden();
    }
    const net = await program.evaluate((root) => {
      const rootBox = root.getBoundingClientRect();
      const labelEl = root.querySelector<HTMLElement>(".pg-summary .win-figure-label")!;
      const value = root.querySelector<HTMLElement>(".pg-summary .win-figure-value")!;
      const labelVisible = labelEl.getClientRects().length > 0;
      const first = labelVisible ? labelEl : value;
      return {
        text: value.textContent ?? "",
        labelVisible,
        summaryLeft: Math.round(first.getBoundingClientRect().left - rootBox.left),
        scrollWidth: value.scrollWidth,
        clientWidth: value.clientWidth,
      };
    });
    expect(net.text, `${label} ${JSON.stringify(net)}`).toBe("+12,345,678주");
    expect(net.scrollWidth, `${label} ${JSON.stringify(net)}`).toBeLessThanOrEqual(net.clientWidth + 1);
    expect(net.summaryLeft, `${label} ${JSON.stringify(net)}`).toBe(12);
    expect(await clippedTexts(program), label).toEqual([]);
  };
  await expect(program.getByTestId("program-net-toggle")).toHaveAccessibleName("순매수 +12,345,678주");
  await assertNetSummary("200px", false, "11-06");
  await shot(page, info, "program", "program-200x240");

  for (const [w, expectLabel, expectedDate] of [[240, false, "11-06"], [279, false, "11-06"], [280, true, "11-06 마감"], [300, true, "11-06 마감"]] as const) {
    await resize(page, "program", { w });
    await expect.poll(() => hostSize(page, "program").then((s) => s.w)).toBe(w);
    await expect.poll(trendWidth).toBe(54);
    await assertNetSummary(`${w}px`, expectLabel, expectedDate);
  }
  await program.getByTestId("program-net-toggle").click();
  await expect(program.getByTestId("program-net-amount")).toBeVisible();
  await program.getByTestId("program-net-toggle").click();
  await expect(program.getByTestId("program-net-qty")).toBeVisible();
});

test("분봉 차트 창 머리는 W2보다 좁으면 날짜 선택과 설정을 ⋯ 하나로 접고 펼친 판이 설정 패널 위에 떠 그대로 동작하며 바깥 누름·Esc로 닫힌다", async ({ page, scenario }, info) => {
  seed(scenario, SPREAD, "normal", "5m");
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const head = frame(page, "cell-0").locator(".window-head");
  const more = head.getByTestId("chart-head-more");
  const tools = page.getByTestId("chart-head-tools");
  const settings = page.getByRole("button", { name: "차트 설정 패널" });
  const rightPanel = page.locator('[data-chart-right-panel="cell-0"]');
  await expect(more).toHaveCount(0);
  await expect(settings).toBeVisible();

  await resize(page, "cell-0", { w: 360 });
  await expect(head.getByRole("button", { name: "과거 날짜 선택" })).toBeVisible();
  await expect(more).toHaveCount(0);
  await resize(page, "cell-0", { w: 359 });
  await expect(more).toBeVisible();
  await expect(tools).toHaveCount(0);
  await expect(head.getByRole("button", { name: "과거 날짜 선택" })).toHaveCount(0);
  await expect(head.locator(".window-title")).toBeVisible();

  await resize(page, "cell-0", { w: 340 });
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(tools).toBeVisible();
  await expect(tools.getByRole("button", { name: "과거 날짜 선택" })).toBeVisible();
  const moreBox = (await more.boundingBox())!;
  const toolsBox = (await tools.boundingBox())!;
  expect(toolsBox.y).toBeGreaterThanOrEqual(moreBox.y + moreBox.height - 1);
  const before = (await frame(page, "cell-0").boundingBox())!;
  await page.mouse.move(toolsBox.x + 2, toolsBox.y + 2);
  await page.mouse.down();
  await page.mouse.move(toolsBox.x + 82, toolsBox.y + 82, { steps: 5 });
  await page.mouse.up();
  expect(await frame(page, "cell-0").boundingBox()).toEqual(before);
  await page.mouse.dblclick(toolsBox.x + 2, toolsBox.y + 2);
  expect(await frame(page, "cell-0").boundingBox()).toEqual(before);
  await expect(tools).toBeVisible();
  await page.mouse.move(5, 890);
  const background = (locator: Locator) => locator.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await background(more)).not.toBe(await background(head.getByRole("button", { name: /닫기$/ })));

  await settings.click();
  await expect(settings).toHaveAttribute("aria-pressed", "true");
  await expect(rightPanel).toBeVisible();
  await expect(tools).toBeVisible();
  const settingsBox = (await settings.boundingBox())!;
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-testid=chart-head-tools]") !== null, { x: settingsBox.x + settingsBox.width / 2, y: settingsBox.y + settingsBox.height / 2 })).toBe(true);
  await info.attach("chart-head-open", { body: await page.screenshot(), contentType: "image/png" });

  await tools.getByRole("button", { name: "과거 날짜 선택" }).focus();
  await page.keyboard.press("Tab");
  await expect(settings).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(tools).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(rightPanel).toBeVisible();

  await more.click();
  await expect(tools).toBeVisible();
  await page.mouse.click(5, 890);
  await expect(tools).toHaveCount(0);

  await more.click();
  await expect(tools).toBeVisible();
  await resize(page, "cell-0", { w: 420 });
  await expect(more).toHaveCount(0);
  await expect(settings).toBeVisible();
  await resize(page, "cell-0", { w: 340 });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(tools).toHaveCount(0);
});

test("주봉 차트 창도 300px에서 비활성 달력과 설정을 ⋯ 하나로 접는다", async ({ page, scenario }) => {
  seed(scenario, SPREAD, "normal", "W");
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const head = frame(page, "cell-0").locator(".window-head");
  const more = head.getByTestId("chart-head-more");
  await resize(page, "cell-0", { w: 300 });
  await expect(more).toBeVisible();
  await expect(head.getByRole("button", { name: "차트 설정 패널" })).toHaveCount(0);
  await more.click();
  const tools = page.getByTestId("chart-head-tools");
  await expect(tools).toBeVisible();
  await expect(tools.getByRole("button", { name: "과거 날짜 선택" })).toHaveAttribute("aria-disabled", "true");
  await expect(tools.getByRole("button", { name: "차트 설정 패널" })).toBeVisible();
});

test("접힌 분봉 차트 머리에서도 과거 날짜 단축키가 ⋯ 아래에 달력을 연다", async ({ page, scenario }) => {
  seed(scenario, SPREAD, "normal", "5m");
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const head = frame(page, "cell-0").locator(".window-head");
  const more = head.getByTestId("chart-head-more");
  await resize(page, "cell-0", { w: 340 });
  await expect(more).toBeVisible();
  await cell(page).click();
  await page.keyboard.press("Alt+Shift+KeyG");
  const calendar = page.getByRole("dialog", { name: "과거 날짜 선택", exact: true });
  await expect(calendar).toBeVisible();
  const moreBox = (await more.boundingBox())!;
  const calendarBox = (await calendar.boundingBox())!;
  expect(calendarBox.y).toBeGreaterThanOrEqual(moreBox.y + moreBox.height - 1);
  expect(calendarBox.x).toBeLessThanOrEqual(moreBox.x + moreBox.width);
  expect(calendarBox.x + calendarBox.width).toBeGreaterThanOrEqual(moreBox.x);
  await expect(more).toHaveAttribute("aria-expanded", "true");
  const frameBox = await frame(page, "cell-0").boundingBox();
  await page.mouse.dblclick(calendarBox.x + 2, calendarBox.y + 2);
  expect(await frame(page, "cell-0").boundingBox()).toEqual(frameBox);
  await expect(calendar).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(calendar).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(more).toHaveAttribute("aria-expanded", "false");

  await page.keyboard.press("Alt+Shift+KeyG");
  await expect(calendar).toBeVisible();
  await more.click();
  await expect(calendar).toHaveCount(0);
  await expect(page.getByTestId("chart-head-tools")).toHaveCount(0);
  await expect(more).toHaveAttribute("aria-expanded", "false");
});
