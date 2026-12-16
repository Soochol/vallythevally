import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BookReplayDay } from "../src/api/generated/BookReplayDay";
import type { BookReplayMeta } from "../src/api/generated/BookReplayMeta";
import type { BookReplayMinuteCheckpoint } from "../src/api/generated/BookReplayMinuteCheckpoint";
import type { BookReplayProgramDay } from "../src/api/generated/BookReplayProgramDay";
import type { BookReplayTradesDay } from "../src/api/generated/BookReplayTradesDay";
import type { BrokerDay } from "../src/api/generated/BrokerDay";
import type { ClientMessage } from "../src/api/generated/ClientMessage";
import type { FeedKind } from "../src/api/generated/FeedKind";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { Period } from "../src/api/generated/Period";
import { toChartTime } from "../src/lib/time";
import { encodeHogaSpan } from "../src/replay/hogaDecode";
import { installChartProbe } from "./chart-probe";
import { daySummaryOf } from "./fixtures/scenario";
import { activateWindowById, DEFAULT_LAYOUT_ID, expect, type Scenario } from "./harness";
import { type Api, FUNDAMENTAL_FIGURES, HELD, openOrder, ordersOn, pinQuote, seedDirectRig, SETTINGS, snapshot, tradingApi } from "./order-window";

export const DATE = "20261125";
export const CLOCK_START = "20261126140000";
export const MIDNIGHT = Date.parse("2026-11-25T00:00:00+09:00") / 1000;
export const atSec = (hour: number, minute: number, second = 0) => MIDNIGHT + hour * 3600 + minute * 60 + second;
export const secOfDay = (hour: number, minute: number, second = 0) => hour * 3600 + minute * 60 + second;
export const FIRST_MINUTE = 540;
const SPAN_MINUTES = 5;
const MS_PER_MINUTE = 60_000;

export interface ReplaySymbol {
  readonly code: string;
  readonly name: string;
  readonly link: "a" | "b";
  readonly base: number;
  readonly openOrderPrice: number;
  readonly averagePrice: number;
}

export const GROUP_A: ReplaySymbol = { code: "005930", name: "삼성전자", link: "a", base: 71_000, openOrderPrice: 70_800, averagePrice: 70_900 };
export const GROUP_B: ReplaySymbol = { code: "000660", name: "SK하이닉스", link: "b", base: 190_000, openOrderPrice: 189_800, averagePrice: 189_900 };

export interface DayShape {
  readonly tickMs: number;
  readonly covered: readonly [number, number][];
}

export const DEFAULT_SHAPE: DayShape = { tickMs: 2_000, covered: [[FIRST_MINUTE, FIRST_MINUTE + 9]] };
export const DENSE_SHAPE: DayShape = { tickMs: 125, covered: [[FIRST_MINUTE, FIRST_MINUTE + 9]] };
export const GAP_SHAPE: DayShape = { tickMs: 2_000, covered: [[FIRST_MINUTE, FIRST_MINUTE + 4], [FIRST_MINUTE + 10, FIRST_MINUTE + 14]] };

export const priceAtMinute = (symbol: ReplaySymbol, minute: number) => symbol.base + 100 * Math.floor((minute - FIRST_MINUTE) / 2);

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
}

interface TradeRow { readonly recvMs: number; readonly sec: number; readonly price: number; readonly qty: number; readonly venue: number; readonly minute: number }
interface BookRow { readonly recvMs: number; readonly sec: number; readonly asks: readonly [number, number][]; readonly bids: readonly [number, number][]; readonly totalAsk: number; readonly totalBid: number; readonly minute: number }
interface ProgramRow { readonly recvMs: number; readonly sec: number; readonly sellQty: number; readonly sellAmt: number; readonly buyQty: number; readonly buyAmt: number; readonly minute: number }

