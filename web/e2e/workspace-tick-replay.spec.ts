import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BookReplayMeta } from "../src/api/generated/BookReplayMeta";
import type { BrokerDay } from "../src/api/generated/BrokerDay";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { OrderBook } from "../src/api/generated/OrderBook";
import type { ProgramSeriesPage } from "../src/api/generated/ProgramSeriesPage";
import { toChartTime } from "../src/lib/time";
import { encodeHogaSpan } from "../src/replay/hogaDecode";
import { installChartProbe } from "./chart-probe";
import { chartReplayBar, chartReplayToggle } from "./book-replay-seed";
import { installFrameProbe } from "./frame-probe";
import { daySummaryOf } from "./fixtures/scenario";
import { cell, DEFAULT_LAYOUT_ID, expect, fixedWait, pickDesktopVenue, pollSaved, type Scenario } from "./harness";
import { chartHead } from "./chart-head";
import { cellAt, FUNDAMENTAL_FIGURES, openOrder, orderConnected, ordersOn, pinQuote, test, tradingApi } from "./order-window";

test.use({ clockStart: "20261126140000", viewport: { width: 1600, height: 960 } });

const CODE = "005930";
const ALT_CODE = "000660";
const DATE = "20261125";
const ARCHIVE_DATE = "20261124";

const MIDNIGHT = Date.parse("2026-11-25T00:00:00+09:00") / 1000;
const ARCHIVE_MIDNIGHT = Date.parse("2026-11-24T00:00:00+09:00") / 1000;
const UNCOLLECTED_MIDNIGHT = Date.parse("2026-11-23T00:00:00+09:00") / 1000;
const M540 = 540 * 60_000;
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: 25 };

const at = (midnight: number, hour: number, minute: number, second = 0) =>
  midnight + hour * 3600 + minute * 60 + second;

const BARS_1M: Bar[] = [
  { t: at(UNCOLLECTED_MIDNIGHT, 9, 0), o: 69_000, h: 69_200, l: 68_900, c: 69_100, v: 500 },
  { t: at(ARCHIVE_MIDNIGHT, 9, 0), o: 70_000, h: 70_300, l: 69_900, c: 70_200, v: 600 },
  { t: at(ARCHIVE_MIDNIGHT, 9, 1), o: 70_200, h: 70_400, l: 70_100, c: 70_300, v: 400 },
  { t: at(MIDNIGHT, 9, 0), o: 71_000, h: 71_200, l: 70_900, c: 71_100, v: 900 },
  { t: at(MIDNIGHT, 9, 1), o: 71_100, h: 71_400, l: 71_000, c: 71_300, v: 550 },
  { t: at(MIDNIGHT, 9, 2), o: 71_300, h: 71_500, l: 71_200, c: 71_400, v: 450 },
  { t: at(MIDNIGHT, 9, 3), o: 71_400, h: 71_600, l: 71_300, c: 71_500, v: 500 },
  { t: at(MIDNIGHT, 9, 4), o: 71_500, h: 71_700, l: 71_400, c: 71_600, v: 500 },
  { t: at(MIDNIGHT, 9, 5), o: 71_600, h: 71_800, l: 71_500, c: 71_700, v: 600 },
];

const DAILY_BARS: Bar[] = [
  { t: at(ARCHIVE_MIDNIGHT, 9, 0), o: 70_000, h: 70_500, l: 69_800, c: 70_000, v: 500_000 },
  { t: at(MIDNIGHT, 9, 0), o: 71_000, h: 72_000, l: 70_800, c: 71_500, v: 600_000 },
];

const REPLAY_META_TICK: BookReplayMeta = {
  symbol: CODE,
  date: DATE,
  coverage: "collected",
  resolution: "tick",
  spanMinutes: 5,
  previousClose: 70_000,
  covered: [[540, 545]],
  gapsMs: [],
  spans: [{ startMinute: 540, bookRows: 4, tradeRows: 4, programRows: 2 }],
  minutes: [
    {
      minute: 540,
      open: 71_000,
      high: 71_200,
      low: 71_000,
      close: 71_200,
      volume: 900,
      cumVol: 900,
      cumVal: 71_000 * 100 + 71_200 * 800,
      cumBuyQty: 900,
      cumSellQty: 0,
      dayOpen: 71_000,
      dayHigh: 71_200,
      dayLow: 71_000,
      totalAsk: 7_600,
      totalBid: 4_200,
      programNetQty: 1_200,
      programNetAmtMillion: 85,
      singlePrice: false,
    },
    {
      minute: 541,
      open: 71_200,
      high: 71_400,
      low: 71_100,
      close: 71_300,
      volume: 550,
      cumVol: 1_450,
      cumVal: 71_000 * 100 + 71_200 * 800 + 71_300 * 550,
      cumBuyQty: 1_200,
      cumSellQty: 250,
      dayOpen: 71_000,
      dayHigh: 71_400,
      dayLow: 71_000,
      totalAsk: 7_800,
      totalBid: 4_700,
      programNetQty: 2_600,
      programNetAmtMillion: 185,
      singlePrice: false,
    },
    {
      minute: 542,
      open: 71_300,
      high: 71_500,
      low: 71_200,
      close: 71_400,
      volume: 450,
      cumVol: 1_900,
      cumVal: 71_000 * 100 + 71_200 * 800 + 71_300 * 550 + 71_400 * 450,
      cumBuyQty: 1_650,
      cumSellQty: 250,
      dayOpen: 71_000,
      dayHigh: 71_500,
      dayLow: 71_000,
      totalAsk: 7_900,
      totalBid: 4_800,
      programNetQty: 2_600,
      programNetAmtMillion: 185,
      singlePrice: false,
    },
    {
      minute: 543,
      open: 71_400,
      high: 71_600,
      low: 71_300,
      close: 71_500,
      volume: 500,
      cumVol: 2_400,
      cumVal: 71_000 * 100 + 71_200 * 800 + 71_300 * 550 + 71_400 * 450 + 71_500 * 500,
      cumBuyQty: 2_150,
      cumSellQty: 250,
      dayOpen: 71_000,
      dayHigh: 71_600,
      dayLow: 71_000,
      totalAsk: 8_000,
      totalBid: 5_000,
      programNetQty: 2_600,
      programNetAmtMillion: 185,
      singlePrice: false,
    },
    {
      minute: 544,
      open: 71_500,
      high: 71_700,
      low: 71_400,
      close: 71_600,
      volume: 500,
      cumVol: 2_900,
      cumVal: 71_000 * 100 + 71_200 * 800 + 71_300 * 550 + 71_400 * 450 + 71_500 * 500 + 71_600 * 500,
      cumBuyQty: 2_650,
      cumSellQty: 250,
      dayOpen: 71_000,
      dayHigh: 71_700,
      dayLow: 71_000,
      totalAsk: 8_100,
      totalBid: 5_100,
      programNetQty: 2_600,
      programNetAmtMillion: 185,
      singlePrice: false,
    },
  ],
};

const SPAN_540_BYTES = new Uint8Array(
  encodeHogaSpan({
    date: 20261125,
    startMinute: 540,
    lengthMinutes: 5,
    symbol: `${CODE}_AL`,
    streams: [
      {
        kind: "book",
        columns: {
          recv_ms: [M540, M540 + 40_000, M540 + 80_000, M540 + 125_000],
          t_s: [32_400, 32_440, 32_480, 32_525],
          ask_px1: [71_100, 71_200, 71_300, 71_400],
          ask_px2: [71_200, 71_300, 71_400, 71_500],
          ask_px3: [71_300, 71_400, 71_500, 71_600],
          ask_px4: [71_400, 71_500, 71_600, 71_700],
          bid_px1: [71_000, 71_100, 71_200, 71_300],
          bid_px2: [70_900, 71_000, 71_100, 71_200],
          bid_px3: [70_800, 70_900, 71_000, 71_100],
          bid_px4: [70_700, 70_800, 70_900, 71_000],
          ask_qty1: [1_000, 1_500, 1_400, 1_200],
          ask_qty2: [1_200, 900, 1_000, 1_100],
          ask_qty3: [900, 900, 900, 900],
          ask_qty4: [4_500, 4_500, 4_500, 4_500],
          bid_qty1: [1_400, 1_900, 1_800, 1_700],
          bid_qty2: [1_100, 1_100, 1_100, 1_100],
          bid_qty3: [800, 800, 800, 800],
          bid_qty4: [900, 900, 900, 900],
          ask_total: [7_600, 7_800, 7_900, 8_100],
          bid_total: [4_200, 4_700, 4_800, 5_100],
        },
      },
      {
        kind: "trades",
        columns: {
          recv_ms: [M540 + 15_000, M540 + 45_000, M540 + 85_000, M540 + 130_000],
          t_s: [32_415, 32_445, 32_485, 32_530],
          price: [71_000, 71_200, 71_300, 71_400],
          qty: [100, 800, -250, 300],
          venue: [1, 1, 2, 1],
        },
      },
      {
        kind: "program",
        columns: {
          recv_ms: [M540, M540 + 75_000],
          t_s: [32_400, 32_475],
          sell_qty: [300, 400],
          sell_amt: [35, 45],
          buy_qty: [1_500, 3_000],
          buy_amt: [120, 230],
        },
      },
    ],
  }),
);

