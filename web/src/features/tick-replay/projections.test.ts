import { describe, expect, test } from "vitest";
import type { ActiveTickReplayState } from "../../stores/replay";
import { REPLAY_REASON } from "../book-replay/replay";
import { tickScrubOverlayFor } from "../book-replay/replayControls";
import type { ReplayEngineFrame } from "../../replay/replayEngine";
import { kstMidnightUnix, type ReplaySession } from "../../replay/replayModel";
import { projectTickReplayBook, projectTickReplayProgram, projectTickReplayTrades, sameBookFrame, sameProgramFrame, sameTradesFrame } from "./projections";

const DATE = "20261125";
const DAY_START = kstMidnightUnix(DATE);

const SESSION: ReplaySession = {
  date: DATE,
  dayStartUnix: DAY_START,
  sessionStartSec: 540 * 60,
  sessionEndSec: 930 * 60,
  previousClose: 70_000,
  coveragePct: 100,
  tickStepOf: () => 100,
  books: [],
  frames: [],
  minutes: [],
  spans: [],
  gapWindows: [],
  singlePriceWindows: [],
};

function makeActive(overrides: Partial<ActiveTickReplayState> = {}): ActiveTickReplayState {
  return {
    kind: "tick",
    runId: 1,
    target: {
      date: DATE,
      start: { kind: "atSec", sec: 540 * 60 },
      autoPlay: false,
    },
    load: { kind: "ready" },
    session: SESSION,
    engine: null,
    isArchive: false,
    control: {
      playing: false,
      buffering: false,
      mode: { kind: "time", speed: 1, skipIdleMs: null },
      activeSecond: 540 * 60 + 10,
      loadedSpanCount: 1,
    },
    ...overrides,
  };
}

function makeFrame(overrides: Partial<ReplayEngineFrame> = {}): ReplayEngineFrame {
  return {
    cursorMs: (540 * 60 + 10) * 1_000,
    deltaMs: 250,
    playing: false,
    buffering: false,
    resolution: "tick",
    price: 71_100,
    dayOpen: 71_000,
    dayHigh: 71_100,
    dayLow: 71_000,
    cumVol: 900,
    cumVal: 63_980_000,
    vwap: 71_088,
    strength: 180,
    programBuyQty: 3_000,
    programSellQty: 400,
    programNetQty: 2_600,
    programNetAmtMillion: 185,
    recentProgramRows: [
      {
        key: "p-540-1",
        recvMs: (540 * 60 + 10) * 1_000,
        time: "09:00:10",
        price: 71_100,
        buyQty: 3_000,
        sellQty: 400,
        netQty: 2_600,
        netQtyChange: 1_400,
        netAmountMillionWon: 185,
      },
      {
        key: "p-540-0",
        recvMs: 540 * 60 * 1_000,
        time: "09:00:00",
        price: 71_000,
        buyQty: 1_500,
        sellQty: 300,
        netQty: 1_200,
        netQtyChange: 1_200,
        netAmountMillionWon: 85,
      },
    ],
    programTrend: [1_200, 2_600],
    inGap: false,
    singlePrice: false,
    formingBar: null,
    ladder: {
      rows: [
        { side: "ask", price: 71_200, quantity: 900, delta: -100, ratio: 0.5, rate: 1.71, wall: false, current: false, lastHit: null, tags: [], dimmed: false },
        { side: "ask", price: 71_100, quantity: 1_500, delta: 500, ratio: 0.8, rate: 1.57, wall: false, current: true, lastHit: "buy", tags: [], dimmed: false },
        { side: "bid", price: 71_000, quantity: 1_900, delta: 200, ratio: 1, rate: 1.43, wall: false, current: false, lastHit: null, tags: [], dimmed: false },
        { side: "bid", price: 70_900, quantity: 1_100, delta: 0, ratio: 0.6, rate: 1.29, wall: false, current: false, lastHit: null, tags: [], dimmed: false },
      ],
      totalAsk: 7_800,
      totalBid: 4_700,
      totalAskDelta: 200,
      totalBidDelta: 500,
      askPct: 62,
      bidPct: 38,
      obi: -0.25,
      spreadTicks: 1,
      spreadWon: 100,
      singlePrice: false,
      inGap: false,
    },
    cellFlashes: new Map(),
    hitRow: null,
    tradeSummary: { rows: [], totalMatching: 2, net1mQty: 900, whaleBuy: 1, whaleSell: 0 },
    recentTrades: [
      { key: "540-1", recvMs: (540 * 60 + 10) * 1_000, secondOfDay: 540 * 60 + 10, minute: 540, price: 71_100, quantity: 800, value: 56_880_000, side: "buy", whale: true, freshUntilMs: 0 },
      { key: "540-0", recvMs: (540 * 60 + 5) * 1_000, secondOfDay: 540 * 60 + 5, minute: 540, price: 71_000, quantity: 100, value: 7_100_000, side: "buy", whale: false, freshUntilMs: 0 },
    ],
    tradesVersion: 1,
    tradesResetVersion: 0,
    tradesAddedSeq: 2,
    tradesBackfilling: false,
    tradesScannedFromMin: null,
    hasMoreTrades: false,
    skipNotice: null,
    loadedSpans: [540],
    ...overrides,
  };
}