export interface GeneratedDay {
  readonly symbol: ReplaySymbol;
  readonly meta: BookReplayMeta;
  readonly spans: ReadonlyMap<number, Uint8Array>;
  readonly dayBook: BookReplayDay;
  readonly tradesDay: BookReplayTradesDay;
  readonly programDay: BookReplayProgramDay;
  readonly brokerDay: BrokerDay;
  readonly bars1m: readonly Bar[];
  readonly checkpoint: (minute: number) => BookReplayMinuteCheckpoint;
  readonly trades: readonly TradeRow[];
}

const inCovered = (covered: readonly [number, number][], minute: number) => covered.some(([lo, hi]) => minute >= lo && minute <= hi);

export function generateDay(symbol: ReplaySymbol, shape: DayShape = DEFAULT_SHAPE): GeneratedDay {
  const next = random(Number(symbol.code.slice(-4)) + shape.tickMs);
  const trades: TradeRow[] = [];
  const books: BookRow[] = [];
  const programs: ProgramRow[] = [];
  let sellQty = 0;
  let buyQty = 0;
  let sellAmt = 0;
  let buyAmt = 0;
  const lastMinute = Math.max(...shape.covered.map(([, hi]) => hi));
  for (let minute = FIRST_MINUTE; minute <= lastMinute; minute += 1) {
    if (!inCovered(shape.covered, minute)) continue;
    const base = priceAtMinute(symbol, minute);
    for (let offsetMs = shape.tickMs / 2; offsetMs < MS_PER_MINUTE; offsetMs += shape.tickMs) {
      const recvMs = minute * MS_PER_MINUTE + offsetMs;
      const sec = Math.floor(recvMs / 1_000);
      const price = base + (next() < 0.3 ? 100 : 0);
      const qty = (next() < 0.5 ? 1 : -1) * (1 + Math.floor(next() * 50));
      trades.push({ recvMs, sec, price, qty, venue: next() < 0.8 ? 1 : 2, minute });
      const asks = Array.from({ length: 10 }, (_, i): [number, number] => [base + 100 * (i + 1), 100 + Math.floor(next() * 900)]);
      const bids = Array.from({ length: 10 }, (_, i): [number, number] => [base - 100 * i, 100 + Math.floor(next() * 900)]);
      books.push({ recvMs, sec, asks, bids, totalAsk: asks.reduce((sum, [, q]) => sum + q, 0), totalBid: bids.reduce((sum, [, q]) => sum + q, 0), minute });
    }
    for (let second = 0; second < 60; second += 15) {
      const sell = 20 + Math.floor(next() * 80);
      const buy = 20 + Math.floor(next() * 120);
      sellQty += sell;
      buyQty += buy;
      sellAmt += Math.floor((sell * base) / 1_000_000) + 1;
      buyAmt += Math.floor((buy * base) / 1_000_000) + 1;
      programs.push({ recvMs: minute * MS_PER_MINUTE + second * 1_000, sec: minute * 60 + second, sellQty, sellAmt, buyQty, buyAmt, minute });
    }
  }

  const checkpoints = new Map<number, BookReplayMinuteCheckpoint>();
  let cumVol = 0;
  let cumVal = 0;
  let cumBuy = 0;
  let cumSell = 0;
  let dayOpen: number | null = null;
  let dayHigh: number | null = null;
  let dayLow: number | null = null;
  const bars1m: Bar[] = [];
  for (let minute = FIRST_MINUTE; minute <= lastMinute; minute += 1) {
    const rows = trades.filter((row) => row.minute === minute);
    if (rows.length === 0) continue;
    const prices = rows.map((row) => row.price);
    const open = rows[0]!.price;
    const close = rows[rows.length - 1]!.price;
    const high = Math.max(...prices);
    const low = Math.min(...prices);
    const volume = rows.reduce((sum, row) => sum + Math.abs(row.qty), 0);
    cumVol += volume;
    cumVal += rows.reduce((sum, row) => sum + Math.abs(row.qty) * row.price, 0);
    cumBuy += rows.filter((row) => row.qty > 0).reduce((sum, row) => sum + row.qty, 0);
    cumSell += rows.filter((row) => row.qty < 0).reduce((sum, row) => sum - row.qty, 0);
    dayOpen ??= open;
    dayHigh = Math.max(dayHigh ?? high, high);
    dayLow = Math.min(dayLow ?? low, low);
    const book = [...books].reverse().find((row) => row.minute === minute)!;
    const program = [...programs].reverse().find((row) => row.minute === minute) ?? null;
    checkpoints.set(minute, {
      minute, open, high, low, close, volume, cumVol, cumVal, cumBuyQty: cumBuy, cumSellQty: cumSell, dayOpen, dayHigh, dayLow,
      totalAsk: book.totalAsk, totalBid: book.totalBid,
      programNetQty: program === null ? null : program.buyQty - program.sellQty,
      programNetAmtMillion: program === null ? null : program.buyAmt - program.sellAmt,
      singlePrice: false,
    });
    bars1m.push({ t: MIDNIGHT + minute * 60, o: open, h: high, l: low, c: close, v: volume });
  }

  const spanStarts: number[] = [];
  for (let start = FIRST_MINUTE; start <= lastMinute; start += SPAN_MINUTES) if (shape.covered.some(([lo, hi]) => hi >= start && lo < start + SPAN_MINUTES)) spanStarts.push(start);
  const spans = new Map<number, Uint8Array>();
  const spanSummaries = spanStarts.map((startMinute) => {
    const within = (minute: number) => minute >= startMinute && minute < startMinute + SPAN_MINUTES;
    const tradeRows = trades.filter((row) => within(row.minute));
    const bookRows = books.filter((row) => within(row.minute));
    const programRows = programs.filter((row) => within(row.minute));
    const columns = (key: string, pick: (row: BookRow) => number) => ({ [key]: bookRows.map(pick) });
    const bookColumns: Record<string, number[]> = {
      ...columns("recv_ms", (row) => row.recvMs),
      ...columns("t_s", (row) => row.sec),
      ...columns("ask_total", (row) => row.totalAsk),
      ...columns("bid_total", (row) => row.totalBid),
    };
    for (let level = 0; level < 10; level += 1) {
      bookColumns[`ask_px${level + 1}`] = bookRows.map((row) => row.asks[level]![0]);
      bookColumns[`ask_qty${level + 1}`] = bookRows.map((row) => row.asks[level]![1]);
      bookColumns[`bid_px${level + 1}`] = bookRows.map((row) => row.bids[level]![0]);
      bookColumns[`bid_qty${level + 1}`] = bookRows.map((row) => row.bids[level]![1]);
    }
    spans.set(startMinute, new Uint8Array(encodeHogaSpan({
      date: Number(DATE),
      startMinute,
      lengthMinutes: SPAN_MINUTES,
      symbol: `${symbol.code}_AL`,
      streams: [
        { kind: "book", columns: bookColumns },
        { kind: "trades", columns: { recv_ms: tradeRows.map((row) => row.recvMs), t_s: tradeRows.map((row) => row.sec), price: tradeRows.map((row) => row.price), qty: tradeRows.map((row) => row.qty), venue: tradeRows.map((row) => row.venue) } },
        { kind: "program", columns: { recv_ms: programRows.map((row) => row.recvMs), t_s: programRows.map((row) => row.sec), sell_qty: programRows.map((row) => row.sellQty), sell_amt: programRows.map((row) => row.sellAmt), buy_qty: programRows.map((row) => row.buyQty), buy_amt: programRows.map((row) => row.buyAmt) } },
      ],
    })));
    return { startMinute, bookRows: bookRows.length, tradeRows: tradeRows.length, programRows: programRows.length };
  });

  const previousClose = symbol.base - 1_000;
  const meta: BookReplayMeta = {
    symbol: symbol.code, date: DATE, coverage: "collected", resolution: "tick", spanMinutes: SPAN_MINUTES, previousClose,
    covered: shape.covered.map(([lo, hi]): [number, number] => [lo, hi]), gapsMs: [], spans: spanSummaries, minutes: [...checkpoints.values()],
  };
  const dayBook: BookReplayDay = {
    symbol: symbol.code, date: DATE, coverage: "collected", previousClose, covered: meta.covered,
    books: [...checkpoints.keys()].map((minute) => {
      const book = [...books].reverse().find((row) => row.minute === minute)!;
      return { minute, asks: book.asks.map(([p, q]): [number, number] => [p, q]), bids: book.bids.map(([p, q]): [number, number] => [p, q]), totalAsk: book.totalAsk, totalBid: book.totalBid };
    }),
    trades: trades.map((row): [number, number, number, number] => [row.minute, row.sec, row.price, row.qty]),
  };
  const tradesDay: BookReplayTradesDay = {
    symbol: symbol.code, date: DATE, coverage: "collected", previousClose, nxtEnabled: true, gaps: [],
    trades: trades.map((row): [number, number, number, number, number] => [row.sec, row.price, Math.abs(row.qty), row.qty > 0 ? 1 : -1, row.venue]),
  };
  const programDay: BookReplayProgramDay = {
    symbol: symbol.code, date: DATE, coverage: "collected", previousClose, gaps: [],
    rows: programs.map((row, index) => ({
      secondOfDay: row.sec, price: priceAtMinute(symbol, row.minute), buyQty: row.buyQty, sellQty: row.sellQty, netQty: row.buyQty - row.sellQty,
      netQtyChange: index === 0 ? row.buyQty - row.sellQty : row.buyQty - row.sellQty - (programs[index - 1]!.buyQty - programs[index - 1]!.sellQty),
      netAmountMillionWon: row.buyAmt - row.sellAmt,
    })),
  };
  const brokerDay: BrokerDay = {
    symbol: symbol.code, date: DATE, source: "store", coverage: "collected",
    snapshots: [...checkpoints.keys()].map((minute, index) => ({
      t: MIDNIGHT + minute * 60 + 30,
      sells: [{ code: "002", name: "NH투자", qty: 1_000 * (index + 1), qtyChange: 1_000 }],
      buys: [{ code: "036", name: "모건스탠리", qty: 2_000 * (index + 1), qtyChange: 2_000 }],
    })),
    gaps: [], live: false, cursor: "s:1", reset: true,
  };
  return {
    symbol, meta, spans, dayBook, tradesDay, programDay, brokerDay, bars1m, trades,
    checkpoint: (minute) => checkpoints.get(minute)!,
  };
}