const ARCHIVE_META: BookReplayMeta = {
  ...REPLAY_META_TICK,
  date: ARCHIVE_DATE,
  previousClose: 69_100,
  venueScope: "krx_archive",
  spans: [{ startMinute: 540, bookRows: 2, tradeRows: 2, programRows: 0 }],
  minutes: REPLAY_META_TICK.minutes.slice(0, 2),
};

const ARCHIVE_SPAN_BYTES = new Uint8Array(
  encodeHogaSpan({
    date: 20261124,
    startMinute: 540,
    lengthMinutes: 5,
    symbol: `${CODE}_KRX`,
    streams: [
      {
        kind: "book",
        columns: {
          recv_ms: [M540, M540 + 30_000],
          t_s: [32_400, 32_430],
          ask_px1: [70_200, 70_300],
          ask_px2: [70_300, 70_400],
          ask_px3: [70_400, 70_500],
          ask_px4: [70_500, 70_600],
          bid_px1: [70_100, 70_200],
          bid_px2: [70_000, 70_100],
          bid_px3: [69_900, 70_000],
          bid_px4: [69_800, 69_900],
          ask_qty1: [500, 600],
          ask_qty2: [500, 600],
          ask_qty3: [500, 600],
          ask_qty4: [500, 600],
          bid_qty1: [700, 800],
          bid_qty2: [700, 800],
          bid_qty3: [700, 800],
          bid_qty4: [700, 800],
          ask_total: [2_000, 2_400],
          bid_total: [2_800, 3_200],
        },
      },
      {
        kind: "trades",
        columns: {
          recv_ms: [M540 + 15_000, M540 + 35_000],
          t_s: [32_415, 32_435],
          price: [70_200, 70_300],
          qty: [200, 350],
          venue: [1, 1],
        },
      },
    ],
  }),
);

const BROKER_DAY: BrokerDay = {
  symbol: CODE,
  date: DATE,
  source: "store",
  coverage: "collected",
  snapshots: [
    {
      t: at(MIDNIGHT, 9, 0, 10),
      sells: [{ code: "002", name: "NH투자", qty: 1_200, qtyChange: 1_200 }],
      buys: [{ code: "036", name: "모건스탠리", qty: 2_400, qtyChange: 2_400 }],
    },
    {
      t: at(MIDNIGHT, 9, 1, 20),
      sells: [{ code: "002", name: "NH투자", qty: 1_800, qtyChange: 600 }],
      buys: [{ code: "036", name: "모건스탠리", qty: 3_500, qtyChange: 1_100 }],
    },
  ],
  gaps: [],
  live: false,
  cursor: "s:1",
  reset: true,
};

const ARCHIVE_BROKER_DAY: BrokerDay = {
  ...BROKER_DAY,
  date: ARCHIVE_DATE,
  venueScope: "krx_archive",
  snapshots: [
    {
      t: at(ARCHIVE_MIDNIGHT, 9, 0, 10),
      sells: [{ code: "002", name: "NH투자", qty: 900, qtyChange: 900 }],
      buys: [{ code: "036", name: "모건스탠리", qty: 1_500, qtyChange: 1_500 }],
    },
  ],
};

const PROGRAM_PAGE: ProgramSeriesPage = {
  symbol: CODE,
  period: "1m",
  state: "ready",
  points: [
    { t: at(MIDNIGHT, 9, 0), netBuyQty: 1_200, netBuyAmountMillionWon: 85, buyAmountMillionWon: 120, sellAmountMillionWon: 35, programSharePct: 12 },
    { t: at(MIDNIGHT, 9, 1), netBuyQty: 2_600, netBuyAmountMillionWon: 185, buyAmountMillionWon: 230, sellAmountMillionWon: 45, programSharePct: 15 },
  ],
};

function liveOrderBook(code: string, ask1: number): OrderBook {
  return {
    symbol: code,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: ask1 + i * 100, quantity: 10 + i })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: ask1 - 100 - i * 100, quantity: 20 + i })),
    totalAskQuantity: 9_000,
    totalBidQuantity: 8_000,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
}

function seedSixWindowLayout(scenario: Scenario, chartSettings: object = SETTINGS) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings },
    { id: "book-0", link: "a", kind: "book" },
    { id: "order-0", link: "a", kind: "order", venue: "krx" },
    { id: "trades-0", link: "a", kind: "trades", figure: "cumulative" },
    { id: "program-0", link: "a", kind: "program" },
    { id: "brokers-0", link: "a", kind: "brokers" },
  ];
  const root = {
    kind: "split",
    dir: "column",
    ratio: 0.56,
    first: {
      kind: "split",
      dir: "row",
      ratio: 0.42,
      first: { kind: "group", id: "g-chart", tabs: ["cell-0"], active: "cell-0" },
      second: {
        kind: "split",
        dir: "row",
        ratio: 0.48,
        first: { kind: "group", id: "g-book", tabs: ["book-0"], active: "book-0" },
        second: { kind: "group", id: "g-order", tabs: ["order-0"], active: "order-0" },
      },
    },
    second: {
      kind: "split",
      dir: "row",
      ratio: 0.34,
      first: { kind: "group", id: "g-trades", tabs: ["trades-0"], active: "trades-0" },
      second: {
        kind: "split",
        dir: "row",
        ratio: 0.48,
        first: { kind: "group", id: "g-program", tabs: ["program-0"], active: "program-0" },
        second: { kind: "group", id: "g-brokers", tabs: ["brokers-0"], active: "brokers-0" },
      },
    },
  };
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: { v: 1, dock: { root, floats: [] }, canvas: null },
    revision: layout.revision + 1,
  });
}

interface TickReplayMarketOverrides {
  readonly meta?: BookReplayMeta;
  readonly archiveMeta?: BookReplayMeta;
  readonly spanStart?: number;
  readonly spanBytes?: Uint8Array;
  readonly bars1m?: readonly Bar[];
  readonly nextBefore?: number | null;
  readonly olderPage?: { readonly bars: readonly Bar[]; readonly nextBefore: number | null };
  readonly jumpPage?: { readonly date: string; readonly bars: readonly Bar[]; readonly nextBefore: number | null };
}

