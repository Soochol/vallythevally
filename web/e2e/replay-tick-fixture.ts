import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BookReplayMeta } from "../src/api/generated/BookReplayMeta";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { toChartTime } from "../src/lib/time";
import { encodeHogaSpan } from "../src/replay/hogaDecode";
import { CONNECTED_KIWOOM, DEFAULT_SYSTEM_SETTINGS } from "./fixtures/scenario";
import { DEFAULT_LAYOUT_ID, type Scenario } from "./harness";

export const CODE = "005930";
export const DATE = "20261125";
export const MIDNIGHT = Date.parse("2026-11-25T00:00:00+09:00") / 1000;
const M540 = 540 * 60_000;
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: 25 };

export const at = (hour: number, minute: number, second = 0) => MIDNIGHT + hour * 3600 + minute * 60 + second;

const BARS_1M: Bar[] = [
  { t: at(9, 0), o: 71_000, h: 71_200, l: 70_900, c: 71_100, v: 900 },
  { t: at(9, 1), o: 71_100, h: 71_400, l: 71_000, c: 71_300, v: 550 },
  { t: at(9, 2), o: 71_300, h: 71_500, l: 71_200, c: 71_400, v: 450 },
  { t: at(9, 3), o: 71_400, h: 71_600, l: 71_300, c: 71_500, v: 500 },
];

const REPLAY_META: BookReplayMeta = {
  symbol: CODE,
  date: DATE,
  coverage: "collected",
  resolution: "tick",
  spanMinutes: 5,
  previousClose: 70_000,
  covered: [[540, 545]],
  gapsMs: [],
  spans: [{ startMinute: 540, bookRows: 2, tradeRows: 2, programRows: 0 }],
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
      programNetQty: null,
      programNetAmtMillion: null,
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
      programNetQty: null,
      programNetAmtMillion: null,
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
      programNetQty: null,
      programNetAmtMillion: null,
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
          recv_ms: [M540, M540 + 125_000],
          t_s: [32_400, 32_525],
          ask_px1: [71_100, 71_400],
          ask_px2: [71_200, 71_500],
          ask_px3: [71_300, 71_600],
          ask_px4: [71_400, 71_700],
          bid_px1: [71_000, 71_300],
          bid_px2: [70_900, 71_200],
          bid_px3: [70_800, 71_100],
          bid_px4: [70_700, 71_000],
          ask_qty1: [1_000, 1_200],
          ask_qty2: [1_200, 1_100],
          ask_qty3: [900, 900],
          ask_qty4: [4_500, 4_500],
          bid_qty1: [1_400, 1_700],
          bid_qty2: [1_100, 1_100],
          bid_qty3: [800, 800],
          bid_qty4: [900, 900],
          ask_total: [7_600, 8_100],
          bid_total: [4_200, 5_100],
        },
      },
      {
        kind: "trades",
        columns: {
          recv_ms: [M540 + 15_000, M540 + 130_000],
          t_s: [32_415, 32_530],
          price: [71_000, 71_400],
          qty: [100, 300],
          venue: [1, 1],
        },
      },
    ],
  }),
);

export function seedReplayScenario(
  scenario: Scenario,
  options?: { archive?: boolean; mock?: boolean; crowded?: boolean; withGap?: boolean },
) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = options?.crowded
    ? {
      ...SETTINGS,
      indicators: [
        { id: "ma-20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } },
        { id: "ma-60", spec: { kind: "ma", method: "sma", period: 60 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } },
      ],
    }
    : SETTINGS;
  const windows: LayoutWindow[] = options?.crowded
    ? [
      { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings },
      { id: "cell-1", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings: SETTINGS },
    ]
    : [
      { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings },
    ];
  scenario.documents.saveLayout({
    ...layout,
    name: options?.crowded ? "가".repeat(20) : layout.name,
    windows,
    placement: options?.crowded
      ? {
        v: 1,
        dock: null,
        canvas: {
          rects: {
            "cell-0": { x: 0.04, y: 0.04, w: 0.55, h: 0.54 },
            "cell-1": { x: 0.22, y: 0.18, w: 0.55, h: 0.54 },
          },
          order: ["cell-1", "cell-0"],
        },
      }
      : { v: 1, dock: { root: { kind: "group", id: "g-chart", tabs: ["cell-0"], active: "cell-0" }, floats: [] }, canvas: null },
    revision: layout.revision + 1,
  });
  if (options?.crowded) {
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  }

  if (options?.mock) {
    scenario.live.kiwoomLink = { ...CONNECTED_KIWOOM, environment: "mock" };
    scenario.reply((url) => url.pathname === "/api/system/settings", {
      body: { ...DEFAULT_SYSTEM_SETTINGS, environment: "mock" },
    });
  }

  const covered: [number, number][] = options?.withGap ? [[540, 545], [550, 555]] : [[540, 545]];
  const meta: BookReplayMeta = {
    ...REPLAY_META,
    covered,
    ...(options?.archive ? { venueScope: "krx_archive" as const } : {}),
  };
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  scenario.reply(`/api/symbols/${CODE}/book-replay/days`, { body: { symbol: CODE, days: [DATE] } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay`, {
    body: {
      symbol: CODE,
      date: DATE,
      coverage: "collected",
      previousClose: 70_000,
      covered,
      books: [],
      trades: [],
      ...(options?.archive ? { venueScope: "krx_archive" as const } : {}),
    },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay/meta` && url.searchParams.get("date") === DATE, {
    body: meta,
  });
  scenario.reply(
    (url) => url.pathname === `/api/symbols/${CODE}/book-replay/span` && url.searchParams.get("date") === DATE && url.searchParams.get("startMinute") === "540",
    { body: SPAN_540_BYTES },
  );
  scenario.reply(
    (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === CODE && url.searchParams.get("period") !== "D" && !url.searchParams.has("before"),
    { body: { symbol: CODE, venue: "combined", period: "1m", bars: BARS_1M, current: null, nextBefore: at(8, 55), seq: null } },
  );
  scenario.reply(
    (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === CODE && url.searchParams.has("before"),
    { body: { symbol: CODE, venue: "combined", period: "1m", bars: [], current: null, nextBefore: at(8, 55), seq: null } },
  );
}

export async function hoverCollectedBar(page: Page, unixTime: number, cellNumber = 1) {
  const pos = await page.evaluate(({ t, label }) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith(label));
    if (!probe) throw new Error("차트 프로브가 없습니다");
    const x = probe.chart.timeScale().timeToCoordinate(t);
    const box = probe.chart.chartElement().getBoundingClientRect();
    if (x === null || x < 0 || x > probe.chart.timeScale().width()) throw new Error("봉이 차트 화면 밖입니다");
    return { x: box.x + x, y: box.y + box.height * 0.5 };
  }, { t: toChartTime(unixTime), label: `칸 ${cellNumber}: ` });
  await page.mouse.move(pos.x, pos.y);
  return pos;
}