function aggregate(bars: readonly Bar[], minutes: number): Bar[] {
  const buckets = new Map<number, Bar>();
  for (const bar of bars) {
    const key = Math.floor((bar.t - MIDNIGHT) / (minutes * 60)) * minutes * 60 + MIDNIGHT;
    const current = buckets.get(key);
    buckets.set(key, current === undefined ? { ...bar, t: key } : { t: key, o: current.o, h: Math.max(current.h, bar.h), l: Math.min(current.l, bar.l), c: bar.c, v: current.v + bar.v });
  }
  return [...buckets.values()];
}

const PERIOD_MINUTES: Partial<Record<Period, number>> = { "1m": 1, "3m": 3, "5m": 5, "10m": 10 };

export function seedSymbolMarket(scenario: Scenario, day: GeneratedDay): void {
  const { symbol } = day;
  const code = symbol.code;
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/book-replay/days`, { body: { symbol: code, days: [DATE] } });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/book-replay`, { body: day.dayBook });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/book-replay/trades-day`, { body: day.tradesDay });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/book-replay/program`, { body: day.programDay });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/book-replay/meta`, { body: day.meta });
  scenario.on((url) => url.pathname === `/api/symbols/${code}/book-replay/span`, (request) => {
    const start = Number(new URL(request.url()).searchParams.get("startMinute"));
    const bytes = day.spans.get(start);
    return bytes === undefined ? { status: 404, body: { error: { code: "not_found", message: "span 없음", reason: null, retryAt: null, manualActionRequired: false } } } : { body: bytes };
  });
  scenario.on((url) => url.pathname === `/api/symbols/${code}/brokers`, (request) => {
    const date = new URL(request.url()).searchParams.get("date");
    if (date === DATE) return { body: day.brokerDay };
    return { body: { symbol: code, date: date ?? DATE, source: "none", snapshots: [], gaps: [], live: true, cursor: "", reset: true } };
  });
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === code, (request) => {
    const query = new URL(request.url()).searchParams;
    const period = (query.get("period") ?? "1m") as Period;
    const minutes = PERIOD_MINUTES[period];
    const older = query.has("before");
    const bars = older ? [] : minutes === undefined
      ? [{ t: MIDNIGHT + FIRST_MINUTE * 60, o: day.bars1m[0]!.o, h: Math.max(...day.bars1m.map((bar) => bar.h)), l: Math.min(...day.bars1m.map((bar) => bar.l)), c: day.bars1m[day.bars1m.length - 1]!.c, v: 500_000 }]
      : aggregate(day.bars1m, minutes);
    return { body: { symbol: code, venue: "combined", period, bars, current: null, nextBefore: null, seq: null } };
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/quote-totals`, { body: { symbol: code, period: "1m", venue: "combined", state: "ready", points: [] } });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/program-series`, { body: { symbol: code, period: "1m", state: "ready", points: [] } });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/fundamentals`, { body: { symbol: code, upperLimit: Math.round(symbol.base * 1.3), lowerLimit: Math.round(symbol.base * 0.7), ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/order-book`, { body: { ...snapshot(symbol.base), symbol: code } });
  scenario.on((url) => url.pathname === `/api/symbols/${code}/trades`, (request) => ({
    body: { symbol: code, venue: new URL(request.url()).searchParams.get("venue") ?? "combined", trades: [{ time: "13:59:50", price: symbol.base, quantity: 30, exchange: "krx" }], skippedRows: 0 },
  }));
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/program-trades`, {
    body: { symbol: code, date: "20261126", points: [{ time: "13:59:00", price: symbol.base, buyQuantity: 9_000, sellQuantity: 1_000, netQuantity: 8_000, buyAmount: 0, sellAmount: 0, netAmount: 640_000_000_000 }], skippedRows: 0 },
  });
  pinQuote(scenario, code, symbol.base, 0);
  scenario.on((url) => url.pathname === `/api/symbols/${code}/day-summary`, () => {
    const quote = scenario.market.quote(code, "combined");
    return { body: quote ? daySummaryOf({ ...quote, price: symbol.base, change: 0 }) : null };
  });
}