function seedTickReplayMarket(scenario: Scenario, overrides: TickReplayMarketOverrides = {}) {
  const dayMeta = overrides.meta ?? REPLAY_META_TICK;
  const archiveMeta = overrides.archiveMeta ?? ARCHIVE_META;
  const daySpanStart = overrides.spanStart ?? 540;
  const daySpanBytes = overrides.spanBytes ?? SPAN_540_BYTES;
  const initialBars = overrides.bars1m ?? BARS_1M;
  const initialNextBefore = overrides.nextBefore !== undefined ? overrides.nextBefore : at(UNCOLLECTED_MIDNIGHT, 8, 55);
  ordersOn(scenario);
  const api = tradingApi(scenario, [openOrder("0000001", "buy", 71_000, 10)]);
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  scenario.reply(`/api/symbols/${CODE}/book-replay/days`, {
    body: { symbol: CODE, days: [ARCHIVE_DATE, DATE], archiveDays: [ARCHIVE_DATE] },
  });
  scenario.reply(`/api/symbols/${ALT_CODE}/book-replay/days`, {
    body: { symbol: ALT_CODE, days: [] },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay`, {
    body: {
      symbol: CODE,
      date: DATE,
      coverage: "collected",
      previousClose: 70_000,
      covered: dayMeta.covered,
      books: [],
      trades: [],
    },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay/trades-day`, {
    body: {
      symbol: CODE,
      date: DATE,
      coverage: "collected",
      previousClose: 70_000,
      nxtEnabled: true,
      gaps: [],
      trades: [],
    },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay/program`, {
    body: {
      symbol: CODE,
      date: DATE,
      coverage: "collected",
      previousClose: 70_000,
      gaps: [],
      rows: [],
    },
  });
  scenario.reply(
    (url) => url.pathname === `/api/symbols/${CODE}/book-replay/meta` && url.searchParams.get("date") === DATE,
    { body: dayMeta },
  );
  scenario.reply(
    (url) => url.pathname === `/api/symbols/${CODE}/book-replay/meta` && url.searchParams.get("date") === ARCHIVE_DATE,
    { body: archiveMeta },
  );
  scenario.reply(
    (url) =>
      url.pathname === `/api/symbols/${CODE}/book-replay/span`
      && url.searchParams.get("date") === DATE
      && url.searchParams.get("startMinute") === String(daySpanStart),
    { body: daySpanBytes },
  );
  scenario.reply(
    (url) =>
      url.pathname === `/api/symbols/${CODE}/book-replay/span`
      && url.searchParams.get("date") === ARCHIVE_DATE
      && url.searchParams.get("startMinute") === "540",
    { body: ARCHIVE_SPAN_BYTES },
  );
  scenario.reply((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "D", {
    body: { symbol: CODE, venue: "combined", period: "D", bars: DAILY_BARS, current: null, nextBefore: null, seq: null },
  });
  scenario.reply(
    (url) =>
      url.pathname === "/api/bars"
      && url.searchParams.get("symbol") === CODE
      && url.searchParams.get("period") !== "D"
      && !url.searchParams.has("before"),
    { body: { symbol: CODE, venue: "combined", period: "1m", bars: initialBars, current: null, nextBefore: initialNextBefore, seq: null } },
  );
  scenario.reply(
    (url) =>
      url.pathname === "/api/bars"
      && url.searchParams.get("symbol") === CODE
      && url.searchParams.get("period") !== "D"
      && url.searchParams.has("before"),
    {
      body: {
        symbol: CODE,
        venue: "combined",
        period: "1m",
        bars: overrides.olderPage?.bars ?? [],
        current: null,
        nextBefore: overrides.olderPage ? overrides.olderPage.nextBefore : initialNextBefore,
        seq: null,
      },
    },
  );
  scenario.reply(
    (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === ALT_CODE,
    {
      body: {
        symbol: ALT_CODE,
        venue: "combined",
        period: "1m",
        bars: [{ t: at(MIDNIGHT, 9, 0), o: 190_000, h: 191_000, l: 189_500, c: 190_500, v: 400 }],
        current: null,
        nextBefore: null,
        seq: null,
      },
    },
  );
  scenario.on((url) => url.pathname === "/api/bars/jump", (request) => {
    const reqDate = new URL(request.url()).searchParams.get("date");
    if (overrides.jumpPage && reqDate === overrides.jumpPage.date) {
      return {
        body: {
          symbol: CODE,
          venue: "combined",
          period: "1m",
          date: overrides.jumpPage.date,
          bars: overrides.jumpPage.bars,
          nextBefore: overrides.jumpPage.nextBefore,
          unadjustedDays: 0,
        },
      };
    }
    return {
      body: { symbol: CODE, venue: "combined", period: "1m", date: "2026-11-25", bars: BARS_1M.slice(3), nextBefore: null, unadjustedDays: 0 },
    };
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/quote-totals`, {
    body: { symbol: CODE, period: "1m", venue: "combined", state: "ready", points: [] },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/program-series`, {
    body: PROGRAM_PAGE,
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, {
    body: { symbol: CODE, upperLimit: 95_000, lowerLimit: 50_000, ...FUNDAMENTAL_FIGURES },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${ALT_CODE}/fundamentals`, {
    body: { symbol: ALT_CODE, upperLimit: 247_000, lowerLimit: 133_000, ...FUNDAMENTAL_FIGURES },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: liveOrderBook(CODE, 80_000) });
  scenario.reply((url) => url.pathname === `/api/symbols/${ALT_CODE}/order-book`, { body: liveOrderBook(ALT_CODE, 190_500) });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, {
    body: {
      symbol: CODE,
      venue: "combined",
      trades: [{ time: "13:59:50", price: 79_900, quantity: 30, exchange: "krx" }],
      skippedRows: 0,
    },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${ALT_CODE}/trades`, {
    body: { symbol: ALT_CODE, venue: "combined", trades: [], skippedRows: 0 },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/program-trades`, {
    body: {
      symbol: CODE,
      date: "20261126",
      points: [{ time: "13:59:00", price: 79_900, buyQuantity: 9_000, sellQuantity: 1_000, netQuantity: 8_000, buyAmount: 0, sellAmount: 0, netAmount: 640_000_000_000 }],
      skippedRows: 0,
    },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${ALT_CODE}/program-trades`, {
    body: { symbol: ALT_CODE, date: "20261126", points: [], skippedRows: 0 },
  });
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/brokers`, (request) => {
    const date = new URL(request.url()).searchParams.get("date");
    if (date === ARCHIVE_DATE) return { body: ARCHIVE_BROKER_DAY };
    if (date === DATE) return { body: BROKER_DAY };
    return { body: { symbol: CODE, date: date ?? "20261126", source: "none", snapshots: [], gaps: [], live: true, cursor: "", reset: true } };
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${ALT_CODE}/brokers`, {
    body: { symbol: ALT_CODE, date: "20261126", source: "none", snapshots: [], gaps: [], live: true, cursor: "", reset: true },
  });
  pinQuote(scenario, CODE, 79_900, 1_000);
  pinQuote(scenario, ALT_CODE, 190_500, 500);
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/day-summary`, () => {
    const quote = scenario.market.quote(CODE, "combined");
    return { body: quote ? daySummaryOf({ ...quote, price: 79_900, change: 1_000 }) : null };
  });
  scenario.on((url) => url.pathname === `/api/symbols/${ALT_CODE}/day-summary`, () => {
    const quote = scenario.market.quote(ALT_CODE, "combined");
    return { body: quote ? daySummaryOf({ ...quote, price: 190_500, change: 500 }) : null };
  });
  return api;
}

async function hoverBar(page: Page, unixTime: number) {
  const pos = await page.evaluate((t) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
    if (!probe) throw new Error("차트 프로브가 없습니다");
    const x = probe.chart.timeScale().timeToCoordinate(t);
    const box = probe.chart.chartElement().getBoundingClientRect();
    if (x === null || x < 0 || x > probe.chart.timeScale().width()) throw new Error("봉이 차트 화면 밖입니다");
    return { x: box.x + x, y: box.y + box.height * 0.5 };
  }, toChartTime(unixTime));
  await page.mouse.move(pos.x, pos.y);
  return pos;
}

async function hoverAfterLastBar(page: Page): Promise<void> {
  const pos = await page.evaluate(() => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
    if (!probe) throw new Error("차트 프로브가 없습니다");
    const box = probe.chart.chartElement().getBoundingClientRect();
    return { x: box.x + probe.chart.timeScale().width() - 24, y: box.y + box.height * 0.5 };
  });
  await page.mouse.move(pos.x, pos.y);
}

async function rightClickBar(page: Page, unixTime: number) {
  const pos = await hoverBar(page, unixTime);
  await page.mouse.click(pos.x, pos.y, { button: "right" });
  const menu = page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
  await expect(menu).toBeVisible();
  return menu;
}

const replayToggle = chartReplayToggle;
const chartHost = (page: Page) => cell(page).locator("[data-bar-count]");
const replayToolbar = chartReplayBar;
async function pauseTickReplay(page: Page) {
  const play = replayToolbar(page).getByTestId("tick-replay-play");
  await expect(play).toHaveAttribute("data-playing", "true");
  await page.keyboard.press("Space");
  await expect(play).toHaveAttribute("data-playing", "false");
}
const bookWin = (page: Page) => page.getByTestId("book-window");
const orderWin = (page: Page) => page.getByTestId("order-window");
const tradesWin = (page: Page) => page.getByTestId("trades-window");
const programWin = (page: Page) => page.getByTestId("program-window");
const brokersWin = (page: Page) => page.getByTestId("brokers-window");

test.beforeEach(async ({ page }) => {
  await page.addInitScript(installChartProbe);
});

test("분봉 차트 우클릭 메뉴는 수집일에 틱 복기 2항목을 맨 앞에 활성으로, 미수집일에는 비활성 사유와 함께 보인다", async ({ page, scenario }) => {
  seedSixWindowLayout(scenario);
  seedTickReplayMarket(scenario);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const collectedMenu = await rightClickBar(page, at(MIDNIGHT, 9, 2));
  const collectedItems = collectedMenu.getByRole("menuitem");
  await expect(collectedItems.nth(2)).toContainText("이 날로 과거 보기");
  await expect(collectedItems.nth(3)).toContainText("이 시각부터 틱 복기");
  await expect(collectedItems.nth(3)).toContainText("09:02");
  await expect(collectedItems.nth(3)).toBeEnabled();
  await expect(collectedItems.nth(4)).toContainText("이 날 처음부터 틱 복기");
  await expect(collectedItems.nth(4)).toContainText("11-25");
  await expect(collectedItems.nth(4)).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(collectedMenu).toBeHidden();

  const uncollectedMenu = await rightClickBar(page, at(UNCOLLECTED_MIDNIGHT, 9, 0));
  const uncollectedItems = uncollectedMenu.getByRole("menuitem");
  await expect(uncollectedItems.nth(2)).toContainText("이 날로 과거 보기");
  await expect(uncollectedItems.nth(3)).toContainText("이 시각부터 틱 복기");
  await expect(uncollectedItems.nth(3)).toBeDisabled();
  await expect(uncollectedItems.nth(3)).toContainText("데이터 없음");
  await expect(uncollectedItems.nth(4)).toContainText("이 날 처음부터 틱 복기");
  await expect(uncollectedItems.nth(4)).toBeDisabled();
  await expect(uncollectedItems.nth(4)).toContainText("데이터 없음");
});

test("틱 복기 재생은 상단 툴바·분봉 자라남·5개 연동창·주문 잠금·분봉 주기 전환을 동기화하고 차트 하단을 가리지 않는다", async ({ page, scenario }) => {
  seedSixWindowLayout(scenario);
  const api = seedTickReplayMarket(scenario);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(bookWin(page)).toBeVisible();
  await orderConnected(page);
  await expect(tradesWin(page)).toBeVisible();
  await expect(programWin(page)).toBeVisible();
  await expect(brokersWin(page)).toBeVisible();

  await replayToggle(page).click();
  await expect(replayToolbar(page)).toBeVisible();
  await expect(replayToolbar(page)).toHaveAttribute("data-mode", "explore");

  const chartBoxBefore = (await cell(page).boundingBox())!;
  const bookBoxBefore = (await bookWin(page).boundingBox())!;

  const menu = await rightClickBar(page, at(MIDNIGHT, 9, 2));
  await menu.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();

  await expect(replayToolbar(page)).toBeVisible();
  await expect(replayToolbar(page)).toHaveAttribute("data-mode", "tick");
  await expect(replayToggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");

  const chartBoxAfter = (await cell(page).boundingBox())!;
  const bookBoxAfter = (await bookWin(page).boundingBox())!;
  expect(Math.abs(chartBoxAfter.x - chartBoxBefore.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(chartBoxAfter.y - chartBoxBefore.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(chartBoxAfter.width - chartBoxBefore.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(chartBoxAfter.height - chartBoxBefore.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(bookBoxAfter.width - bookBoxBefore.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(bookBoxAfter.height - bookBoxBefore.height)).toBeLessThanOrEqual(1);

  const bottomHit = await cell(page).evaluate((section) => {
    const r = section.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.bottom - 20);
    return {
      tag: hit?.tagName.toLowerCase() ?? null,
      insideCell: hit !== null && section.contains(hit),
      insideReplay: hit instanceof Element && hit.closest(".chart-replay-bar") !== null,
    };
  });
  expect(bottomHit).toEqual({ tag: "canvas", insideCell: true, insideReplay: false });

  await pauseTickReplay(page);

  await expect(bookWin(page)).toHaveAttribute("data-replay", "past");
  await expect(bookWin(page).getByTestId("book-total-ask")).toHaveText("7,600");
  await expect(orderWin(page)).toHaveAttribute("data-replay", "past");
  await expect(orderWin(page)).toHaveAttribute("data-replay-locked", "");
  await expect(programWin(page)).toHaveAttribute("data-replay", "past");
  await expect(programWin(page).getByTestId("program-net-qty")).toHaveText("+1,200");
  await expect(brokersWin(page)).toHaveAttribute("data-replay", "past");

  await cellAt(page, "buy", 71_000).dblclick();
  expect(api.writes).toEqual([]);

  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "9");
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "3");
  await expect(chartHost(page)).toHaveAttribute("data-dimmed-bar-count", "6");

  await replayToolbar(page).getByTestId("tick-replay-step-next").click();
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText("11/25 09:00:15");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "9");
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "4");
  await expect(chartHost(page)).toHaveAttribute("data-dimmed-bar-count", "5");
  await expect(chartHost(page)).toHaveAttribute("data-forming-close", "71000");
  await expect(chartHost(page)).toHaveAttribute("data-forming-volume", "100");
  await expect(chartHost(page)).toHaveAttribute("data-forming-full-close", "71200");
  await expect(chartHost(page)).toHaveAttribute("data-forming-full-volume", "900");
  await expect(tradesWin(page)).toHaveAttribute("data-replay", "past");
  await expect(tradesWin(page).getByTestId("trade-row")).toHaveCount(1);
  await expect(tradesWin(page).getByTestId("trade-cumulative")).toHaveText("100");

  await page.keyboard.press("ArrowRight");
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText("11/25 09:00:40");
  await expect(bookWin(page).getByTestId("book-total-ask")).toHaveText("7,800");

  await replayToolbar(page).getByTestId("tick-replay-step-next").click();
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText("11/25 09:00:45");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "9");
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "4");
  await expect(chartHost(page)).toHaveAttribute("data-forming-close", "71200");
  await expect(chartHost(page)).toHaveAttribute("data-forming-high", "71200");
  await expect(chartHost(page)).toHaveAttribute("data-forming-volume", "900");
  await expect(chartHost(page)).toHaveAttribute("data-forming-full-close", "71200");
  await expect(chartHost(page)).toHaveAttribute("data-forming-full-volume", "900");
  await expect(tradesWin(page).getByTestId("trade-row")).toHaveCount(2);
  await expect(tradesWin(page).getByTestId("trade-cumulative")).toHaveText("900");

  await replayToolbar(page).getByTestId("tick-replay-step-next").click();
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText("11/25 09:01:20");
  await expect(programWin(page).getByTestId("program-net-qty")).toHaveText("+2,600");
  await expect(page.getByTestId("brokers-time")).toHaveText("09:01");
  const morganCard = brokersWin(page).getByTestId("broker-card").and(page.locator('[data-broker="모건스탠리"]'));
  await expect(morganCard.getByTestId("broker-cumulative")).toHaveText("+3,500");

  await replayToolbar(page).getByTestId("tick-replay-step-next").click();
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText("11/25 09:01:25");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "9");
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "5");
  await expect(chartHost(page)).toHaveAttribute("data-forming-close", "71300");

  const speedTrigger = replayToolbar(page).getByTestId("tick-replay-speed-trigger");
  const speedValue = replayToolbar(page).getByTestId("tick-replay-speed-value");
  await expect(speedValue).toHaveText("1x");
  await speedTrigger.click();
  const settingsPopover = page.getByTestId("tick-replay-settings-popover");
  await expect(settingsPopover).toBeVisible();
  await settingsPopover.getByRole("button", { name: "20x", exact: true }).click();
  await expect(speedValue).toHaveText("20x");

  await settingsPopover.getByTestId("tick-replay-mode-switch").getByRole("radio", { name: "틱 기준", exact: true }).click();
  await expect(speedValue).toHaveText("5틱/s");
  await settingsPopover.getByRole("button", { name: "15틱/s", exact: true }).click();
  await expect(speedValue).toHaveText("15틱/s");
  await page.keyboard.press("Escape");
  await expect(settingsPopover).toHaveCount(0);

  const scrubberBox = (await replayToolbar(page).getByTestId("tick-replay-scrubber").boundingBox())!;
  await page.mouse.click(scrubberBox.x + scrubberBox.width * 0.005, scrubberBox.y + scrubberBox.height / 2);
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText(/^11\/25 09:0[1-4]:/);

  await replayToolbar(page).getByTestId("tick-replay-step-next").click();
  const clockBeforePeriodSwitch = (await replayToolbar(page).getByTestId("tick-replay-clock").textContent())!;
  await cell(page).click({ position: { x: 40, y: 40 } });
  await page.keyboard.press("Digit3");
  await expect(cell(page)).toHaveAttribute("aria-label", / 5분$/);
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText(clockBeforePeriodSwitch);
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "3");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "4");
  await expect(chartHost(page)).toHaveAttribute("data-forming-volume", "1450");

  await page.keyboard.press("Digit2");
  await expect(cell(page)).toHaveAttribute("aria-label", / 3분$/);
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText(clockBeforePeriodSwitch);
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "3");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "4");
});

