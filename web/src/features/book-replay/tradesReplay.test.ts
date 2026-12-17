import { describe, expect, test } from "vitest";
import type { BookReplayTradesDay } from "../../api/generated/BookReplayTradesDay";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import { barInterval } from "../../chart/crosshairSync";
import { kstDayBounds } from "../brokers/history";
import { secondOfDay, type GapRow, type TapeEntry, type TradeRow, type TradeSide } from "../../feed/tradeTape";
import { REPLAY_REASON } from "./replay";
import { projectTradesReplay, todayTradesRefreshDelayMs } from "./tradesReplay";
import type { WorkspaceReplayCursor } from "./useWorkspaceReplayCursor";

const CODE = "005930" as SymbolCode;
const DATE = "20261123";
const MIDNIGHT = Date.UTC(2026, 10, 22, 15, 0, 0) / 1000;
const unixAt = (hour: number, minute: number, second = 0) => MIDNIGHT + hour * 3600 + minute * 60 + second;
const secAt = (hour: number, minute: number, second = 0) => hour * 3600 + minute * 60 + second;

const makePointed = (
  hour: number,
  minute: number,
  second = 59,
  date = DATE,
  today = DATE,
): Extract<WorkspaceReplayCursor, { kind: "pointed" }> => {
  const barMinute = Math.floor(minute / 5) * 5;
  const bar = barInterval(unixAt(hour, barMinute), "5m");
  const at = unixAt(hour, minute, second);
  return {
    kind: "pointed",
    symbol: CODE,
    bar,
    date,
    today,
    at,
    secondOfDay: secAt(hour, minute, second),
    minute: hour * 60 + minute,
    isToday: date === today,
    close: 71_500,
  };
};

const POINTED = makePointed(9, 14, 59);

const SAMPLE_DAY: BookReplayTradesDay = {
  symbol: CODE,
  date: DATE,
  coverage: "collected",
  previousClose: 71_000,
  nxtEnabled: true,
  gaps: [[unixAt(9, 5, 0), unixAt(9, 9, 0)]],
  trades: [
    [secAt(9, 4, 50), 71_200, 10, 1, 1],
    [secAt(9, 10, 5), 71_400, 15, -1, 2],
    [secAt(9, 12, 10), 71_500, 20, 1, 1],
  ],
};

interface SyntheticTick {
  readonly recvOrder: number;
  readonly secondOfDay: number;
  readonly price: number;
  readonly quantity: number;
  readonly side: TradeSide;
  readonly venue: Venue | null;
}

function referenceServerSliceAndProject(
  ticks: readonly SyntheticTick[],
  gaps: readonly (readonly [UnixSeconds, UnixSeconds])[],
  cursor: Extract<WorkspaceReplayCursor, { kind: "pointed" }>,
  requestedVenue: Venue,
  minWon: number,
  nxtEnabled: boolean,
  venueScope?: "krx_archive",
  previousClose: number | null = 71_000,
) {
  const effectiveVenue: Venue =
    venueScope === "krx_archive" ? "krx" : requestedVenue === "nxt" && !nxtEnabled ? "combined" : requestedVenue;
  const matches = (v: Venue | null) =>
    effectiveVenue === "combined" ? true : effectiveVenue === "krx" ? v === "krx" || v === null : v === "nxt";

  let cumVolume = 0;
  let cumBuyQty = 0;
  let cumSellQty = 0;
  for (const tick of ticks) {
    if (tick.secondOfDay > cursor.secondOfDay || !matches(tick.venue)) continue;
    cumVolume += tick.quantity;
    if (tick.side === "buy") cumBuyQty += tick.quantity;
    else if (tick.side === "sell") cumSellQty += tick.quantity;
  }
  const strength =
    cumSellQty > 0 ? Math.min((cumBuyQty / cumSellQty) * 100, 500) : cumBuyQty > 0 ? 500 : null;

  const recentRows: TradeRow[] = [];
  for (let i = ticks.length - 1; i >= 0; i--) {
    if (recentRows.length >= 200) break;
    const tick = ticks[i]!;
    if (tick.secondOfDay > cursor.secondOfDay || !matches(tick.venue) || tick.price * tick.quantity < minWon) continue;
    recentRows.push({
      kind: "trade",
      key: `ref-${recentRows.length}`,
      origin: "history",
      secondOfDay: tick.secondOfDay,
      price: tick.price,
      quantity: tick.quantity,
      side: tick.side,
      venue: tick.venue,
      receivedAt: 0,
    });
  }

  const entries: TapeEntry[] = [];
  if (recentRows.length > 0) {
    const { start: dayStart } = kstDayBounds(cursor.date);
    const newestTs = dayStart + recentRows[0]!.secondOfDay;
    const oldestTs = dayStart + recentRows[recentRows.length - 1]!.secondOfDay;
    const relevantGaps = gaps.filter(([fromSec, toSec]) => fromSec <= cursor.at && toSec >= oldestTs).sort((a, b) => b[0] - a[0]);
    let gapIndex = 0;
    const pushGap = (fromSec: UnixSeconds, toSec: UnixSeconds) => {
      const gap: GapRow = {
        kind: "gap",
        key: `rg-${gapIndex}-${fromSec}-${toSec}`,
        fromSecond: secondOfDay(fromSec),
        toSecond: secondOfDay(toSec),
      };
      entries.push(gap);
      gapIndex += 1;
    };
    while (gapIndex < relevantGaps.length && relevantGaps[gapIndex]![0] >= newestTs) {
      pushGap(relevantGaps[gapIndex]![0], relevantGaps[gapIndex]![1]);
    }
    for (let i = 0; i < recentRows.length; i++) {
      entries.push(recentRows[i]!);
      if (i + 1 >= recentRows.length) continue;
      const olderTs = dayStart + recentRows[i + 1]!.secondOfDay;
      while (gapIndex < relevantGaps.length && relevantGaps[gapIndex]![0] >= olderTs) {
        pushGap(relevantGaps[gapIndex]![0], relevantGaps[gapIndex]![1]);
      }
    }
  }

  return {
    kind: "past" as const,
    at: cursor.at,
    venue: effectiveVenue,
    venueScope,
    previousClose,
    cumVolume,
    strength,
    entries,
  };
}