describe("창이 다시 그려야 하는 프레임", () => {
  const frame = makeFrame();
  const changes: Partial<ReplayEngineFrame>[] = [
    { cursorMs: frame.cursorMs + 1_000 },
    { buffering: true },
    { inGap: true },
    { price: 71_000 },
    { dayOpen: 70_900 },
    { dayHigh: 71_300 },
    { dayLow: 70_800 },
    { cumVol: 901 },
    { strength: 181 },
    { ladder: { ...frame.ladder, totalAsk: 1 } },
    { recentTrades: [], tradesVersion: 2 },
    { recentProgramRows: [] },
    { programTrend: [1] },
    { programNetQty: 1 },
    { programNetAmtMillion: 1 },
    { programBuyQty: 1 },
    { programSellQty: 1 },
  ];
  const active = makeActive();

  test.each([
    ["호가", sameBookFrame, (next: ReplayEngineFrame) => projectTickReplayBook(active, next)],
    ["체결", sameTradesFrame, (next: ReplayEngineFrame) => projectTickReplayTrades(active, next, 0)],
    ["프로그램", sameProgramFrame, (next: ReplayEngineFrame) => projectTickReplayProgram(active, next)],
  ] as const)("%s 창은 보이는 값이 바뀌면 그리고 같은 초의 커서 이동만으로는 그리지 않는다", (_name, same, project) => {
    expect(same(frame, { ...frame, cursorMs: frame.cursorMs + 16 })).toBe(true);
    for (const change of changes) {
      const next = { ...frame, ...change };
      if (JSON.stringify(project(next)) !== JSON.stringify(project(frame))) expect(same(frame, next), JSON.stringify(Object.keys(change))).toBe(false);
    }
  });
});