test("아카이브 날짜에서 틱 복기를 시작하면 전일 종가가 맞을 때 1m·3m·30m 지난 날 봉과 과거 불러오기가 동작하고 날짜 구분선에 KRX 단독 이름표를 보인다", async ({ page, scenario }) => {
  const olderDayMidnight = Date.parse("2026-11-20T00:00:00+09:00") / 1000;
  const priorBars: Bar[] = Array.from({ length: 70 }, (_, idx) => ({
    t: at(UNCOLLECTED_MIDNIGHT, 9, idx),
    o: 69_000,
    h: 69_200,
    l: 68_900,
    c: idx === 69 ? 69_100 : 69_050,
    v: 300,
  }));
  const olderBars: Bar[] = Array.from({ length: 10 }, (_, idx) => ({
    t: at(olderDayMidnight, 14, idx),
    o: 68_000 + idx * 10,
    h: 68_100 + idx * 10,
    l: 67_900 + idx * 10,
    c: 68_050 + idx * 10,
    v: 150,
  }));
  let olderRequests = 0;

  seedSixWindowLayout(scenario);
  seedTickReplayMarket(scenario, {
    bars1m: [...priorBars, ...BARS_1M.slice(1)],
    nextBefore: at(UNCOLLECTED_MIDNIGHT, 9, 0),
    olderPage: { bars: olderBars, nextBefore: at(olderDayMidnight, 13, 59) },
  });
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname === "/api/bars" && url.searchParams.get("symbol") === CODE && url.searchParams.has("before")) {
      olderRequests += 1;
    }
  });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const menu = await rightClickBar(page, at(ARCHIVE_MIDNIGHT, 9, 0));
  await menu.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();

  await expect(replayToolbar(page)).toBeVisible();
  await expect(replayToolbar(page)).toHaveAttribute("data-mode", "tick");
  await expect(replayToolbar(page).getByTestId("tick-replay-archive-badge")).toHaveCount(0);
  await expect(bookWin(page).getByTestId("replay-archive-badge")).toHaveText("KRX 단독");
  await expect(cell(page).getByTestId("day-separator-archive-tag")).toHaveText("KRX 단독");
  await expect(cell(page).getByTestId("day-separator-archive-tag")).toHaveAttribute("data-archive-basis", "matched");

  await pauseTickReplay(page);

  await replayToolbar(page).getByTestId("tick-replay-step-next").click();
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText("11/24 09:00:15");
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "71");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "78");
  await expect(chartHost(page)).toHaveAttribute("data-forming-close", "70200");
  await expect(tradesWin(page).getByTestId("trade-row")).toHaveCount(1);
  await expect(cell(page).getByText("더 이전 봉이 없습니다")).toHaveCount(0);
  expect(olderRequests).toBe(0);

  await page.evaluate(() => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
    if (!probe) throw new Error("차트 프로브가 없습니다");
    probe.chart.timeScale().setVisibleLogicalRange({ from: -1, to: 18 });
  });
  await expect.poll(() => olderRequests).toBeGreaterThanOrEqual(1);
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "81");

  await cell(page).click({ position: { x: 40, y: 40 } });
  await page.keyboard.press("Digit2");
  await expect(cell(page)).toHaveAttribute("aria-label", / 3분$/);
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");
  await expect.poll(async () => Number(await chartHost(page).getAttribute("data-known-bar-count"))).toBeGreaterThan(1);

  await page.keyboard.press("Digit6");
  await expect(cell(page)).toHaveAttribute("aria-label", / 30분$/);
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");
  await expect.poll(async () => Number(await chartHost(page).getAttribute("data-known-bar-count"))).toBeGreaterThan(1);
});