export const CHART_SETTINGS = { ...SETTINGS, visibleBars: 25 };

export interface Rect { readonly x: number; readonly y: number; readonly w: number; readonly h: number }

const GRID_GAP = 0.004;

export function canvasGrid(rows: readonly (readonly string[])[]): { rects: Record<string, Rect>; order: string[] } {
  const rects: Record<string, Rect> = {};
  const order: string[] = [];
  rows.forEach((row, rowIndex) => {
    row.forEach((id, colIndex) => {
      const w = 1 / row.length;
      const h = 1 / rows.length;
      rects[id] = { x: colIndex * w + GRID_GAP, y: rowIndex * h + GRID_GAP, w: w - 2 * GRID_GAP, h: h - 2 * GRID_GAP };
      order.push(id);
    });
  });
  return { rects, order };
}

export const chartWindow = (id: string, symbol: ReplaySymbol, period: Period = "1m", link: "a" | "b" | null = symbol.link): LayoutWindow =>
  ({ id, link, kind: "chart", symbol: symbol.code, venue: "combined", period, chartSettings: CHART_SETTINGS });

export function groupWindows(symbol: ReplaySymbol, suffix: string): LayoutWindow[] {
  const link = symbol.link;
  return [
    { id: `book-${suffix}`, link, kind: "book" },
    { id: `order-${suffix}`, link, kind: "order", venue: "krx" },
    { id: `trades-${suffix}`, link, kind: "trades" },
    { id: `program-${suffix}`, link, kind: "program" },
    { id: `brokers-${suffix}`, link, kind: "brokers" },
  ];
}