describe("projectTradesReplay", () => {
  test("handles live, in_progress, pending, error, coverage, and gap states", () => {
    expect(projectTradesReplay({ kind: "live" }, { data: undefined, isPending: false, isError: false }, "combined", 0)).toEqual({ kind: "live" });

    expect(
      projectTradesReplay(
        { kind: "in_progress", bar: barInterval(unixAt(9, 30), "5m"), date: DATE },
        { data: undefined, isPending: false, isError: false },
        "combined",
        0,
      ),
    ).toEqual({ kind: "none", reason: REPLAY_REASON.inProgress });

    expect(projectTradesReplay(POINTED, { data: undefined, isPending: true, isError: false }, "combined", 0)).toEqual({
      kind: "none",
      reason: REPLAY_REASON.tradesLoading,
    });

    expect(projectTradesReplay(POINTED, { data: undefined, isPending: false, isError: true }, "combined", 0)).toEqual({
      kind: "none",
      reason: REPLAY_REASON.failed,
    });

    expect(
      projectTradesReplay(POINTED, { data: { ...SAMPLE_DAY, coverage: "day_not_collected", trades: [] }, isPending: false, isError: false }, "combined", 0),
    ).toEqual({
      kind: "none",
      reason: REPLAY_REASON.dayNotCollected,
      edge: { kind: "missing_day", title: REPLAY_REASON.dayNotCollected, detail: null },
    });

    expect(
      projectTradesReplay(POINTED, { data: { ...SAMPLE_DAY, coverage: "symbol_not_collected", trades: [] }, isPending: false, isError: false }, "combined", 0),
    ).toEqual({
      kind: "none",
      reason: REPLAY_REASON.symbolNotCollected,
      edge: { kind: "no_symbol_data", title: REPLAY_REASON.symbolNotCollected, detail: null },
    });

    expect(
      projectTradesReplay(
        { ...POINTED, date: "20261122", today: "20261125" },
        { data: { ...SAMPLE_DAY, date: "20261122", coverage: "symbol_not_collected", trades: [] }, isPending: false, isError: false },
        "combined",
        0,
        ["20261123"],
      ),
    ).toEqual({
      kind: "none",
      reason: "이 날짜 이전 자료는 없습니다 · 11/23부터 있습니다",
      edge: { kind: "before_earliest", title: "이 날짜 이전 자료는 없습니다", detail: "11/23부터 있습니다" },
    });

    const gapCursor = makePointed(9, 7, 59);
    expect(projectTradesReplay(gapCursor, { data: SAMPLE_DAY, isPending: false, isError: false }, "combined", 0)).toEqual({
      kind: "none",
      reason: REPLAY_REASON.gap,
    });
  });

  test("maps trade rows and inserts GapRow between consecutive trades spanning a gap", () => {
    const view = projectTradesReplay(POINTED, { data: SAMPLE_DAY, isPending: false, isError: false }, "combined", 0);
    if (view.kind !== "past") throw new Error(`expected past, got ${view.kind}`);

    expect(view.at).toBe(POINTED.at);
    expect(view.venue).toBe("combined");
    expect(view.cumVolume).toBe(45);
    expect(view.strength).toBe(200);
    expect(view.entries.map((entry) => (entry.kind === "gap" ? ["gap", entry.fromSecond, entry.toSecond] : ["trade", entry.secondOfDay, entry.price, entry.side, entry.origin]))).toEqual([
      ["trade", secAt(9, 12, 10), 71_500, "buy", "history"],
      ["trade", secAt(9, 10, 5), 71_400, "sell", "history"],
      ["gap", secAt(9, 5, 0), secAt(9, 9, 0)],
      ["trade", secAt(9, 4, 50), 71_200, "buy", "history"],
    ]);
  });

  test("places gap after newest trade at the top, keeps 1s-skewed gap between trades, and skips older gaps", () => {
    const cursor = makePointed(9, 4, 59);
    const postNewestData: BookReplayTradesDay = {
      ...SAMPLE_DAY,
      gaps: [[unixAt(9, 2, 0), unixAt(9, 4, 0)]],
      trades: [[secAt(9, 1, 0), 71_000, 10, 1, 1]],
    };
    const postNewestView = projectTradesReplay(cursor, { data: postNewestData, isPending: false, isError: false }, "combined", 0);
    if (postNewestView.kind !== "past") throw new Error(`expected past, got ${postNewestView.kind}`);
    expect(postNewestView.entries.map((entry) => (entry.kind === "gap" ? ["gap", entry.fromSecond, entry.toSecond] : ["trade", entry.secondOfDay]))).toEqual([
      ["gap", secAt(9, 2, 0), secAt(9, 4, 0)],
      ["trade", secAt(9, 1, 0)],
    ]);

    const skewedData: BookReplayTradesDay = {
      ...SAMPLE_DAY,
      gaps: [
        [unixAt(8, 50, 0), unixAt(8, 55, 0)],
        [unixAt(9, 1, 0), unixAt(9, 3, 0)],
      ],
      trades: [
        [secAt(9, 0, 50), 71_000, 10, 1, 1],
        [secAt(9, 2, 59), 71_200, 15, -1, 1],
      ],
    };
    const skewedView = projectTradesReplay(cursor, { data: skewedData, isPending: false, isError: false }, "combined", 0);
    if (skewedView.kind !== "past") throw new Error(`expected past, got ${skewedView.kind}`);
    expect(skewedView.entries.map((entry) => (entry.kind === "gap" ? ["gap", entry.fromSecond, entry.toSecond] : ["trade", entry.secondOfDay]))).toEqual([
      ["trade", secAt(9, 2, 59)],
      ["gap", secAt(9, 1, 0), secAt(9, 3, 0)],
      ["trade", secAt(9, 0, 50)],
    ]);
  });

  test("matches server /trades results across synthetic day, venues, minWon filters, and gap boundaries", () => {
    const rawTicks: SyntheticTick[] = [];
    for (let i = 0; i < 360; i++) {
      const sec = secAt(9, 0, i * 3);
      const skewedSec = i > 0 && i % 19 === 0 ? secAt(9, 0, (i - 1) * 3) : sec;
      const price = 70_000 + (i % 15) * 100;
      const quantity = i % 25 === 0 ? 1_500 : i % 11 === 0 ? 500 : 20 + (i % 13);
      const side: TradeSide = i % 7 === 0 ? "none" : i % 2 === 0 ? "buy" : "sell";
      const venue: Venue | null = i % 17 === 0 ? null : i % 3 === 0 ? "nxt" : "krx";
      rawTicks.push({ recvOrder: i, secondOfDay: skewedSec, price, quantity, side, venue });
    }

    const sortedTuples: [number, number, number, number, number][] = [...rawTicks]
      .sort((a, b) => a.secondOfDay - b.secondOfDay || a.recvOrder - b.recvOrder)
      .map((t) => [
        t.secondOfDay,
        t.price,
        t.quantity,
        t.side === "buy" ? 1 : t.side === "sell" ? -1 : 0,
        t.venue === "krx" ? 1 : t.venue === "nxt" ? 2 : 0,
      ]);

    const gaps: [number, number][] = [
      [unixAt(9, 2, 0), unixAt(9, 3, 30)],
      [unixAt(9, 12, 0), unixAt(9, 14, 0)],
    ];

    const cursors = [
      makePointed(8, 59, 59),
      makePointed(9, 0, 0),
      makePointed(9, 1, 59),
      makePointed(9, 4, 15),
      makePointed(9, 11, 59),
      makePointed(9, 15, 0),
      makePointed(9, 25, 0),
    ];

    const configs: readonly { nxtEnabled: boolean; venueScope?: "krx_archive" }[] = [
      { nxtEnabled: true },
      { nxtEnabled: false },
      { nxtEnabled: false, venueScope: "krx_archive" },
    ];
    const venues: readonly Venue[] = ["combined", "krx", "nxt"];
    const minWons = [0, 30_000_000, 100_000_000];

    for (const cfg of configs) {
      const day: BookReplayTradesDay = {
        symbol: CODE,
        date: DATE,
        coverage: "collected",
        previousClose: 70_500,
        nxtEnabled: cfg.nxtEnabled,
        venueScope: cfg.venueScope,
        gaps,
        trades: sortedTuples,
      };
      const query = { data: day, isPending: false, isError: false };

      for (const cursor of cursors) {
        if (cursor.kind !== "pointed") continue;
        for (const venue of venues) {
          for (const minWon of minWons) {
            const actual = projectTradesReplay(cursor, query, venue, minWon);
            const expected = referenceServerSliceAndProject(rawTicks, gaps, cursor, venue, minWon, cfg.nxtEnabled, cfg.venueScope, 70_500);
            expect(actual.kind).toBe("past");
            if (actual.kind !== "past") continue;
            expect(actual.venue).toBe(expected.venue);
            expect(actual.venueScope).toBe(expected.venueScope);
            expect(actual.previousClose).toBe(expected.previousClose);
            expect(actual.cumVolume).toBe(expected.cumVolume);
            if (expected.strength === null) {
              expect(actual.strength).toBeNull();
            } else {
              expect(actual.strength).toBeCloseTo(expected.strength, 9);
            }
            expect(
              actual.entries.map((entry) =>
                entry.kind === "gap"
                  ? ["gap", entry.fromSecond, entry.toSecond]
                  : ["trade", entry.secondOfDay, entry.price, entry.quantity, entry.side, entry.venue],
              ),
            ).toEqual(
              expected.entries.map((entry) =>
                entry.kind === "gap"
                  ? ["gap", entry.fromSecond, entry.toSecond]
                  : ["trade", entry.secondOfDay, entry.price, entry.quantity, entry.side, entry.venue],
              ),
            );
          }
        }
      }
    }
  });

  test("체결강도 추이는 고른 시각까지의 누적으로 만들고 마지막 값이 체결강도와 같다", () => {
    const trendOf = (cursor: WorkspaceReplayCursor, venue: Venue) => {
      const view = projectTradesReplay(cursor, { data: SAMPLE_DAY, isPending: false, isError: false }, venue, 0);
      if (view.kind !== "past") throw new Error(view.kind);
      expect(view.strengthTrend.at(-1)?.value ?? null).toBe(view.strength);
      return view.strengthTrend;
    };
    const combined = trendOf(POINTED, "combined");
    expect(combined.at(-1)).toEqual({ second: secAt(9, 12, 10), value: 200 });
    expect(new Set(combined.map((point) => Math.round(point.value)))).toEqual(new Set([500, 67, 200]));
    expect(trendOf(makePointed(9, 11), "combined").at(-1)).toEqual({ second: secAt(9, 10, 5), value: (10 / 15) * 100 });
    expect(new Set(trendOf(POINTED, "krx").map((point) => point.value))).toEqual(new Set([500]));
    expect(trendOf(makePointed(9, 1), "combined")).toEqual([]);
  });

  test("todayTradesRefreshDelayMs mirrors book replay refresh policy for today only", () => {
    const bar = barInterval(unixAt(9, 10), "5m");
    const nowMs = unixAt(10, 0, 0) * 1000;
    const nowSec = Math.floor(nowMs / 1000);
    const updatedAt = nowMs - 5_000;

    expect(
      todayTradesRefreshDelayMs(SAMPLE_DAY, bar, nowSec, secAt(9, 14, 59), unixAt(9, 14, 59), updatedAt, nowMs, 20_000),
    ).toBe(15_000);

    expect(
      todayTradesRefreshDelayMs(SAMPLE_DAY, bar, nowSec, secAt(9, 12, 10), unixAt(9, 12, 10), updatedAt, nowMs, 20_000),
    ).toBeNull();

    expect(
      todayTradesRefreshDelayMs(
        { ...SAMPLE_DAY, gaps: [[unixAt(9, 10), unixAt(9, 16)]] },
        bar,
        nowSec,
        secAt(9, 11, 0),
        unixAt(9, 11, 0),
        updatedAt,
        nowMs,
        20_000,
      ),
    ).toBe(15_000);

    expect(
      todayTradesRefreshDelayMs(SAMPLE_DAY, bar, unixAt(9, 12, 0), secAt(9, 14, 59), unixAt(9, 14, 59), updatedAt, nowMs, 20_000),
    ).toBeNull();
  });
});