test("실시간 복귀 버튼, Esc 키, 연동 그룹 종목 변경으로 틱 복기가 즉시 종료되고 실시간으로 돌아온다", async ({ page, scenario }) => {
  seedSixWindowLayout(scenario);
  seedTickReplayMarket(scenario);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "9");

  const menu1 = await rightClickBar(page, at(MIDNIGHT, 9, 0));
  await menu1.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();
  await expect(replayToolbar(page)).toBeVisible();
  await expect(replayToolbar(page)).toHaveAttribute("data-mode", "tick");
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");

  await replayToolbar(page).getByTestId("tick-replay-exit").click();
  await expect(replayToolbar(page)).toHaveCount(0);
  await expect(chartHost(page)).not.toHaveAttribute("data-tick-replay");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "9");
  await expect(bookWin(page)).not.toHaveAttribute("data-replay");
  await expect(orderWin(page)).not.toHaveAttribute("data-replay-locked");

  const menu2 = await rightClickBar(page, at(MIDNIGHT, 9, 2));
  await menu2.getByRole("menuitem", { name: /이 시각부터 틱 복기/ }).click();
  await expect(replayToolbar(page)).toBeVisible();
  await expect(replayToolbar(page)).toHaveAttribute("data-mode", "tick");
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toContainText("09:02:");

  await page.keyboard.press("Escape");
  await expect(replayToolbar(page)).toHaveCount(0);
  await expect(chartHost(page)).not.toHaveAttribute("data-tick-replay");
  await expect(bookWin(page)).not.toHaveAttribute("data-replay");

  const menu3 = await rightClickBar(page, at(MIDNIGHT, 9, 0));
  await menu3.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();
  await expect(replayToolbar(page)).toBeVisible();
  await expect(replayToolbar(page)).toHaveAttribute("data-mode", "tick");

  await page.keyboard.press("/");
  const dialog = page.getByRole("dialog", { name: "종목 검색" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill(ALT_CODE);
  const altOption = dialog.getByRole("option").filter({ hasText: ALT_CODE }).first();
  await altOption.click();
  await expect(dialog).toBeHidden();

  await expect(replayToolbar(page)).toHaveCount(0);
  await expect(chartHost(page)).not.toHaveAttribute("data-tick-replay");
  await expect(bookWin(page)).toHaveAttribute("data-symbol", ALT_CODE);
  await expect(bookWin(page)).not.toHaveAttribute("data-replay");
});

test("이 날 처음부터 틱 복기는 장전 첫 수집 틱(08:00~)에서 시작한다", async ({ page, scenario }) => {
  const m480 = 480 * 60_000;
  const nxtMeta: BookReplayMeta = {
    ...REPLAY_META_TICK,
    covered: [[480, 1199]],
    spans: [{ startMinute: 480, bookRows: 2, tradeRows: 1, programRows: 0 }],
    minutes: [
      {
        minute: 480,
        open: 70_500,
        high: 70_600,
        low: 70_500,
        close: 70_600,
        volume: 150,
        cumVol: 150,
        cumVal: 70_600 * 150,
        cumBuyQty: 150,
        cumSellQty: 0,
        dayOpen: 70_500,
        dayHigh: 70_600,
        dayLow: 70_500,
        totalAsk: 3_400,
        totalBid: 2_900,
        programNetQty: null,
        programNetAmtMillion: null,
        singlePrice: false,
      },
    ],
  };
  const nxtSpanBytes = new Uint8Array(
    encodeHogaSpan({
      date: 20261125,
      startMinute: 480,
      lengthMinutes: 5,
      symbol: `${CODE}_AL`,
      streams: [
        {
          kind: "book",
          columns: {
            recv_ms: [m480 + 5_000, m480 + 25_000],
            t_s: [28_805, 28_825],
            ask_px1: [70_600, 70_700],
            ask_px2: [70_700, 70_800],
            ask_px3: [70_800, 70_900],
            ask_px4: [70_900, 71_000],
            bid_px1: [70_500, 70_600],
            bid_px2: [70_400, 70_500],
            bid_px3: [70_300, 70_400],
            bid_px4: [70_200, 70_300],
            ask_qty1: [800, 900],
            ask_qty2: [800, 800],
            ask_qty3: [900, 900],
            ask_qty4: [900, 900],
            bid_qty1: [700, 800],
            bid_qty2: [700, 700],
            bid_qty3: [700, 700],
            bid_qty4: [800, 800],
            ask_total: [3_400, 3_500],
            bid_total: [2_900, 3_000],
          },
        },
        {
          kind: "trades",
          columns: {
            recv_ms: [m480 + 18_000],
            t_s: [28_818],
            price: [70_600],
            qty: [150],
            venue: [2],
          },
        },
      ],
    }),
  );

  seedSixWindowLayout(scenario);
  seedTickReplayMarket(scenario, { meta: nxtMeta, spanStart: 480, spanBytes: nxtSpanBytes });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const menu = await rightClickBar(page, at(MIDNIGHT, 9, 2));
  await menu.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();

  await expect(replayToolbar(page)).toBeVisible();
  await expect(replayToolbar(page)).toHaveAttribute("data-mode", "tick");
  await pauseTickReplay(page);

  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText(/^11\/25 08:00:0[5-9]$/);
  await expect(bookWin(page).getByTestId("book-total-ask")).toHaveText("3,400");

  await replayToolbar(page).getByTestId("tick-replay-step-next").click();
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText("11/25 08:00:18");

  await replayToolbar(page).getByTestId("tick-replay-step-next").click();
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText("11/25 08:00:25");
  await expect(bookWin(page).getByTestId("book-total-ask")).toHaveText("3,500");
});

test("틱 복기 재생 중에 과거로 스크롤해도 1년 이내 과거 분봉을 정상 불러오고 가짜 1년 안내를 띄우지 않는다", async ({ page, scenario }) => {
  const olderDayMidnight = Date.parse("2026-11-20T00:00:00+09:00") / 1000;
  const recentPriorBars: Bar[] = Array.from({ length: 70 }, (_, idx) => ({
    t: at(ARCHIVE_MIDNIGHT, 9, idx),
    o: 70_000 + idx * 10,
    h: 70_100 + idx * 10,
    l: 69_900 + idx * 10,
    c: 70_050 + idx * 10,
    v: 200,
  }));
  const olderBars: Bar[] = Array.from({ length: 15 }, (_, idx) => ({
    t: at(olderDayMidnight, 14, idx),
    o: 68_000 + idx * 10,
    h: 68_100 + idx * 10,
    l: 67_900 + idx * 10,
    c: 68_050 + idx * 10,
    v: 150,
  }));
  const initialBars = [...recentPriorBars, ...BARS_1M.slice(3)];
  let olderRequests = 0;

  seedSixWindowLayout(scenario);
  seedTickReplayMarket(scenario, {
    bars1m: initialBars,
    nextBefore: at(ARCHIVE_MIDNIGHT, 9, 0),
    olderPage: {
      bars: olderBars,
      nextBefore: at(olderDayMidnight, 13, 59),
    },
  });
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname === "/api/bars" && url.searchParams.get("symbol") === CODE && url.searchParams.has("before")) {
      olderRequests += 1;
    }
  });

  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const menu = await rightClickBar(page, at(MIDNIGHT, 9, 2));
  await menu.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();

  await expect(replayToolbar(page)).toBeVisible();
  await expect(replayToolbar(page)).toHaveAttribute("data-mode", "tick");
  await pauseTickReplay(page);
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "70");
  await expect(chartHost(page)).toHaveAttribute("data-dimmed-bar-count", "6");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "76");
  expect(olderRequests).toBe(0);

  await page.evaluate(() => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
    if (!probe) throw new Error("차트 프로브가 없습니다");
    probe.chart.timeScale().setVisibleLogicalRange({ from: -1, to: 18 });
  });

  await expect.poll(() => olderRequests).toBeGreaterThanOrEqual(1);
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "85");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "91");
  await expect(cell(page).getByText("더 이전 봉이 없습니다")).toHaveCount(0);
});