describe("tick-replay projections", () => {
  test("projects book levels sorted ascending asks and descending bids with deltas and archive scope", () => {
    const view = projectTickReplayBook(makeActive({ isArchive: true }), makeFrame());
    expect(view.kind).toBe("past");
    if (view.kind !== "past") return;
    expect(view.at).toBe(DAY_START + 540 * 60 + 10);
    expect(view.venueScope).toBe("krx_archive");
    expect(view.book.asks.map((l) => [l.price, l.quantity, l.change])).toEqual([
      [71_100, 1_500, 500],
      [71_200, 900, -100],
    ]);
    expect(view.book.bids.map((l) => [l.price, l.quantity, l.change])).toEqual([
      [71_000, 1_900, 200],
      [70_900, 1_100, 0],
    ]);
    expect(view.trades).toHaveLength(2);
    expect(view.lastPrice).toBe(71_100);
    expect(view.previousClose).toBe(70_000);
    expect(view.dayPrices).toEqual({ open: 71_000, high: 71_100, low: 71_000 });
  });

  test("projects null dayPrices before first trade in tick replay", () => {
    const view = projectTickReplayBook(
      makeActive(),
      makeFrame({ dayOpen: null, dayHigh: null, dayLow: null, price: null, recentTrades: [] }),
    );
    expect(view.kind).toBe("past");
    if (view.kind !== "past") return;
    expect(view.dayPrices).toEqual({ open: null, high: null, low: null });
  });

  test("filters trades by minWon and preserves strength, cumVolume, and archive scope", () => {
    const all = projectTickReplayTrades(makeActive(), makeFrame(), 0);
    expect(all.kind).toBe("past");
    if (all.kind !== "past") return;
    expect(all.entries).toHaveLength(2);
    expect(all.cumVolume).toBe(900);
    expect(all.strength).toBe(180);
    expect(all.venueScope).toBeUndefined();

    expect(all.strengthTrend).toEqual([{ second: 540 * 60 + 10, value: 180 }]);

    const big = projectTickReplayTrades(makeActive({ isArchive: true }), makeFrame(), 30_000_000);
    expect(big.kind).toBe("past");
    if (big.kind !== "past") return;
    expect(big.entries).toHaveLength(1);
    expect(big.venueScope).toBe("krx_archive");
    expect(big.venue).toBe("krx");
  });

  test("reverses program rows into ascending order and projects latest totals and trend", () => {
    const prog = projectTickReplayProgram(makeActive(), makeFrame());
    expect(prog.kind).toBe("past");
    if (prog.kind !== "past") return;
    expect(prog.rowCount).toBe(2);
    expect(prog.latest?.netQty).toBe(2_600);
    expect(prog.latest?.buyQty).toBe(3_000);
    expect(prog.latest?.sellQty).toBe(400);
    expect(prog.lines.map((l) => (l.kind === "row" ? l.row.time : "gap"))).toEqual(["09:00:00", "09:00:10"]);
    expect(prog.trend).toEqual([1_200, 2_600]);
  });

  test("returns none with gap or loading reason when unavailable", () => {
    const gapFrame = makeFrame({ inGap: true });
    expect(projectTickReplayBook(makeActive(), gapFrame)).toEqual({ kind: "none", reason: REPLAY_REASON.gap, at: DAY_START + 540 * 60 + 10 });
    expect(projectTickReplayTrades(makeActive(), gapFrame, 0)).toEqual({ kind: "none", reason: REPLAY_REASON.gap });
    expect(projectTickReplayProgram(makeActive(), gapFrame)).toEqual({ kind: "none", reason: REPLAY_REASON.gap });

    const loadingActive = makeActive({ load: { kind: "loading" }, session: null });
    expect(projectTickReplayBook(loadingActive, null)).toEqual({ kind: "none", reason: REPLAY_REASON.loading, at: DAY_START + 540 * 60 + 10 });
    expect(projectTickReplayTrades(loadingActive, null, 0)).toEqual({ kind: "none", reason: REPLAY_REASON.tradesLoading });
    expect(projectTickReplayProgram(loadingActive, null)).toEqual({ kind: "none", reason: REPLAY_REASON.programLoading });

    const edge = {
      kind: "before_earliest" as const,
      title: "이 날짜 이전 자료는 없습니다" as const,
      detail: "11/02부터 있습니다",
    };
    const programEdge = {
      kind: "before_earliest" as const,
      title: "이 날짜 이전 자료는 없습니다" as const,
      detail: "11/06부터 있습니다",
    };
    const emptyActive = makeActive({
      load: { kind: "empty", edge, programEdge },
      session: null,
    });
    expect(tickScrubOverlayFor(emptyActive, false)).toEqual({
      testId: "tick-replay-error",
      text: "이 날짜 이전 자료는 없습니다 · 11/02부터 있습니다",
    });
    expect(projectTickReplayBook(emptyActive, null)).toEqual({
      kind: "none",
      reason: "이 날짜 이전 자료는 없습니다 · 11/02부터 있습니다",
      edge,
      at: DAY_START + 540 * 60 + 10,
    });
    expect(projectTickReplayTrades(emptyActive, null, 0)).toEqual({
      kind: "none",
      reason: "이 날짜 이전 자료는 없습니다 · 11/02부터 있습니다",
      edge,
    });
    expect(projectTickReplayProgram(emptyActive, null)).toEqual({
      kind: "none",
      reason: "이 날짜 이전 자료는 없습니다 · 11/06부터 있습니다",
      edge: programEdge,
    });
    expect(tickScrubOverlayFor(loadingActive, true)).toEqual({
      testId: "tick-replay-buffering",
      text: "불러오는 중",
    });
    expect(
      tickScrubOverlayFor(
        makeActive({
          load: { kind: "ready" },
          control: {
            playing: false,
            buffering: true,
            mode: { kind: "time", speed: 1, skipIdleMs: null },
            activeSecond: 540 * 60 + 10,
            loadedSpanCount: 1,
          },
        }),
        true,
      ),
    ).toEqual({
      testId: "tick-replay-buffering",
      text: "불러오는 중",
    });
    expect(tickScrubOverlayFor(makeActive({ load: { kind: "ready" } }), true)).toEqual({
      testId: "tick-replay-ended",
      text: "끝 · Space 처음부터",
    });
    expect(tickScrubOverlayFor(makeActive({ load: { kind: "ready" } }), false)).toBeNull();
  });

  test("tick 끊긴 구간은 세션의 끊김 창에서 첫 분과 마지막 분을 준다", () => {
    const gapSession: ReplaySession = { ...SESSION, gapWindows: [{ startSec: 570 * 60, endSec: 586 * 60 }] };
    const gapSecond = 575 * 60 + 12;
    const view = projectTickReplayBook(
      makeActive({ session: gapSession, control: { ...makeActive().control, activeSecond: gapSecond } }),
      makeFrame({ inGap: true, cursorMs: gapSecond * 1_000 }),
    );
    expect(view).toEqual({
      kind: "none",
      reason: REPLAY_REASON.gap,
      at: DAY_START + gapSecond,
      gap: { startMinute: 570, endMinute: 585 },
    });
  });

  test("tick 1분이 안 되는 끊김도 그 분을 끊긴 구간으로 준다", () => {
    const shortGapSession: ReplaySession = { ...SESSION, gapWindows: [{ startSec: 570 * 60 + 10, endSec: 570 * 60 + 40 }] };
    const gapSecond = 570 * 60 + 20;
    const view = projectTickReplayBook(
      makeActive({ session: shortGapSession, control: { ...makeActive().control, activeSecond: gapSecond } }),
      makeFrame({ inGap: true, cursorMs: gapSecond * 1_000 }),
    );
    expect(view).toMatchObject({ kind: "none", reason: REPLAY_REASON.gap, gap: { startMinute: 570, endMinute: 570 } });
  });

  test("tick 끊김 창을 모르면 끊긴 구간 범위 없이 시각만 준다", () => {
    const view = projectTickReplayBook(makeActive(), makeFrame({ inGap: true }));
    expect(view).toEqual({ kind: "none", reason: REPLAY_REASON.gap, at: DAY_START + 540 * 60 + 10 });
  });

  test("세션이 없는 불러오는 중에도 tick 커서 시각을 준다", () => {
    const view = projectTickReplayBook(makeActive({ load: { kind: "loading" }, session: null }), null);
    expect(view).toMatchObject({ kind: "none", at: DAY_START + 540 * 60 + 10 });
  });
});