export interface Plan {
  readonly windows: readonly LayoutWindow[];
  readonly rows: readonly (readonly string[])[];
  readonly rects?: Record<string, Rect>;
  readonly days?: readonly GeneratedDay[];
  readonly viewport?: { readonly width: number; readonly height: number };
}

export const TWO_GROUPS: Plan = {
  windows: [
    chartWindow("cell-0", GROUP_A), chartWindow("cell-1", GROUP_B), chartWindow("cell-2", GROUP_A, "5m"),
    ...groupWindows(GROUP_A, "a"), ...groupWindows(GROUP_B, "b"),
  ],
  rows: [
    ["cell-0", "book-a", "order-a", "trades-a", "program-a"],
    ["cell-1", "book-b", "order-b", "trades-b", "program-b"],
    ["cell-2", "brokers-a", "brokers-b"],
  ],
  viewport: { width: 2200, height: 1500 },
};

export async function openPlan(page: Page, scenario: Scenario, plan: Plan = TWO_GROUPS): Promise<Api> {
  await page.addInitScript(installChartProbe);
  ordersOn(scenario);
  const symbols = [GROUP_A, GROUP_B];
  const api = tradingApi(scenario, [
    { ...openOrder("0000001", "buy", GROUP_A.openOrderPrice, 12), code: GROUP_A.code, name: GROUP_A.name },
    { ...openOrder("0000002", "buy", GROUP_B.openOrderPrice, 7), code: GROUP_B.code, name: GROUP_B.name },
  ]);
  api.holdings = symbols.map((symbol) => ({ ...HELD, code: symbol.code, name: symbol.name, averagePrice: symbol.averagePrice, currentPrice: symbol.base }));
  await seedDirectRig(page, scenario);
  const days = plan.days ?? symbols.map((symbol) => generateDay(symbol));
  for (const day of days) seedSymbolMarket(scenario, day);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    windows: [...plan.windows],
    placement: { v: 1, dock: null, canvas: { ...canvasGrid(plan.rows), ...(plan.rects === undefined ? {} : { rects: plan.rects }) } },
    revision: layout.revision + 1,
  });
  await page.setViewportSize(plan.viewport ?? { width: 2200, height: 1500 });
  await page.goto("/");
  for (const window of plan.windows.filter((w) => w.kind === "chart")) {
    await expect(chartRegion(page, window.id)).toHaveAttribute("aria-busy", "false");
  }
  for (const window of plan.windows.filter((w) => w.kind === "order")) {
    await activateWindowById(page, window.id);
    await expect(orderOf(page, window.id)).toBeVisible();
  }
  return api;
}