test("틱 복기 재생 중 이동평균선(MA)이 깜빡이거나 사라지지 않고 체결·분봉 경계마다 증분 갱신된다", async ({ page, scenario }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const settingsWithMa = {
    ...SETTINGS,
    v: 2,
    indicators: [
      { id: "ma3", spec: { kind: "ma", method: "sma", period: 3 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } },
    ],
  };

  await page.addInitScript(installFrameProbe);
  seedSixWindowLayout(scenario, settingsWithMa);
  seedTickReplayMarket(scenario);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const maRow = cell(page).locator('[data-indicator-row="ma3"]');
  await expect(maRow).toBeVisible();
  await expect.poll(async () => {
    const snap = await page.evaluate(() => window.frameProbe.snapshot());
    return snap.find((s) => s.type === "Custom")?.data.length ?? 0;
  }).toBeGreaterThan(0);

  const menu = await rightClickBar(page, at(MIDNIGHT, 9, 2));
  await menu.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();

  await expect(replayToolbar(page)).toBeVisible();
  await expect(replayToolbar(page)).toHaveAttribute("data-mode", "tick");
  await expect(replayToolbar(page).getByTestId("tick-replay-play")).toHaveAttribute("data-playing", "true");

  await expect.poll(async () => {
    const snap = await page.evaluate(() => window.frameProbe.snapshot());
    return snap.find((s) => s.type === "Custom")?.data.length ?? 0;
  }).toBeGreaterThanOrEqual(1);

  const stableDuringPlayback = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        let frames = 0;
        let everEmpty = false;
        const step = () => {
          const ma = window.frameProbe.snapshot().find((s) => s.type === "Custom");
          if (!ma || ma.data.length === 0) everEmpty = true;
          if (++frames >= 12) resolve(!everEmpty);
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
  );
  expect(stableDuringPlayback).toBe(true);

  await pauseTickReplay(page);

  await replayToolbar(page).getByTestId("tick-replay-step-next").click();
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText("11/25 09:00:15");
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "4");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "9");

  await replayToolbar(page).getByTestId("tick-replay-step-next").click();
  await replayToolbar(page).getByTestId("tick-replay-step-next").click();
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText("11/25 09:00:45");

  await replayToolbar(page).getByTestId("tick-replay-step-next").click();
  await replayToolbar(page).getByTestId("tick-replay-step-next").click();
  await expect(replayToolbar(page).getByTestId("tick-replay-clock")).toHaveText("11/25 09:01:25");
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "5");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "9");

  await expect.poll(async () => {
    const snap = await page.evaluate(() => window.frameProbe.snapshot());
    const ma = snap.find((s) => s.type === "Custom");
    return ma ? { len: ma.data.length, updates: ma.updates.length } : { len: 0, updates: 0 };
  }).toEqual(expect.objectContaining({ len: 9 }));

  const maUpdates = await page.evaluate(() => window.frameProbe.snapshot().find((s) => s.type === "Custom")?.updates.length ?? 0);
  expect(maUpdates).toBeGreaterThanOrEqual(4);
  await expect(maRow).toContainText("70,933");
  expect(errors).toEqual([]);
});

test("틱 복기 중 거래소를 바꾸면 틱 복기를 종료하고 선택한 거래소의 분봉을 다시 불러온다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedSixWindowLayout(scenario);
  seedTickReplayMarket(scenario);
  const barVenues: (string | null)[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname === "/api/bars" && url.searchParams.get("symbol") === CODE && url.searchParams.get("period") === "1m") {
      barVenues.push(url.searchParams.get("venue"));
    }
  });
  const brokersLoaded = page.waitForResponse(
    (res) => new URL(res.url()).pathname === `/api/symbols/${CODE}/brokers`,
  );

  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await brokersLoaded;
  await expect(page.getByText("거래원 불러오는 중")).toHaveCount(0);

  const menu = await rightClickBar(page, at(MIDNIGHT, 9, 2));
  await menu.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();
  await expect(replayToolbar(page)).toBeVisible();
  await expect(replayToolbar(page)).toHaveAttribute("data-mode", "tick");
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");

  await pickDesktopVenue(page, "KRX");

  await expect(replayToolbar(page)).toHaveCount(0);
  await expect(chartHost(page)).not.toHaveAttribute("data-tick-replay", "active");
  await expect(cell(page)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 KRX 1분$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await pollSaved(() => barVenues.at(-1)).toBe("krx");
});

test("앱 거래소가 KRX여도 복기를 켜면 차트와 체결창이 통합으로 바뀌고 끄면 KRX로 돌아온다", async ({ page, scenario }) => {
  seedSixWindowLayout(scenario);
  seedTickReplayMarket(scenario);
  const barVenues: (string | null)[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname.startsWith("/api/bars") && url.searchParams.get("symbol") === CODE && url.searchParams.get("period") === "1m") {
      barVenues.push(url.searchParams.get("venue"));
    }
  });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await pickDesktopVenue(page, "KRX");
  await expect(cell(page)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 KRX 1분$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await chartReplayToggle(page).click();
  await expect(cell(page)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 통합 1분$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.locator('[data-period="1분"]').getByTitle("복기 중에는 통합 시세로 보입니다")).toBeVisible();
  await pollSaved(() => barVenues.at(-1)).toBe("combined");
  await expect(replayToolbar(page)).toHaveAttribute("data-mode", "explore");

  const menu = await rightClickBar(page, at(MIDNIGHT, 9, 2));
  await menu.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");
  await expect(cell(page)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 통합 1분$/);

  await chartReplayToggle(page).click();
  await expect(replayToolbar(page)).toHaveCount(0);
  await expect(cell(page)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 KRX 1분$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await pollSaved(() => barVenues.at(-1)).toBe("krx");
});

