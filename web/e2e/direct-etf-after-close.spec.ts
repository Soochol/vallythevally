import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { OrderBook } from "../src/api/generated/OrderBook";
import { BALANCE_PAGE, BUYING_POWER, FUNDS, NO_FILLS, OPEN_PAGE, type SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { ACCOUNT_NUMBER, CHART_SETTINGS, CODE, hubStreams, kstMs, registeredSymbols, seedVaultKeys, sendTo, showDirectMeta, test, todayKst } from "./fixtures/direct-app";
import { KEY_ONE } from "./fixtures/vault-engine";
import { activateWindow, canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, pickDesktopVenue, type Scenario } from "./harness";

const ETF = "069500";
const ETF_INFO = { code: ETF, name: "KODEX 200", kind: "etf", market: "kospi", nxtEnabled: false } as const;
const FUNDAMENTAL_FIGURES = {
  marketCap: null,
  listedShares: null,
  per: null,
  pbr: null,
  roe: null,
  eps: null,
  bps: null,
  foreignExhaustionRate: null,
  high52w: null,
  low52w: null,
} as const;

const todayStamp = (hhmmss: string): string => `${todayKst().replaceAll("-", "")}${hhmmss}`;

function keepDirectWsClosed(kiwoom: SyntheticKiwoom): void {
  kiwoom.onWsMessage = (message) => {
    if (message.trnm === "LOGIN") {
      for (const socket of kiwoom.liveSockets()) socket.close();
    }
  };
  for (const socket of kiwoom.liveSockets()) socket.close();
}

function etfBookFrame(code: string, clock: string, asks: readonly { price: number; qty: number }[], bids: readonly { price: number; qty: number }[]): string {
  const values: Record<string, string> = { "21": clock.replaceAll(":", "") };
  let totalAsk = 0;
  let totalBid = 0;
  asks.forEach((level, index) => {
    values[String(41 + index)] = `+${level.price}`;
    values[String(61 + index)] = String(level.qty);
    totalAsk += level.qty;
  });
  bids.forEach((level, index) => {
    values[String(51 + index)] = `+${level.price}`;
    values[String(71 + index)] = String(level.qty);
    totalBid += level.qty;
  });
  values["121"] = String(totalAsk);
  values["125"] = String(totalBid);
  return JSON.stringify({ trnm: "REAL", data: [{ type: "0D", item: `${code}_AL`, values }] });
}

const CLOSING_ASKS = [
  { price: 35_405, quantity: 500 },
  { price: 35_410, quantity: 400 },
];
const CLOSING_BIDS = [
  { price: 35_400, quantity: 600 },
  { price: 35_395, quantity: 300 },
];

const CLOSING_BOOK: OrderBook = {
  symbol: ETF,
  asks: CLOSING_ASKS,
  bids: CLOSING_BIDS,
  totalAskQuantity: 900,
  totalBidQuantity: 900,
  afterHoursAskQuantity: null,
  afterHoursBidQuantity: null,
  bookTime: "15:30:00",
  expected: null,
};

const EMPTY_BOOK: OrderBook = {
  symbol: ETF,
  asks: [],
  bids: [],
  totalAskQuantity: 0,
  totalBidQuantity: 0,
  afterHoursAskQuantity: null,
  afterHoursBidQuantity: null,
  bookTime: null,
  expected: null,
};

function setupEtfScenario(
  scenario: Scenario,
  options: {
    readonly windows: readonly LayoutWindow[];
    readonly keepWatchlist?: boolean;
    readonly orderBook?: () => OrderBook;
    readonly placement?: Record<string, unknown>;
  },
): void {
  scenario.on("/api/server-mode", () => ({ body: { mode: "public", marketClosedToday: false } }));
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const retained = options.keepWatchlist ? saved.windows.filter((w) => w.kind === "watchlist") : [];
  scenario.documents.saveLayout({
    ...saved,
    windows: [...options.windows, ...retained],
    placement: options.placement ?? {},
    revision: saved.revision + 1,
  });
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({
    ...ui,
    watchColumns: ["price", "changeRate"],
    revision: ui.revision + 1,
  });
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [ETF, CODE] }] });
  scenario.reply(`/api/symbols/${ETF}`, { body: ETF_INFO });
  scenario.on(
    (url) => url.pathname === "/api/quotes",
    (request) => {
      const requested = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
      const venue = new URL(request.url()).searchParams.get("venue") ?? "combined";
      return {
        body: requested.map((symbol) =>
          symbol === ETF
            ? {
                symbol,
                price: 35_400,
                change: 400,
                changeRate: 1.14,
                volume: 2_500_000,
                t: kstMs("15:30:00") / 1000,
                source: "polled",
                venue,
              }
            : {
                symbol,
                price: 70_000,
                change: 0,
                changeRate: 0,
                volume: 1_000_000,
                t: kstMs("15:30:00") / 1000,
                source: "polled",
                venue,
              },
        ),
      };
    },
  );
  scenario.on(
    (url) => url.pathname === `/api/symbols/${ETF}/day-summary`,
    (request) => {
      const venue = new URL(request.url()).searchParams.get("venue") ?? "combined";
      return {
        body: {
          symbol: ETF,
          venue,
          price: 35_400,
          previousClose: 35_000,
          open: 35_050,
          high: 35_500,
          low: 34_950,
          volume: 2_500_000,
          tradeValueWon: 88_500_000_000,
          t: kstMs("15:30:00") / 1000,
        },
      };
    },
  );
  scenario.on(
    (url) => url.pathname === `/api/symbols/${ETF}/trades`,
    () => ({ body: { symbol: ETF, venue: "combined", trades: [], skippedRows: 0 } }),
  );
  scenario.reply(`/api/symbols/${ETF}/fundamentals`, {
    body: { symbol: ETF, upperLimit: 45_500, lowerLimit: 24_500, ...FUNDAMENTAL_FIGURES },
  });
  scenario.on(
    (url) => url.pathname === `/api/symbols/${ETF}/order-book`,
    () => ({ body: options.orderBook ? options.orderBook() : CLOSING_BOOK }),
  );
  scenario.on(
    (url) => url.pathname === `/api/symbols/${ETF}/quote-depth`,
    () => ({ body: { available: false, venue: "combined", source: "close", days: [], points: [] } }),
  );
  scenario.on(
    (url) => url.pathname === "/api/bars",
    (request) => {
      const query = new URL(request.url()).searchParams;
      const period = query.get("period") ?? "D";
      const symbol = query.get("symbol") ?? ETF;
      const venue = query.get("venue") ?? "combined";
      const day = (offset: number) => Date.parse(`2026-11-0${offset}T00:00:00+09:00`) / 1000;
      return {
        body: {
          symbol,
          venue,
          period,
          bars: [3, 4, 5, 6].map((d) => ({ t: day(d), o: 35_000, h: 35_500, l: 34_900, c: 35_400, v: 1_000 })),
          current: null,
          nextBefore: null,
          seq: null,
        },
      };
    },
  );
}

