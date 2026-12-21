import { describe, expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import { displayBars, type History } from "../chart/barFeed";
import { syncOp } from "../chart/indicators/sync";
import type { ReplayEngineFrame } from "./replayEngine";
import { kstMidnightUnix, type ReplayFrame, type ReplayMinutePoint, type ReplaySession } from "./replayModel";
import { evaluateArchiveBasis, isCompatiblePeriod, planTickReplayTransition, projectTickReplayBars } from "./chartBars";

const DATE = "20261125";
const DAY_START = kstMidnightUnix(DATE);
const PREV_DAY_START = DAY_START - 86_400;
const NEXT_DAY_START = DAY_START + 86_400;

function makeMinute(minute: number, o: number, h: number, l: number, c: number, volume: number): ReplayMinutePoint {
  return {
    minute,
    sec: minute * 60,
    open: o,
    high: h,
    low: l,
    close: c,
    volume,
    vwap: c,
    totalAsk: 1_000,
    totalBid: 1_000,
    obi: 0,
    strength: 100,
    programNetQty: null,
    programNetAmtMillion: null,
    inGap: false,
    singlePrice: false,
  };
}

function makeSession(minutes: readonly ReplayMinutePoint[], frames: readonly ReplayFrame[] = []): ReplaySession {
  return {
    date: DATE,
    dayStartUnix: DAY_START,
    sessionStartSec: 540 * 60,
    sessionEndSec: 930 * 60,
    previousClose: 70_000,
    coveragePct: 100,
    tickStepOf: () => 100,
    books: [],
    frames,
    minutes,
    spans: [],
    gapWindows: [],
    singlePriceWindows: [],
  };
}

function makeFrame(overrides: Partial<ReplayEngineFrame> = {}): ReplayEngineFrame {
  return {
    cursorMs: 540 * 60_000,
    deltaMs: 0,
    playing: false,
    buffering: false,
    resolution: "tick",
    price: null,
    dayOpen: null,
    dayHigh: null,
    dayLow: null,
    cumVol: 0,
    cumVal: 0,
    vwap: null,
    strength: 100,
    programBuyQty: null,
    programSellQty: null,
    programNetQty: null,
    programNetAmtMillion: null,
    recentProgramRows: [],
    programTrend: [],
    inGap: false,
    singlePrice: false,
    formingBar: null,
    ladder: {
      rows: [],
      totalAsk: 0,
      totalBid: 0,
      totalAskDelta: 0,
      totalBidDelta: 0,
      askPct: 50,
      bidPct: 50,
      obi: 0,
      spreadTicks: null,
      spreadWon: null,
      singlePrice: false,
      inGap: false,
    },
    cellFlashes: new Map(),
    hitRow: null,
    tradeSummary: { rows: [], totalMatching: 0, net1mQty: 0, whaleBuy: 0, whaleSell: 0 },
    recentTrades: [],
    tradesVersion: 0,
    tradesResetVersion: 0,
    tradesAddedSeq: 0,
    tradesBackfilling: false,
    tradesScannedFromMin: null,
    hasMoreTrades: false,
    skipNotice: null,
    loadedSpans: [],
    ...overrides,
  };
}

describe("projectTickReplayBars", () => {
  const minutes = [
    makeMinute(540, 71_000, 71_200, 70_900, 71_100, 500),
    makeMinute(541, 71_100, 71_400, 71_000, 71_300, 600),
    makeMinute(542, 71_300, 71_500, 71_200, 71_400, 700),
    makeMinute(543, 71_400, 71_800, 71_300, 71_700, 800),
    makeMinute(544, 71_700, 71_900, 71_600, 71_800, 900),
    makeMinute(545, 71_800, 72_500, 71_700, 72_400, 1_500),
  ];
  const session = makeSession(minutes);

  test("hides future minutes and does not leak end-of-minute checkpoint OHLC before first trade", () => {
    const result = projectTickReplayBars({
      session,
      frame: makeFrame({ cursorMs: 540 * 60_000, formingBar: null }),
      period: "1m",
      priorBars: [],
      regularHoursOnly: false,
      isArchive: false,
    });
    expect(result.bars).toEqual([]);
    expect(result.current).toBeNull();
  });

  test("grows forming candle OHLCV per tick on current minute while hiding future bars", () => {
    const tick1 = projectTickReplayBars({
      session,
      frame: makeFrame({
        cursorMs: 541 * 60_000 + 10_000,
        formingBar: { minute: 541, open: 71_100, high: 71_150, low: 71_100, close: 71_150, volume: 120 },
      }),
      period: "1m",
      priorBars: [],
      regularHoursOnly: false,
      isArchive: false,
    });
    expect(tick1.bars).toEqual([{ t: DAY_START + 540 * 60, o: 71_000, h: 71_200, l: 70_900, c: 71_100, v: 500 }]);
    expect(tick1.current).toEqual({ t: DAY_START + 541 * 60, o: 71_100, h: 71_150, l: 71_100, c: 71_150, v: 120 });

    const tick2 = projectTickReplayBars({
      session,
      frame: makeFrame({
        cursorMs: 541 * 60_000 + 35_000,
        formingBar: { minute: 541, open: 71_100, high: 71_350, low: 71_050, close: 71_300, volume: 420 },
      }),
      period: "1m",
      priorBars: [],
      regularHoursOnly: false,
      isArchive: false,
    });
    expect(tick2.bars).toHaveLength(1);
    expect(tick2.current).toEqual({ t: DAY_START + 541 * 60, o: 71_100, h: 71_350, l: 71_050, c: 71_300, v: 420 });
  });

  test("re-aggregates cleanly across 1m, 3m, 5m, and 15m preserving exact cursor time", () => {
    const frame = makeFrame({
      cursorMs: 544 * 60_000 + 20_000,
      formingBar: { minute: 544, open: 71_700, high: 71_750, low: 71_650, close: 71_750, volume: 100 },
    });

    const p1 = projectTickReplayBars({ session, frame, period: "1m", priorBars: [], regularHoursOnly: false, isArchive: false });
    expect(p1.bars).toHaveLength(4);
    expect(p1.current).toEqual({ t: DAY_START + 544 * 60, o: 71_700, h: 71_750, l: 71_650, c: 71_750, v: 100 });

    const p3 = projectTickReplayBars({ session, frame, period: "3m", priorBars: [], regularHoursOnly: false, isArchive: false });
    expect(p3.bars).toEqual([{ t: DAY_START + 540 * 60, o: 71_000, h: 71_500, l: 70_900, c: 71_400, v: 1_800 }]);
    expect(p3.current).toEqual({ t: DAY_START + 543 * 60, o: 71_400, h: 71_800, l: 71_300, c: 71_750, v: 900 });

    const p5 = projectTickReplayBars({ session, frame, period: "5m", priorBars: [], regularHoursOnly: false, isArchive: false });
    expect(p5.bars).toEqual([]);
    expect(p5.current).toEqual({ t: DAY_START + 540 * 60, o: 71_000, h: 71_800, l: 70_900, c: 71_750, v: 2_700 });

    const p15 = projectTickReplayBars({ session, frame, period: "15m", priorBars: [], regularHoursOnly: false, isArchive: false });
    expect(p15.bars).toEqual([]);
    expect(p15.current).toEqual({ t: DAY_START + 540 * 60, o: 71_000, h: 71_800, l: 70_900, c: 71_750, v: 2_700 });
  });

  test("preserves prior-day bars for non-archive and matched archive sessions, omitting other days only on archive basis mismatch", () => {
    const priorBars: Bar[] = [
      { t: PREV_DAY_START + 8 * 3600 + 30 * 60, o: 69_000, h: 69_100, l: 68_900, c: 69_050, v: 100 },
      { t: PREV_DAY_START + 15 * 3600 + 25 * 60, o: 69_900, h: 70_100, l: 69_800, c: 70_000, v: 300 },
      { t: DAY_START + 9 * 3600, o: 99_999, h: 99_999, l: 99_999, c: 99_999, v: 999 },
      { t: NEXT_DAY_START + 9 * 3600, o: 72_500, h: 72_800, l: 72_400, c: 72_700, v: 400 },
    ];
    const frame = makeFrame({
      cursorMs: 540 * 60_000 + 15_000,
      formingBar: { minute: 540, open: 71_000, high: 71_000, low: 71_000, close: 71_000, volume: 50 },
    });

    const normal = projectTickReplayBars({ session, frame, period: "1m", priorBars, regularHoursOnly: false, isArchive: false });
    expect(normal.bars.map((b) => b.t)).toEqual([priorBars[0]!.t, priorBars[1]!.t]);
    expect(normal.current?.c).toBe(71_000);
    expect(normal.archiveBasis).toEqual({ kind: "not_archive" });
    expect(normal.futureBars.at(-1)?.t).toBe(priorBars[3]!.t);

    const regularOnly = projectTickReplayBars({ session, frame, period: "1m", priorBars, regularHoursOnly: true, isArchive: false });
    expect(regularOnly.bars.map((b) => b.t)).toEqual([priorBars[1]!.t]);

    const archiveMatched = projectTickReplayBars({ session, frame, period: "1m", priorBars, regularHoursOnly: false, isArchive: true });
    expect(archiveMatched.archiveBasis).toEqual({ kind: "matched" });
    expect(archiveMatched.bars.map((b) => b.t)).toEqual([priorBars[0]!.t, priorBars[1]!.t]);
    expect(archiveMatched.futureBars.at(-1)?.t).toBe(priorBars[3]!.t);

    for (const period of ["3m", "30m"] as const) {
      const multi = projectTickReplayBars({
        session,
        frame,
        period,
        priorBars,
        priorPeriod: "1m",
        regularHoursOnly: false,
        isArchive: true,
      });
      expect(multi.archiveBasis).toEqual({ kind: "matched" });
      expect(multi.bars.length).toBeGreaterThan(0);
      expect(multi.futureBars.some((b) => b.t >= NEXT_DAY_START)).toBe(true);
    }

    const mismatchedSession: ReplaySession = { ...session, previousClose: 35_000 };
    const archiveMismatch = projectTickReplayBars({
      session: mismatchedSession,
      frame,
      period: "1m",
      priorBars,
      regularHoursOnly: false,
      isArchive: true,
    });
    expect(archiveMismatch.archiveBasis).toEqual({
      kind: "mismatched",
      archivePrevClose: 35_000,
      chartPrevClose: 70_000,
    });
    expect(archiveMismatch.bars).toEqual([]);
    expect(archiveMismatch.current?.c).toBe(71_000);
    expect(archiveMismatch.futureBars.every((b) => b.t < NEXT_DAY_START)).toBe(true);
  });

  test("evaluates archive price basis across non-archive, matched, null prevClose, mismatched, and combined NXT after-hours drift cases", () => {
    const prior: Bar[] = [{ t: PREV_DAY_START + 929 * 60, o: 69_900, h: 70_100, l: 69_800, c: 70_000, v: 300 }];
    expect(evaluateArchiveBasis(false, 35_000, prior, DAY_START)).toEqual({ kind: "not_archive" });
    expect(evaluateArchiveBasis(true, 70_000, prior, DAY_START)).toEqual({ kind: "matched" });
    expect(evaluateArchiveBasis(true, null, prior, DAY_START)).toEqual({ kind: "matched" });
    expect(evaluateArchiveBasis(true, 35_000, [], DAY_START)).toEqual({ kind: "matched" });
    expect(evaluateArchiveBasis(true, 35_000, prior, DAY_START)).toEqual({
      kind: "mismatched",
      archivePrevClose: 35_000,
      chartPrevClose: 70_000,
    });

    const priorWithAfterHours: Bar[] = [
      { t: PREV_DAY_START + 929 * 60, o: 69_900, h: 70_100, l: 69_800, c: 70_000, v: 300 },
      { t: PREV_DAY_START + 19 * 3600 + 55 * 60, o: 70_200, h: 70_500, l: 70_100, c: 70_400, v: 150 },
    ];
    expect(evaluateArchiveBasis(true, 70_000, priorWithAfterHours, DAY_START)).toEqual({ kind: "matched" });
    expect(evaluateArchiveBasis(true, 70_400, priorWithAfterHours, DAY_START)).toEqual({ kind: "matched" });
    expect(evaluateArchiveBasis(true, 35_000, priorWithAfterHours, DAY_START)).toEqual({
      kind: "mismatched",
      archivePrevClose: 35_000,
      chartPrevClose: 70_000,
    });
  });

  test("keeps formingFull constant while current grows across two timestamps in the same minute", () => {
    const t1 = projectTickReplayBars({
      session,
      frame: makeFrame({
        cursorMs: 541 * 60_000 + 10_000,
        formingBar: { minute: 541, open: 71_100, high: 71_150, low: 71_100, close: 71_150, volume: 120 },
      }),
      period: "1m",
      priorBars: [],
      regularHoursOnly: false,
      isArchive: false,
      futureMode: "dim",
    });
    const t2 = projectTickReplayBars({
      session,
      frame: makeFrame({
        cursorMs: 541 * 60_000 + 45_000,
        formingBar: { minute: 541, open: 71_100, high: 71_350, low: 71_050, close: 71_250, volume: 420 },
      }),
      period: "1m",
      priorBars: [],
      regularHoursOnly: false,
      isArchive: false,
      futureMode: "dim",
    });
    const expectedFull: Bar = { t: DAY_START + 541 * 60, o: 71_100, h: 71_400, l: 71_000, c: 71_300, v: 600 };
    expect(t1.formingFull).toEqual(expectedFull);
    expect(t2.formingFull).toEqual(expectedFull);
    expect(t1.current?.c).toBe(71_150);
    expect(t2.current?.c).toBe(71_250);
    expect(t1.current?.v).toBe(120);
    expect(t2.current?.v).toBe(420);
    expect(t1.dimAfterT).toBe(DAY_START + 541 * 60);
    expect(t1.knownCount).toBe(2);
    expect(t1.dimmedCount).toBe(4);
    expect(t1.displayBars).toHaveLength(6);
    expect(t1.fullBars[1]).toEqual(expectedFull);
  });

  test("switches between dim and hide futureMode while preserving prior-day bars in both modes", () => {
    const priorAndNext: Bar[] = [
      { t: PREV_DAY_START + 929 * 60, o: 69_900, h: 70_100, l: 69_800, c: 70_000, v: 300 },
      { t: NEXT_DAY_START + 540 * 60, o: 72_500, h: 72_800, l: 72_400, c: 72_700, v: 400 },
    ];
    const frame = makeFrame({ cursorMs: 540 * 60_000, formingBar: null });

    const dim = projectTickReplayBars({
      session,
      frame,
      period: "1m",
      priorBars: priorAndNext,
      regularHoursOnly: false,
      isArchive: false,
      futureMode: "dim",
    });
    expect(dim.bars).toHaveLength(1);
    expect(dim.current).toBeNull();
    expect(dim.formingFull?.t).toBe(DAY_START + 540 * 60);
    expect(dim.futureBars).toHaveLength(6);
    expect(dim.displayBars).toHaveLength(8);
    expect(dim.knownCount).toBe(1);
    expect(dim.dimmedCount).toBe(7);
    expect(dim.dimAfterT).toBe(priorAndNext[0]!.t);
    expect(dim.cursorBarT).toBe(DAY_START + 540 * 60);

    const hide = projectTickReplayBars({
      session,
      frame,
      period: "1m",
      priorBars: priorAndNext,
      regularHoursOnly: false,
      isArchive: false,
      futureMode: "hide",
    });
    expect(hide.bars).toHaveLength(1);
    expect(hide.current).toBeNull();
    expect(hide.futureBars).toEqual([]);
    expect(hide.displayBars).toHaveLength(1);
    expect(hide.knownCount).toBe(1);
    expect(hide.dimmedCount).toBe(0);
    expect(hide.cursorBarT).toBe(priorAndNext[0]!.t);
  });

  test("aggregates minute_only trades up to curSec and falls back to checkpoint at second 59", () => {
    const frames: ReplayFrame[] = [
      {
        t: 540 * 60 + 10,
        minute: 540,
        price: 71_000,
        open: 71_000,
        high: 71_000,
        low: 71_000,
        inGap: false,
        singlePrice: false,
        asks: [],
        bids: [],
        totalAsk: 0,
        totalBid: 0,
        bookIndex: 0,
        trade: { key: "t1", secondOfDay: 540 * 60 + 10, minute: 540, price: 71_000, quantity: 30, value: 2_130_000, side: "buy", whale: false },
        strength: 100,
        cumVol: 30,
        cumVal: 2_130_000,
        programNetQty: null,
        programNetAmtMillion: null,
      },
      {
        t: 540 * 60 + 40,
        minute: 540,
        price: 71_200,
        open: 71_000,
        high: 71_200,
        low: 71_000,
        inGap: false,
        singlePrice: false,
        asks: [],
        bids: [],
        totalAsk: 0,
        totalBid: 0,
        bookIndex: 0,
        trade: { key: "t2", secondOfDay: 540 * 60 + 40, minute: 540, price: 71_200, quantity: 70, value: 4_984_000, side: "buy", whale: false },
        strength: 100,
        cumVol: 100,
        cumVal: 7_114_000,
        programNetQty: null,
        programNetAmtMillion: null,
      },
    ];
    const minuteSession = makeSession(minutes, frames);

    const mid = projectTickReplayBars({
      session: minuteSession,
      frame: makeFrame({ cursorMs: (540 * 60 + 20) * 1_000, resolution: "minute_only" }),
      period: "1m",
      priorBars: [],
      regularHoursOnly: false,
      isArchive: false,
    });
    expect(mid.current).toEqual({ t: DAY_START + 540 * 60, o: 71_000, h: 71_000, l: 71_000, c: 71_000, v: 30 });

    const endOfMin1 = projectTickReplayBars({
      session: minuteSession,
      frame: makeFrame({ cursorMs: (541 * 60 + 59) * 1_000, resolution: "minute_only" }),
      period: "1m",
      priorBars: [],
      regularHoursOnly: false,
      isArchive: false,
    });
    expect(endOfMin1.bars).toHaveLength(1);
    expect(endOfMin1.current).toEqual({ t: DAY_START + 541 * 60, o: 71_100, h: 71_400, l: 71_000, c: 71_300, v: 600 });
  });

  test("re-aggregates compatible prior-day bars on coarser period switch and drops incompatible finer switches", () => {
    const prevDayStart = DAY_START - 86_400;
    const prior1m: Bar[] = [
      { t: prevDayStart + 540 * 60, o: 69_000, h: 69_500, l: 68_900, c: 69_200, v: 100 },
      { t: prevDayStart + 541 * 60, o: 69_200, h: 69_800, l: 69_100, c: 69_600, v: 250 },
      { t: prevDayStart + 545 * 60, o: 69_600, h: 69_900, l: 69_400, c: 69_700, v: 300 },
    ];
    const session = makeSession([makeMinute(540, 71_000, 71_200, 70_900, 71_100, 400)]);
    const frame = makeFrame({
      cursorMs: (540 * 60 + 20) * 1_000,
      formingBar: { minute: 540, open: 71_000, high: 71_100, low: 71_000, close: 71_100, volume: 120 },
    });

    const res5m = projectTickReplayBars({
      session,
      frame,
      period: "5m",
      priorBars: prior1m,
      priorPeriod: "1m",
      regularHoursOnly: false,
      isArchive: false,
    });
    expect(res5m.bars).toEqual([
      { t: prevDayStart + 540 * 60, o: 69_000, h: 69_800, l: 68_900, c: 69_600, v: 350 },
      { t: prevDayStart + 545 * 60, o: 69_600, h: 69_900, l: 69_400, c: 69_700, v: 300 },
    ]);
    expect(res5m.current).toEqual({ t: DAY_START + 540 * 60, o: 71_000, h: 71_100, l: 71_000, c: 71_100, v: 120 });

    const resIncompatible = projectTickReplayBars({
      session,
      frame,
      period: "1m",
      priorBars: res5m.bars,
      priorPeriod: "5m",
      regularHoursOnly: false,
      isArchive: false,
    });
    expect(resIncompatible.bars).toEqual([]);
    expect(resIncompatible.current).toEqual({ t: DAY_START + 540 * 60, o: 71_000, h: 71_100, l: 71_000, c: 71_100, v: 120 });
  });

  test("omits flat zero-volume candles for collection-gap minutes", () => {
    const gapPoint: ReplayMinutePoint = {
      ...makeMinute(541, 71_100, 71_100, 71_100, 71_100, 0),
      inGap: true,
    };
    const session = makeSession([
      makeMinute(540, 71_000, 71_200, 70_900, 71_100, 400),
      gapPoint,
      makeMinute(542, 71_200, 71_500, 71_100, 71_400, 300),
    ]);
    const res = projectTickReplayBars({
      session,
      frame: makeFrame({
        cursorMs: (542 * 60 + 30) * 1_000,
        formingBar: { minute: 542, open: 71_200, high: 71_300, low: 71_200, close: 71_300, volume: 80 },
      }),
      period: "1m",
      priorBars: [],
      regularHoursOnly: false,
      isArchive: false,
    });
    expect(res.bars.map((b) => b.t)).toEqual([DAY_START + 540 * 60]);
    expect(res.current).toEqual({ t: DAY_START + 542 * 60, o: 71_200, h: 71_300, l: 71_200, c: 71_300, v: 80 });
  });

  test("applies per-date tradingHours across prior normal-day bars and CSAT delayed-open session minutes when regularHoursOnly is true", () => {
    const csatDate = "20261119";
    const csatDayStart = kstMidnightUnix(csatDate);
    const prevNormalDayStart = kstMidnightUnix("20261118");
    const tradingHours = { "20261119": { openMinute: 600, closeMinute: 990 } };
    const priorBars: Bar[] = [
      { t: prevNormalDayStart + 8 * 3600 + 50 * 60, o: 69_000, h: 69_100, l: 68_900, c: 69_050, v: 100 },
      { t: prevNormalDayStart + 9 * 3600, o: 69_500, h: 69_600, l: 69_400, c: 69_550, v: 200 },
      { t: prevNormalDayStart + 16 * 3600, o: 69_900, h: 70_000, l: 69_800, c: 69_950, v: 300 },
    ];
    const csatSession: ReplaySession = {
      ...makeSession([
        makeMinute(570, 70_000, 70_100, 69_900, 70_050, 100),
        makeMinute(600, 71_000, 71_200, 70_900, 71_100, 500),
        makeMinute(990, 72_000, 72_100, 71_900, 72_050, 400),
        makeMinute(991, 73_000, 73_100, 72_900, 73_050, 200),
      ]),
      date: csatDate,
      dayStartUnix: csatDayStart,
      sessionStartSec: 600 * 60,
      sessionEndSec: 990 * 60,
    };

    const res = projectTickReplayBars({
      session: csatSession,
      frame: makeFrame({
        cursorMs: 991 * 60_000 + 30_000,
        formingBar: { minute: 991, open: 73_000, high: 73_100, low: 72_900, close: 73_050, volume: 200 },
      }),
      period: "1m",
      priorBars,
      regularHoursOnly: true,
      isArchive: false,
      tradingHours,
    });

    expect(res.bars.map((b) => b.t)).toEqual([
      prevNormalDayStart + 9 * 3600,
      csatDayStart + 600 * 60,
      csatDayStart + 990 * 60,
    ]);
    expect(res.current).toBeNull();
  });
});

describe("planTickReplayTransition", () => {
  const barAt = (min: number, close: number, volume = 100): Bar => ({
    t: DAY_START + min * 60,
    o: close,
    h: close,
    l: close,
    c: close,
    v: volume,
  });

  test("skips unchanged frames, preserves confirmed bar references, and emits confirm before preview across minute boundaries without create resets", () => {
    const prior1: Bar = { t: PREV_DAY_START + 928 * 60, o: 70_000, h: 70_100, l: 69_900, c: 70_000, v: 400 };
    const prior2: Bar = { t: PREV_DAY_START + 929 * 60, o: 70_000, h: 70_200, l: 70_000, c: 70_200, v: 500 };

    let history: History | null = null;
    let display: Bar[] = [];
    let indicatorDisplay: Bar[] = [];
    let committedT: number | null = null;
    const ops: string[] = [];

    const apply = (nextBars: Bar[], nextCurrent: Bar | null, refit = false) => {
      const plan = planTickReplayTransition({
        prevHistory: history,
        prevBars: display,
        nextBars,
        nextCurrent,
        nextBefore: null,
        refit,
        preserveRange: false,
      });
      history = plan.history;
      if (plan.kind === "noop") return plan;
      display = plan.bars;
      if (plan.kind === "reset") {
        indicatorDisplay = displayBars(plan.history);
        committedT = plan.history.bars.at(-1)?.t ?? null;
        ops.push("reset");
        return plan;
      }
      for (const step of plan.steps) {
        const nextIndDisplay = displayBars(step.history);
        const op = syncOp(indicatorDisplay, nextIndDisplay, step.bar, step.kind, committedT);
        ops.push(op);
        expect(op).not.toBe("create");
        indicatorDisplay = nextIndDisplay;
        if (op === "confirm") committedT = step.bar.t;
      }
      return plan;
    };

    expect(apply([prior1, prior2], null, true).kind).toBe("reset");
    expect(ops).toEqual(["reset"]);

    expect(apply([{ ...prior1 }, { ...prior2 }], null).kind).toBe("noop");
    expect(ops).toEqual(["reset"]);

    expect(apply([{ ...prior1 }, { ...prior2 }], barAt(540, 71_000, 100)).kind).toBe("tail");
    expect(ops).toEqual(["reset", "preview"]);

    expect(apply([{ ...prior1 }, { ...prior2 }], barAt(540, 71_200, 300)).kind).toBe("tail");
    expect(ops).toEqual(["reset", "preview", "preview"]);

    expect(apply([{ ...prior1 }, { ...prior2 }], barAt(540, 71_200, 300)).kind).toBe("noop");
    expect(ops).toEqual(["reset", "preview", "preview"]);

    expect(apply([{ ...prior1 }, { ...prior2 }, barAt(540, 71_200, 300)], null).kind).toBe("tail");
    expect(ops).toEqual(["reset", "preview", "preview", "confirm"]);

    expect(apply([{ ...prior1 }, { ...prior2 }, barAt(540, 71_200, 300)], null).kind).toBe("noop");
    expect(ops).toEqual(["reset", "preview", "preview", "confirm"]);

    expect(apply([{ ...prior1 }, { ...prior2 }, barAt(540, 71_200, 300)], barAt(541, 71_300, 50)).kind).toBe("tail");
    expect(ops).toEqual(["reset", "preview", "preview", "confirm", "preview"]);

    expect(
      apply(
        [{ ...prior1 }, { ...prior2 }, barAt(540, 71_200, 300), barAt(541, 71_350, 200)],
        barAt(542, 71_400, 80),
      ).kind,
    ).toBe("tail");
    expect(ops).toEqual(["reset", "preview", "preview", "confirm", "preview", "confirm", "preview"]);

    expect(
      apply(
        [
          { ...prior1 },
          { ...prior2 },
          barAt(540, 71_200, 300),
          barAt(541, 71_350, 200),
          barAt(542, 71_450, 150),
          barAt(543, 71_500, 120),
        ],
        barAt(544, 71_600, 90),
      ).kind,
    ).toBe("tail");
    expect(ops).toEqual([
      "reset",
      "preview",
      "preview",
      "confirm",
      "preview",
      "confirm",
      "preview",
      "confirm",
      "confirm",
      "preview",
    ]);

    expect(apply([{ ...prior1 }, { ...prior2 }], barAt(540, 71_000, 100)).kind).toBe("reset");
  });

  test("120분·240분 호환성과 KST 자정 기준 봉 집계를 계산한다", () => {
    expect(isCompatiblePeriod("60m", "120m")).toBe(true);
    expect(isCompatiblePeriod("60m", "240m")).toBe(true);
    expect(isCompatiblePeriod("120m", "240m")).toBe(true);
    expect(isCompatiblePeriod("240m", "120m")).toBe(false);

    const session = makeSession([
      makeMinute(540, 70_000, 71_000, 69_500, 70_500, 100),
      makeMinute(600, 70_500, 72_000, 70_000, 71_500, 200),
      makeMinute(720, 71_500, 73_000, 71_000, 72_500, 300),
    ]);
    const proj120 = projectTickReplayBars({
      session,
      frame: makeFrame({ cursorMs: 721 * 60_000 }),
      period: "120m",
      priorBars: [],
      regularHoursOnly: false,
      isArchive: true,
    });
    expect(proj120.bars.map((b) => b.t)).toEqual([DAY_START + 480 * 60, DAY_START + 600 * 60]);
    expect(proj120.current?.t).toBe(DAY_START + 720 * 60);

    const proj240 = projectTickReplayBars({
      session,
      frame: makeFrame({ cursorMs: 721 * 60_000 }),
      period: "240m",
      priorBars: [],
      regularHoursOnly: false,
      isArchive: true,
    });
    expect(proj240.bars).toEqual([
      { t: DAY_START + 480 * 60, o: 70_000, h: 72_000, l: 69_500, c: 71_500, v: 300 },
    ]);
    expect(proj240.current?.t).toBe(DAY_START + 720 * 60);
  });

  test("120분·240분 정규장 전용 재생은 전일 08:00 봉과 장중 09:00~11:59 분을 유지하고 15:31~15:59 분을 제외한다", () => {
    const prior120: Bar[] = [
      { t: PREV_DAY_START + 480 * 60, o: 68_000, h: 68_500, l: 67_900, c: 68_400, v: 120 },
      { t: PREV_DAY_START + 840 * 60, o: 69_500, h: 70_100, l: 69_400, c: 70_000, v: 200 },
      { t: PREV_DAY_START + 960 * 60, o: 70_200, h: 70_400, l: 70_100, c: 70_300, v: 50 },
    ];
    const prior240: Bar[] = [
      { t: PREV_DAY_START + 480 * 60, o: 68_000, h: 69_000, l: 67_900, c: 68_800, v: 300 },
      { t: PREV_DAY_START + 720 * 60, o: 68_800, h: 70_100, l: 68_700, c: 70_000, v: 400 },
      { t: PREV_DAY_START + 960 * 60, o: 70_200, h: 70_400, l: 70_100, c: 70_300, v: 50 },
    ];
    const prior60: Bar[] = [
      { t: PREV_DAY_START + 480 * 60, o: 67_000, h: 67_500, l: 66_900, c: 67_400, v: 40 },
      { t: PREV_DAY_START + 540 * 60, o: 68_000, h: 68_500, l: 67_900, c: 68_400, v: 120 },
      { t: PREV_DAY_START + 900 * 60, o: 69_500, h: 70_100, l: 69_400, c: 70_000, v: 200 },
      { t: PREV_DAY_START + 960 * 60, o: 70_200, h: 70_400, l: 70_100, c: 70_300, v: 50 },
    ];
    const replaySession = makeSession([
      makeMinute(510, 69_000, 69_200, 68_800, 69_100, 80),
      makeMinute(540, 70_000, 71_000, 69_500, 70_500, 100),
      makeMinute(719, 70_500, 72_000, 70_000, 71_500, 200),
      makeMinute(720, 71_500, 73_000, 71_000, 72_500, 300),
      makeMinute(930, 72_500, 73_200, 72_400, 73_000, 400),
      makeMinute(935, 80_000, 81_000, 79_000, 80_500, 999),
    ]);
    const endFrame = makeFrame({ cursorMs: 960 * 60_000 });

    const proj120 = projectTickReplayBars({
      session: replaySession,
      frame: endFrame,
      period: "120m",
      priorBars: prior120,
      priorPeriod: "120m",
      regularHoursOnly: true,
      isArchive: false,
    });
    expect(proj120.bars.map((b) => b.t)).toEqual([
      PREV_DAY_START + 480 * 60,
      PREV_DAY_START + 840 * 60,
      DAY_START + 480 * 60,
      DAY_START + 600 * 60,
      DAY_START + 720 * 60,
      DAY_START + 840 * 60,
    ]);
    expect(proj120.bars[2]).toEqual({ t: DAY_START + 480 * 60, o: 70_000, h: 71_000, l: 69_500, c: 70_500, v: 100 });
    expect(proj120.bars[5]).toEqual({ t: DAY_START + 840 * 60, o: 72_500, h: 73_200, l: 72_400, c: 73_000, v: 400 });

    const proj240 = projectTickReplayBars({
      session: replaySession,
      frame: endFrame,
      period: "240m",
      priorBars: prior240,
      priorPeriod: "240m",
      regularHoursOnly: true,
      isArchive: false,
    });
    expect(proj240.bars.map((b) => b.t)).toEqual([
      PREV_DAY_START + 480 * 60,
      PREV_DAY_START + 720 * 60,
      DAY_START + 480 * 60,
      DAY_START + 720 * 60,
    ]);
    expect(proj240.bars[2]).toEqual({ t: DAY_START + 480 * 60, o: 70_000, h: 72_000, l: 69_500, c: 71_500, v: 300 });
    expect(proj240.bars[3]).toEqual({ t: DAY_START + 720 * 60, o: 71_500, h: 73_200, l: 71_000, c: 73_000, v: 700 });

    const rolled240 = projectTickReplayBars({
      session: replaySession,
      frame: endFrame,
      period: "240m",
      priorBars: prior60,
      priorPeriod: "60m",
      regularHoursOnly: true,
      isArchive: false,
    });
    expect(rolled240.bars.slice(0, 2)).toEqual([
      { t: PREV_DAY_START + 480 * 60, o: 68_000, h: 68_500, l: 67_900, c: 68_400, v: 120 },
      { t: PREV_DAY_START + 720 * 60, o: 69_500, h: 70_100, l: 69_400, c: 70_000, v: 200 },
    ]);
  });
});