test("KRX 차트에서 봉을 우클릭해 바로 틱 복기를 시작해도 통합 봉으로 재생한다", async ({ page, scenario }) => {
  seedSixWindowLayout(scenario);
  seedTickReplayMarket(scenario);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await pickDesktopVenue(page, "KRX");
  await expect(cell(page)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 KRX 1분$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const menu = await rightClickBar(page, at(MIDNIGHT, 9, 2));
  await menu.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");
  await expect(cell(page)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 통합 1분$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(replayToolbar(page).getByTestId("tick-replay-play")).toHaveAttribute("data-playing", "true");
});

test("통합 복기 탐색 중 막대의 높이·재생 버튼 위치·시각 칸이 유지되고 Space·클릭으로 틱 재생·시각 이동·탐색 복귀까지 이어진다", async ({ page, scenario }) => {
  seedSixWindowLayout(scenario);
  seedTickReplayMarket(scenario);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay`, {
    body: {
      symbol: CODE,
      date: DATE,
      coverage: "collected",
      previousClose: 70_000,
      covered: [[540, 545]],
      books: [
        {
          minute: 542,
          asks: [[71_200, 1_500], [71_300, 2_000]],
          bids: [[71_100, 1_800], [71_000, 2_200]],
          totalAsk: 3_500,
          totalBid: 4_000,
        },
      ],
      trades: [[542, 9 * 3600 + 2 * 60 + 45, 71_100, 120]],
    },
  });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const bar = replayToolbar(page);
  const playBtn = bar.getByTestId("tick-replay-play");
  const clock = bar.getByTestId("tick-replay-clock");
  const measureBar = () =>
    bar.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const play = el.querySelector<HTMLElement>('[data-testid="tick-replay-play"]')!.getBoundingClientRect();
      const time = el.querySelector<HTMLElement>(".chart-replay-time")!.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height, playX: play.x, timeX: time.x, timeWidth: time.width, overflow: el.scrollWidth - el.clientWidth };
    });

  await replayToggle(page).click();
  await expect(bar).toHaveAttribute("data-mode", "explore");
  await expect(replayToggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("chart-replay-hint")).toHaveText("시각을 고르세요");
  await expect(playBtn).toBeDisabled();
  await expect(bar.getByTestId("tick-replay-step-prev")).toBeDisabled();
  await expect(bar.getByTestId("tick-replay-step-next")).toBeDisabled();
  const baseline = await measureBar();
  expect(Math.round(baseline.height)).toBe(36);
  expect(baseline.overflow).toBeLessThanOrEqual(0);
  const assertSameLayout = async (step: string) => {
    const now = await measureBar();
    expect(Math.abs(now.x - baseline.x), `${step}: x`).toBeLessThan(0.5);
    expect(Math.abs(now.y - baseline.y), `${step}: y`).toBeLessThan(0.5);
    expect(Math.abs(now.width - baseline.width), `${step}: width`).toBeLessThan(0.5);
    expect(Math.abs(now.height - baseline.height), `${step}: height`).toBeLessThan(0.5);
    expect(Math.abs(now.playX - baseline.playX), `${step}: playX`).toBeLessThan(0.5);
    expect(Math.abs(now.timeX - baseline.timeX), `${step}: timeX`).toBeLessThan(0.5);
    expect(Math.abs(now.timeWidth - baseline.timeWidth), `${step}: timeWidth`).toBeLessThan(0.5);
    expect(now.overflow, `${step}: overflow`).toBeLessThanOrEqual(0);
  };

  await hoverBar(page, at(MIDNIGHT, 9, 2));
  await expect(playBtn).toBeEnabled();
  await expect(page.getByTestId("chart-replay-hint")).toHaveCount(0);
  await expect(clock).toHaveText("11/25 09:02:59");
  await expect(clock).toHaveAttribute("data-second", String(9 * 3600 + 2 * 60 + 59));
  await assertSameLayout("explore picked");

  await page.keyboard.press("Space");
  await expect(bar).toHaveAttribute("data-mode", "tick");
  await expect(replayToggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect(clock).toContainText("11/25 09:0");
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");
  await assertSameLayout("tick playing");

  await page.keyboard.press("Space");
  await expect(playBtn).toHaveAttribute("data-playing", "false");
  await assertSameLayout("tick paused");

  await page.keyboard.press("ArrowUp");
  await expect(bar.getByTestId("tick-replay-speed-value")).toHaveText("2x");
  await page.keyboard.press("KeyM");
  await expect(bar.getByTestId("tick-replay-speed-value")).toHaveText("5틱/s");
  await assertSameLayout("mode & speed");

  await clock.click();
  const jumpInput = bar.getByRole("textbox", { name: "시각 점프 (HH:MM:SS)" });
  await jumpInput.fill("09:03:30");
  await jumpInput.press("Enter");
  await expect(clock).toContainText("11/25 09:03:");
  await assertSameLayout("jump forward");

  await clock.click();
  const jumpBackInput = bar.getByRole("textbox", { name: "시각 점프 (HH:MM:SS)" });
  await jumpBackInput.fill("09:02:00");
  await jumpBackInput.press("Enter");
  await expect(clock).toContainText("11/25 09:02:");
  await assertSameLayout("jump back to 09:02");

  await bar.getByTestId("replay-mode-explore").click();
  await expect(bar).toHaveAttribute("data-mode", "explore");
  await expect(playBtn).toBeEnabled();
  await expect(bookWin(page)).toHaveAttribute("data-replay", "past");
  await expect(orderWin(page)).toHaveAttribute("data-replay-locked", "");
  await assertSameLayout("return to explore");

  await playBtn.click();
  await expect(bar).toHaveAttribute("data-mode", "tick");
  await assertSameLayout("re-enter tick");

  await bar.getByTestId("replay-mode-explore").click();
  await expect(bar).toHaveAttribute("data-mode", "explore");

  await bar.getByTestId("explore-replay-exit").click();
  await expect(bar).toHaveCount(0);
  await expect(replayToggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(bookWin(page)).not.toHaveAttribute("data-replay");
  await expect(orderWin(page)).not.toHaveAttribute("data-replay-locked");
});

test("포인터 탐색 중 마지막 봉 오른쪽 빈 영역에서는 5개 창이 실시간으로 갱신되고 봉을 다시 가리키면 수집 자료로 돌아간다", async ({ page, scenario }) => {
  seedSixWindowLayout(scenario);
  seedTickReplayMarket(scenario);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay`, {
    body: {
      symbol: CODE,
      date: DATE,
      coverage: "collected",
      previousClose: 70_000,
      covered: [[540, 545]],
      books: [{ minute: 542, asks: [[71_200, 1_500]], bids: [[71_100, 1_800]], totalAsk: 3_500, totalBid: 4_000 }],
      trades: [],
    },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay/trades-day`, {
    body: { symbol: CODE, date: DATE, coverage: "collected", previousClose: 70_000, nxtEnabled: true, gaps: [], trades: [] },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay/program`, {
    body: { symbol: CODE, date: DATE, coverage: "collected", previousClose: 70_000, gaps: [], rows: [] },
  });
  const windows = [bookWin(page), orderWin(page), tradesWin(page), programWin(page), brokersWin(page)];
  const openSubs = (kind: "book" | "trades", venue: "krx" | "combined" = "combined") => {
    const open = new Set<string>();
    for (const message of scenario.live.messages) {
      if (message.type === "subscribe_feed" && message.kind === kind && message.venue === venue) open.add(message.sub);
      if (message.type === "unsubscribe") open.delete(message.sub);
    }
    return [...open];
  };
  const emitLiveBook = (totalAskQty: number) => {
    for (const sub of openSubs("book")) {
      scenario.live.emit({
        type: "feed_book",
        sub,
        book: {
          t: at(MIDNIGHT, 38, 0, totalAskQty / 1_100),
          asks: [{ price: 80_000, qty: 77 }],
          bids: [{ price: 79_900, qty: 88 }],
          totalAskQty,
          totalBidQty: 6_600,
          expected: null,
        },
      });
    }
  };
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await pickDesktopVenue(page, "KRX");
  await pollSaved(() => openSubs("trades", "krx").length).toBeGreaterThan(0);
  await replayToggle(page).click();

  await hoverBar(page, at(MIDNIGHT, 9, 2));
  for (const win of windows) await expect(win).toHaveAttribute("data-replay", "past");
  await expect(bookWin(page).getByTestId("book-total-ask")).toHaveText("3,500");
  await expect(orderWin(page).getByTestId("order-total-ask")).toHaveText("3,500");
  await pollSaved(() => openSubs("trades", "krx")).toHaveLength(0);
  emitLiveBook(9_900);
  await fixedWait(page, 300, "복기 중에는 실시간 호가가 와도 수집 자료가 바뀌지 않음을 본다");
  await expect(bookWin(page).getByTestId("book-total-ask")).toHaveText("3,500");
  await expect(orderWin(page).getByTestId("order-total-ask")).toHaveText("3,500");

  await hoverAfterLastBar(page);
  for (const win of windows) await expect(win).not.toHaveAttribute("data-replay");
  await expect(orderWin(page)).toHaveAttribute("data-replay-locked", "");
  expect(openSubs("trades", "krx")).toHaveLength(0);
  await pollSaved(() => openSubs("book").length).toBeGreaterThan(0);
  await pollSaved(() => openSubs("trades").length).toBeGreaterThan(0);
  for (const totalAskQty of [7_700, 8_800]) {
    emitLiveBook(totalAskQty);
    await expect(bookWin(page).getByTestId("book-total-ask")).toHaveText(totalAskQty.toLocaleString("en-US"));
    await expect(orderWin(page).getByTestId("order-total-ask")).toHaveText(totalAskQty.toLocaleString("en-US"));
  }
  for (const [seq, qty] of [[2, 4_321], [3, 5_432]] as const) {
    for (const sub of openSubs("trades")) {
      scenario.live.emit({
        type: "feed_trades",
        sub,
        seq,
        trades: [{ t: at(MIDNIGHT, 38, 0, 10 + seq), price: 80_000, qty, venue: "krx", strength: 120 }],
      });
    }
    const shown = qty.toLocaleString("en-US");
    await expect(bookWin(page).getByTestId("ladder-trade").filter({ hasText: shown })).toHaveCount(1);
    await expect(orderWin(page).getByTestId("ladder-trade").filter({ hasText: shown })).toHaveCount(1);
  }

  await hoverBar(page, at(MIDNIGHT, 9, 2));
  for (const win of windows) await expect(win).toHaveAttribute("data-replay", "past");
  await expect(bookWin(page).getByTestId("book-total-ask")).toHaveText("3,500");
  await expect(orderWin(page).getByTestId("order-total-ask")).toHaveText("3,500");
});

test("틱 복기 재생 중에는 마지막 봉 오른쪽 빈 영역을 가리켜도 재생 시각의 자료가 유지된다", async ({ page, scenario }) => {
  seedSixWindowLayout(scenario);
  seedTickReplayMarket(scenario);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const menu = await rightClickBar(page, at(MIDNIGHT, 9, 2));
  await menu.getByRole("menuitem", { name: /이 시각부터 틱 복기/ }).click();
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");
  await pauseTickReplay(page);
  await expect(bookWin(page)).toHaveAttribute("data-replay", "past");
  const ladder = await bookWin(page).getByTestId("price-ladder").innerText();

  await hoverAfterLastBar(page);
  await fixedWait(page, 300, "빈 영역을 가리켜도 실시간으로 바뀌지 않음을 본다");
  await expect(bookWin(page)).toHaveAttribute("data-replay", "past");
  await expect(orderWin(page)).toHaveAttribute("data-replay", "past");
  expect(await bookWin(page).getByTestId("price-ladder").innerText()).toBe(ladder);
});

test("틱 복기 시작 시 보던 범위를 유지하고, 화면을 옮기면 재생 시각으로 단추가 떠 눌렀을 때 재생 시각으로 돌아간다", async ({ page, scenario }) => {
  const manyPriorBars: Bar[] = Array.from({ length: 60 }, (_, idx) => ({
    t: at(ARCHIVE_MIDNIGHT, 9, idx),
    o: 70_000 + idx * 10,
    h: 70_100 + idx * 10,
    l: 69_900 + idx * 10,
    c: 70_050 + idx * 10,
    v: 200,
  }));
  seedSixWindowLayout(scenario);
  seedTickReplayMarket(scenario, { bars1m: [...manyPriorBars, ...BARS_1M.slice(3)] });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const readRange = () =>
    page.evaluate(() => {
      const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
      if (!probe) throw new Error("차트 프로브가 없습니다");
      return probe.chart.timeScale().getVisibleLogicalRange();
    });

  const beforeRange = (await readRange())!;
  expect(beforeRange).not.toBeNull();

  const menu = await rightClickBar(page, at(MIDNIGHT, 9, 2));
  await menu.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");
  await pauseTickReplay(page);

  const afterRange = (await readRange())!;
  expect(Math.abs(afterRange.from - beforeRange.from)).toBeLessThan(1.5);
  expect(Math.abs(afterRange.to - beforeRange.to)).toBeLessThan(1.5);

  await page.evaluate(() => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
    if (!probe) throw new Error("차트 프로브가 없습니다");
    probe.chart.timeScale().setVisibleLogicalRange({ from: 0, to: 20 });
  });

  const goCursor = cell(page).getByTestId("tick-replay-go-cursor");
  await expect(goCursor).toBeVisible();
  await expect(goCursor).toHaveText("재생 시각으로");

  await goCursor.click();
  await expect(goCursor).toHaveCount(0);
  const returnedRange = (await readRange())!;
  expect(returnedRange.from).toBeLessThanOrEqual(60);
  expect(returnedRange.to).toBeGreaterThanOrEqual(60);
});

test("흐린 뒤 봉을 가리키면 범례에 값과 재생 시각 이후 이름표를 보이고, 복기 설정에서 숨김으로 바꾸면 뒤 봉만 사라지며 새로고침 후 유지된다", async ({ page, scenario }) => {
  seedSixWindowLayout(scenario);
  seedTickReplayMarket(scenario);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const menu = await rightClickBar(page, at(MIDNIGHT, 9, 0));
  await menu.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");
  await pauseTickReplay(page);

  await replayToolbar(page).getByTestId("tick-replay-step-next").click();
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "4");
  await expect(chartHost(page)).toHaveAttribute("data-dimmed-bar-count", "5");

  await hoverBar(page, at(MIDNIGHT, 9, 3));
  await expect(chartHead(page).getByTestId("legend-future-tag")).toBeVisible();
  await expect(chartHead(page).getByTestId("legend-future-tag")).toHaveText("재생 시각 이후");
  await expect(cell(page).locator("[data-ohlc]")).toContainText("71,500");

  await replayToolbar(page).getByTestId("tick-replay-speed-trigger").click();
  const popover = page.getByTestId("tick-replay-settings-popover");
  await expect(popover).toBeVisible();
  const futureGroup = popover.getByTestId("tick-replay-future-bars");
  await expect(futureGroup.getByRole("radio", { name: "흐리게", exact: true })).toHaveAttribute("aria-checked", "true");

  const uiSaved = page.waitForResponse(
    (res) =>
      res.request().method() === "PUT"
      && (res.url().includes("/v1/documents/settings/main") || res.url().endsWith("/api/ui-state"))
      && res.ok(),
  );
  await futureGroup.getByRole("radio", { name: "숨김", exact: true }).click();
  await expect(futureGroup.getByRole("radio", { name: "숨김", exact: true })).toHaveAttribute("aria-checked", "true");
  await expect(chartHost(page)).toHaveAttribute("data-dimmed-bar-count", "0");
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "4");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "4");
  await page.keyboard.press("Escape");

  await uiSaved;

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const menuAfterReload = await rightClickBar(page, at(MIDNIGHT, 9, 0));
  await menuAfterReload.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");
  await pauseTickReplay(page);
  await expect(chartHost(page)).toHaveAttribute("data-dimmed-bar-count", "0");
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "3");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "3");

  await replayToolbar(page).getByTestId("tick-replay-speed-trigger").click();
  await expect(page.getByTestId("tick-replay-future-bars").getByRole("radio", { name: "숨김", exact: true })).toHaveAttribute("aria-checked", "true");
});