export const frame = (page: Page, id: string): Locator => page.locator(`[data-canvas-window="${id}"]`);
export const chartRegion = (page: Page, id: string): Locator => frame(page, id).getByRole("region", { name: /^칸 \d+: / });
export const toggleOf = (page: Page, id: string): Locator => frame(page, id).getByTestId("chart-replay-toggle");
export const barOf = (page: Page, id: string): Locator => frame(page, id).getByTestId("chart-replay-bar");
export const clockOf = (page: Page, id: string): Locator => barOf(page, id).getByTestId("tick-replay-clock");
export const playOf = (page: Page, id: string): Locator => barOf(page, id).getByTestId("tick-replay-play");
export const scrubberOf = (page: Page, id: string): Locator => barOf(page, id).getByTestId("tick-replay-scrubber");

export async function secondOf(locator: Locator): Promise<number> {
  const value = await locator.getAttribute("data-second");
  if (value === null) throw new Error("data-second가 없습니다");
  return Number(value);
}

export async function clickTimelineAtSecond(page: Page, id: string, second: number): Promise<void> {
  const scrubber = scrubberOf(page, id);
  const [min, max] = await Promise.all([scrubber.getAttribute("aria-valuemin"), scrubber.getAttribute("aria-valuemax")]);
  const box = await scrubber.boundingBox();
  if (box === null || min === null || max === null) throw new Error("시간 막대를 찾지 못했습니다");
  const ratio = (second - Number(min)) / (Number(max) - Number(min));
  await page.mouse.click(box.x + box.width * ratio, box.y + box.height / 2);
}