async function openDirect(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedVaultKeys(page, [{ ...KEY_ONE, accountNo: ACCOUNT_NUMBER }]);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function expectClosingBook(book: Locator, options?: { readonly expectNote?: boolean }) {
  const ladder = book.getByTestId("price-ladder");
  await expect(ladder.locator(".mw-qty-value")).toHaveText(["400", "500", "600", "300"]);
  for (const price of ["35,410", "35,405", "35,400", "35,395"]) {
    await expect(ladder).toContainText(price);
  }
  const clock = book.getByTestId("footer-clock");
  await expect(async () => {
    if ((await clock.getAttribute("data-view")) === "after-hours") await clock.click();
    await expect(clock).toHaveAttribute("data-view", "clock", { timeout: 1_000 });
    await expect(book.getByTestId("book-total-ask")).toHaveText("900", { timeout: 1_000 });
    await expect(book.getByTestId("book-total-bid")).toHaveText("900", { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  if (options?.expectNote !== false) {
    await expect(book.getByTestId("closing-book")).toHaveText("15:30 마감 호가");
    await expect(book.getByTestId("feed-rejected")).toHaveCount(0);
    await expect(book.getByTestId("feed-down")).toHaveCount(0);
  }
}

test.describe("장 마감 뒤 ETF 시세·호가 표시", () => {
  test.use({ clockStart: todayStamp("163000") });

  test("통합·KRX·NXT 어느 거래소를 골라도 관심종목 ETF 줄에 자리 없음 배지와 경고 점이 없고 마감 가격·등락률이 평소 색으로 보인다", async ({ page, context, scenario, kiwoom, hub }) => {
    hub.rejects.set(ETF, "not_collected");
    await showDirectMeta(context);
    setupEtfScenario(scenario, {
      windows: [{ id: "cell-0", link: null, kind: "chart", symbol: ETF, venue: "combined", period: "D", chartSettings: CHART_SETTINGS }],
      keepWatchlist: true,
    });
    await openDirect(page);

    const watch = page.getByRole("complementary", { name: "관심종목" });
    const etfRow = watch.locator(`li[data-code="${ETF}"]`);
    await expect(etfRow).toContainText("35,400");
    await expect(etfRow).toContainText("+1.14%");
    await expect.poll(() => registeredSymbols(kiwoom).has(ETF)).toBe(true);

    keepDirectWsClosed(kiwoom);
    await expect.poll(() => hubStreams(hub).includes(`quote|combined|${CODE}`)).toBe(true);

    for (const venue of ["통합", "KRX", "NXT"] as const) {
      if (venue !== "통합") await pickDesktopVenue(page, venue);
      await expect(etfRow).toContainText("35,400");
      await expect(etfRow).toContainText("+1.14%");
      await expect(etfRow.getByTestId("not-realtime-badge")).toHaveCount(0);
      await expect(etfRow.locator(".bg-warning")).toHaveCount(0);
      await expect(etfRow.locator('[data-cell="price"] > span')).toHaveClass(/text-text-price/);
      await expect(etfRow.locator('[data-cell="price"] > span')).not.toHaveClass(/text-text-2/);
      await expect(etfRow.locator('[data-cell="changeRate"]')).toHaveAttribute("data-direction", "up");
      await expect(etfRow.locator('[data-cell="changeRate"]')).toHaveClass(/text-up/);
    }
  });

  test("같은 ETF로 10호가창·호가주문창·체결창을 함께 열어도 창 아래에 실시간 자리 부족 문구가 없다", async ({ page, context, scenario, kiwoom, hub }) => {
    hub.rejects.set(ETF, "not_collected");
    kiwoom.accounts[KEY_ONE.appKey] = ACCOUNT_NUMBER;
    kiwoom.apiAnswer = (request) => {
      if (request.apiId === "kt00018") return { body: BALANCE_PAGE };
      if (request.apiId === "ka10075") return { body: OPEN_PAGE([]) };
      if (request.apiId === "kt00011") return { body: BUYING_POWER };
      if (request.apiId === "kt00001") return { body: FUNDS };
      if (request.apiId === "kt00007") return { body: NO_FILLS };
      return undefined;
    };
    await showDirectMeta(context);
    setupEtfScenario(scenario, {
      windows: [
        { id: "cell-0", link: null, kind: "chart", symbol: ETF, venue: "combined", period: "D", chartSettings: CHART_SETTINGS },
        { id: "book", link: null, kind: "book", symbol: ETF },
        { id: "order", link: null, kind: "order", venue: "combined", symbol: ETF },
        { id: "trades", link: null, kind: "trades", symbol: ETF },
      ],
      placement: {
        v: 1,
        dock: {
          root: {
            kind: "split",
            dir: "row",
            ratio: 0.25,
            first: { kind: "group", id: "g-chart", tabs: ["cell-0"], active: "cell-0" },
            second: {
              kind: "split",
              dir: "row",
              ratio: 0.33,
              first: { kind: "group", id: "g-book", tabs: ["book"], active: "book" },
              second: {
                kind: "split",
                dir: "row",
                ratio: 0.54,
                first: { kind: "group", id: "g-order", tabs: ["order"], active: "order" },
                second: { kind: "group", id: "g-trades", tabs: ["trades"], active: "trades" },
              },
            },
          },
          floats: [],
        },
        canvas: null,
      },
    });
    await openDirect(page);

    const bookWin = page.getByTestId("book-window");
    const orderWin = page.getByTestId("order-window");
    const tradesWin = page.getByTestId("trades-window");
    await expect(bookWin).toBeVisible();
    await expect(orderWin).toBeVisible();
    await expect(tradesWin).toBeVisible();
    await expect.poll(() => registeredSymbols(kiwoom).has(ETF)).toBe(true);

    keepDirectWsClosed(kiwoom);
    await expect.poll(() => hub.messages().some((m) => m.type === "subscribe" && m.channel === "book" && m.symbol === ETF)).toBe(true);
    await expect.poll(() => hub.messages().some((m) => m.type === "subscribe" && m.channel === "trades" && m.symbol === ETF)).toBe(true);

    for (const win of [bookWin, orderWin, tradesWin]) {
      await expect(win.getByTestId("feed-rejected")).toHaveCount(0);
      await expect(win.getByTestId("feed-down")).toHaveCount(0);
      await expect(win).not.toContainText("실시간 자리가 부족해");
    }
    await expect(cell(page)).not.toContainText("실시간 한도 초과");

    await pickDesktopVenue(page, "KRX");
    for (const win of [bookWin, orderWin, tradesWin]) {
      await expect(win.getByTestId("feed-rejected")).toHaveCount(0);
      await expect(win.getByTestId("feed-down")).toHaveCount(0);
      await expect(win).not.toContainText("실시간 자리가 부족해");
    }
    await expect(cell(page)).not.toContainText("실시간 한도 초과");
  });

  test("장 마감 뒤 ETF 호가창을 새로 열어도 그날 마감 호가의 가격과 잔량과 마감 표시를 보인다", async ({ page, context, scenario, kiwoom, hub }) => {
    hub.rejects.set(ETF, "not_collected");
    await showDirectMeta(context);
    setupEtfScenario(scenario, {
      windows: [
        { id: "cell-0", link: null, kind: "chart", symbol: ETF, venue: "combined", period: "D", chartSettings: CHART_SETTINGS },
        { id: "book", link: null, kind: "book", symbol: ETF },
      ],
    });
    await openDirect(page);
    await activateWindow(page, /^10호가/);
    const bookWin = page.getByTestId("book-window");
    await expect(bookWin).toBeVisible();
    await expect.poll(() => registeredSymbols(kiwoom).has(ETF)).toBe(true);

    keepDirectWsClosed(kiwoom);
    await expect.poll(() => hub.messages().some((m) => m.type === "subscribe" && m.channel === "book" && m.symbol === ETF)).toBe(true);

    await expectClosingBook(bookWin);
  });
});

test.describe("장중 열어 둔 ETF 호가창의 마감 전환", () => {
  test.use({ clockStart: todayStamp("152957") });

  test("열어 둔 ETF 호가창은 15:30 뒤 잔량 0 호가와 직결 끊김이 와도 마감 호가의 가격과 잔량을 유지하고, 같은 날 새로 연 호가창도 이를 보인다", async ({ page, context, scenario, kiwoom, hub }) => {
    hub.rejects.set(ETF, "not_collected");
    await showDirectMeta(context);
    setupEtfScenario(scenario, {
      windows: [
        { id: "cell-0", link: null, kind: "chart", symbol: ETF, venue: "combined", period: "D", chartSettings: CHART_SETTINGS },
        { id: "book", link: null, kind: "book", symbol: ETF },
      ],
      orderBook: () => EMPTY_BOOK,
    });
    await openDirect(page);
    await activateWindow(page, /^10호가/);
    const bookWin = page.getByTestId("book-window");
    await expect(bookWin).toBeVisible();
    await expect.poll(() => registeredSymbols(kiwoom).has(ETF)).toBe(true);

    sendTo(
      kiwoom,
      KEY_ONE.appKey,
      etfBookFrame(
        ETF,
        "15:29:58",
        [
          { price: 35_405, qty: 500 },
          { price: 35_410, qty: 400 },
        ],
        [
          { price: 35_400, qty: 600 },
          { price: 35_395, qty: 300 },
        ],
      ),
    );
    await expectClosingBook(bookWin, { expectNote: false });

    await expect(bookWin.getByTestId("closing-book")).toHaveText("15:30 마감 호가");

    sendTo(
      kiwoom,
      KEY_ONE.appKey,
      etfBookFrame(
        ETF,
        "15:30:02",
        [
          { price: 35_405, qty: 0 },
          { price: 35_410, qty: 0 },
        ],
        [
          { price: 35_400, qty: 0 },
          { price: 35_395, qty: 0 },
        ],
      ),
    );
    keepDirectWsClosed(kiwoom);
    await expect.poll(() => hub.messages().some((m) => m.type === "subscribe" && m.channel === "book" && m.symbol === ETF)).toBe(true);

    await expectClosingBook(bookWin);

    await page.reload();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await activateWindow(page, /^10호가/);
    const reopened = canvasWindow(page, "book");
    await expectClosingBook(reopened);
  });
});