test("아카이브 날짜의 전일 종가가 차트 전날 종가와 다르면 다른 날 봉을 숨기고 날짜 구분선에 이유를 보인다", async ({ page, scenario }) => {
  seedSixWindowLayout(scenario);
  seedTickReplayMarket(scenario, {
    archiveMeta: { ...ARCHIVE_META, previousClose: 35_000 },
  });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const menu = await rightClickBar(page, at(ARCHIVE_MIDNIGHT, 9, 0));
  await menu.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();
  await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");
  await pauseTickReplay(page);

  await expect(cell(page).getByTestId("day-separator-archive-tag")).toHaveText("KRX 단독 · 전일 종가 다름");
  await expect(cell(page).getByTestId("day-separator-archive-tag")).toHaveAttribute("data-archive-basis", "mismatched");
  await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", "0");
  await expect(chartHost(page)).toHaveAttribute("data-bar-count", "2");
});

const PRIOR_DAY_BARS: Bar[] = Array.from({ length: 80 }, (_, idx) => ({
  t: at(UNCOLLECTED_MIDNIGHT, 14, idx),
  o: 69_000 + idx,
  h: 69_100 + idx,
  l: 68_900 + idx,
  c: 69_050 + idx,
  v: 200,
}));

const RANGE_KEPT_CASES = [
  { name: "재생 시각이 그날 첫 봉 앞일 때", midnight: MIDNIGHT },
  { name: "다음 날 봉이 화면에 있을 때", midnight: ARCHIVE_MIDNIGHT },
] as const;

for (const { name, midnight } of RANGE_KEPT_CASES) {
  test(`${name} 뒤 봉을 숨기거나 다시 흐리게 해도, 숨긴 채 새 봉이 생겨도 보던 범위가 그대로다`, async ({ page, scenario }) => {
    seedSixWindowLayout(scenario);
    seedTickReplayMarket(scenario, {
      archiveMeta: { ...ARCHIVE_META, previousClose: PRIOR_DAY_BARS.at(-1)!.c },
      bars1m: [...PRIOR_DAY_BARS, ...BARS_1M.slice(1)],
      nextBefore: null,
    });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    const showRange = (range: { from: number; to: number }) =>
      page.evaluate((next) => {
        const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
        if (!probe) throw new Error("차트 프로브가 없습니다");
        probe.chart.timeScale().setVisibleLogicalRange(next);
      }, range);
    const expectRange = (range: { from: number; to: number }) =>
      expect.poll(() =>
        page.evaluate(() => {
          const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
          const visible = probe?.chart.timeScale().getVisibleLogicalRange();
          return visible ? { from: Math.round(visible.from * 10) / 10, to: Math.round(visible.to * 10) / 10 } : null;
        }),
      ).toEqual(range);
    const nextPaint = () => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

    const menu = await rightClickBar(page, at(midnight, 9, 0));
    await menu.getByRole("menuitem", { name: /이 날 처음부터 틱 복기/ }).click();
    await expect(chartHost(page)).toHaveAttribute("data-tick-replay", "active");
    await pauseTickReplay(page);

    const range = { from: 65, to: 95 };
    await showRange(range);
    await expectRange(range);
    await expect(chartHost(page)).not.toHaveAttribute("data-dimmed-bar-count", "0");
    const knownBefore = Number(await chartHost(page).getAttribute("data-known-bar-count"));

    await replayToolbar(page).getByTestId("tick-replay-speed-trigger").click();
    const futureGroup = page.getByTestId("tick-replay-future-bars");
    await futureGroup.getByRole("radio", { name: "숨김", exact: true }).click();
    await expect(chartHost(page)).toHaveAttribute("data-dimmed-bar-count", "0");
    await nextPaint();
    await expectRange(range);

    await futureGroup.getByRole("radio", { name: "흐리게", exact: true }).click();
    await expect(chartHost(page)).not.toHaveAttribute("data-dimmed-bar-count", "0");
    await nextPaint();
    await expectRange(range);

    await futureGroup.getByRole("radio", { name: "숨김", exact: true }).click();
    await expect(chartHost(page)).toHaveAttribute("data-dimmed-bar-count", "0");
    await page.keyboard.press("Escape");
    await replayToolbar(page).getByTestId("tick-replay-step-next").click();
    await expect(chartHost(page)).toHaveAttribute("data-known-bar-count", String(knownBefore + 1));
    await nextPaint();
    await expectRange(range);
  });
}