export async function openExplore(page: Page, id: string): Promise<void> {
  await toggleOf(page, id).click();
  await expect(barOf(page, id)).toHaveAttribute("data-mode", "explore");
}

export async function startTick(page: Page, id: string, second: number): Promise<void> {
  await openExplore(page, id);
  await clickTimelineAtSecond(page, id, second);
  await expect(clockOf(page, id)).toBeVisible();
  await playOf(page, id).click();
  await expect(barOf(page, id)).toHaveAttribute("data-mode", "tick");
  await expect(playOf(page, id)).toHaveAttribute("data-playing", "true");
}

export async function setSpeed(page: Page, id: string, label: string): Promise<void> {
  await barOf(page, id).getByTestId("tick-replay-speed-trigger").click();
  await page.getByTestId("tick-replay-settings-popover").getByRole("button", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("tick-replay-settings-popover")).toHaveCount(0);
  await expect(barOf(page, id).getByTestId("tick-replay-speed-value")).toHaveText(label);
}

export async function pointAtBar(page: Page, id: string, unixTime: number): Promise<void> {
  const point = await page.evaluate(({ id, time }) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("[data-canvas-window]")?.getAttribute("data-canvas-window") === id);
    if (!probe) throw new Error("차트 좌표가 없습니다");
    const x = probe.chart.timeScale().timeToCoordinate(time as never);
    const box = probe.chart.chartElement().getBoundingClientRect();
    if (x === null || x < 0 || x > probe.chart.timeScale().width()) throw new Error("가리킬 봉이 화면 밖입니다");
    return { x: box.x + x, y: box.y + box.height * 0.5 };
  }, { id, time: toChartTime(unixTime) });
  await page.mouse.move(point.x, point.y);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

export const bookOf = (page: Page, id: string): Locator => frame(page, id).getByTestId("book-window");
export const orderOf = (page: Page, id: string): Locator => frame(page, id).getByTestId("order-window");
export const tradesOf = (page: Page, id: string): Locator => frame(page, id).getByTestId("trades-window");
export const programOf = (page: Page, id: string): Locator => frame(page, id).getByTestId("program-window");
export const brokersOf = (page: Page, id: string): Locator => frame(page, id).getByTestId("brokers-window");

const SHOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../target/shots");

export async function saveShot(target: Page | Locator, name: string): Promise<string> {
  await mkdir(SHOT_DIR, { recursive: true });
  const file = path.join(SHOT_DIR, `${name}.png`);
  await target.screenshot({ path: file, animations: "disabled", caret: "hide" });
  return file;
}

type FeedSubscribeMessage = Extract<ClientMessage, { type: "subscribe_feed" }>;

export function activeFeedSubs(scenario: Scenario, kind: FeedKind, code: string): FeedSubscribeMessage[] {
  const unsubscribed = new Set(scenario.live.messages.flatMap((message) => (message.type === "unsubscribe" ? [message.sub] : [])));
  return scenario.live.messages.filter((message): message is FeedSubscribeMessage => message.type === "subscribe_feed" && message.kind === kind && message.symbol === code && !unsubscribed.has(message.sub));
}

export const secOfFixtureTime = (second: number) => MIDNIGHT + second;

export async function releaseFocus(page: Page): Promise<void> {
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("BODY");
}

export async function touchChart(page: Page, id: string): Promise<void> {
  const host = frame(page, id).locator("[data-chart-overlay-host]");
  const box = await host.boundingBox();
  if (box === null) throw new Error("차트 영역을 찾지 못했습니다");
  await page.mouse.click(box.x + box.width * 0.75, box.y + box.height * 0.6);
  await releaseFocus(page);
}
