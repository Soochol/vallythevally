import { expect, test } from "vitest";
import type { FeedTrade } from "../api/generated/FeedTrade";
import type { TradeTape } from "../api/generated/TradeTape";
import type { TradeTapeOlder } from "../api/generated/TradeTapeOlder";
import type { Venue } from "../api/generated/Venue";
import { cumulativeDayVolume, cumulativeQuantity, emptyTape, heldRowCount, MAX_HELD_ROWS, MAX_SECOND_OF_DAY, MAX_TAPE_ROWS, minAmountWon, pendingTradeCount, recentBuySell, syncDayVolumeAnchor, tapeReducer, visibleEntries, type TapeAction, type TapeState } from "./tradeTape";

const DAY = Date.UTC(2026, 10, 9) / 1000 - 9 * 3600;
const at = (hhmmss: string): number => {
  const [h, m, s] = hhmmss.split(":").map(Number);
  return DAY + h! * 3600 + m! * 60 + s!;
};

const print = (time: string, price: number, quantity: number, exchange: Venue | null = "krx", strength?: number) =>
  ({ time, price, quantity, exchange, ...(strength === undefined ? {} : { strength }) });
const tapeOf = (trades: TradeTape["trades"], venue: Venue = "combined"): TradeTape => ({ symbol: "005930", venue, trades, skippedRows: 0 });
const live = (t: string, price: number, qty: number, venue: Venue | null = "krx", strength: number | null = null, sameTimeRatio?: number): FeedTrade => ({ t: at(t), price, qty, venue, strength, ...(sameTimeRatio === undefined ? {} : { sameTimeRatio }) });
const run = (...actions: TapeAction[]) => actions.reduce(tapeReducer, emptyTape);
const times = (state: ReturnType<typeof run>, venue: Venue = "combined", minWon = 0) =>
  visibleEntries(state, venue, minWon).entries.flatMap((e) => (e.kind === "trade" ? [`${e.origin[0]}${e.price}`] : ["gap"]));

test("조회와 실시간이 겹치면 첫 실시간 체결 시각 이상인 조회 행은 버리고 실시간만 남긴다", () => {
  const history = tapeOf([print("10:00:03", 103, 1), print("10:00:02", 102, 1), print("10:00:01", 101, 1)]);
  const afterLive = run({ type: "history", tape: history }, { type: "live", trades: [live("10:00:02", 202, 5)], receivedAt: 0 });
  expect(times(afterLive)).toEqual(["l202", "h101"]);
  const liveFirst = run({ type: "live", trades: [live("10:00:02", 202, 5)], receivedAt: 0 }, { type: "history", tape: history });
  expect(times(liveFirst)).toEqual(["l202", "h101"]);
});

test("조회가 두 번 들어오면 뒤의 것으로 바뀌고 실시간 행과 겹치지 않는다", () => {
  const firstPage = tapeOf([print("10:00:03", 103, 1)]);
  const full = tapeOf([print("10:00:03", 103, 1), print("10:00:02", 102, 1), print("10:00:01", 101, 1)]);
  expect(times(run({ type: "history", tape: firstPage }, { type: "history", tape: full }))).toEqual(["h103", "h102", "h101"]);
  const withLive = run({ type: "live", trades: [live("10:00:02", 202, 5)], receivedAt: 0 }, { type: "history", tape: firstPage }, { type: "history", tape: full });
  expect(times(withLive)).toEqual(["l202", "h101"]);
});

test("head가 500줄을 넘으면 넘친 줄이 floor 0 구간으로 밀려 구멍 없이 이어진다", () => {
  const frames: TapeAction[] = Array.from({ length: MAX_TAPE_ROWS + 20 }, (_, i) => ({
    type: "live",
    trades: [live(`10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}`, 1000 + i, 1)],
    receivedAt: 0,
  }));
  const state = run(...frames);
  expect(state.head).toHaveLength(MAX_TAPE_ROWS);
  expect(state.segments).toHaveLength(1);
  expect(state.segments[0]).toMatchObject({ floorWon: 0 });
  expect(state.segments[0]!.rows).toHaveLength(20);
  const entries = visibleEntries(state, "combined", 0).entries;
  expect(entries).toHaveLength(MAX_TAPE_ROWS + 20);
  expect(entries[0]).toMatchObject({ price: 1000 + MAX_TAPE_ROWS + 19 });
  expect(entries[MAX_TAPE_ROWS - 1]).toMatchObject({ price: 1020 });
  expect(entries[MAX_TAPE_ROWS]).toMatchObject({ price: 1019 });
  expect(entries.at(-1)).toMatchObject({ price: 1000 });

  const history = tapeOf(Array.from({ length: MAX_TAPE_ROWS }, (_, i) => print("09:00:00", 500 + i, 1)));
  expect(visibleEntries(run({ type: "history", tape: history }, { type: "live", trades: [live("10:00:00", 9, 1)], receivedAt: 0 }), "combined", 0).entries).toHaveLength(MAX_TAPE_ROWS + 1);
});

test("최소 금액 필터는 가격×수량 기준이다", () => {
  const state = run({ type: "live", trades: [live("10:00:00", 70_000, 400), live("10:00:01", 70_000, 500), live("10:00:02", 1_000, 100_000)], receivedAt: 0 });
  expect(times(state, "combined", minAmountWon("30m"))).toEqual(["l1000", "l70000"]);
  expect(times(state, "combined", minAmountWon("100m"))).toEqual(["l1000"]);
  expect(times(state, "combined", minAmountWon("all"))).toHaveLength(3);
});

test("KRX를 고르면 NXT 실시간 체결과 거래소를 모르는 실시간 체결은 보이지 않는다", () => {
  const state = run({ type: "live", trades: [live("10:00:00", 1, 1, "krx"), live("10:00:01", 2, 1, "nxt"), live("10:00:02", 3, 1, null)], receivedAt: 0 });
  expect(times(state, "krx")).toEqual(["l1"]);
  expect(times(state, "nxt")).toEqual(["l2"]);
});

test("멈춘 동안 새 체결은 대기하고 풀면 맨 위에 이어 붙는다", () => {
  const held = run({ type: "live", trades: [live("10:00:00", 1, 1)], receivedAt: 0 }, { type: "hold" }, { type: "live", trades: [live("10:00:01", 2, 1), live("10:00:02", 3, 1)], receivedAt: 0 });
  expect(times(held)).toEqual(["l1"]);
  expect(held.pending).toHaveLength(2);
  const released = tapeReducer(held, { type: "release" });
  expect(times(released)).toEqual(["l3", "l2", "l1"]);
  expect(released.holding).toBe(false);
  expect(released.pending).toHaveLength(0);
});

test("멈춘 동안 대기 체결도 줄 수 상한을 넘지 않는다", () => {
  const flood: TapeAction[] = [
    { type: "hold" },
    ...Array.from({ length: MAX_TAPE_ROWS + 50 }, (_, i): TapeAction => ({
      type: "live",
      trades: [live("10:00:00", 2000 + i, 1)],
      receivedAt: 0,
    })),
  ];
  const held = run(...flood);
  expect(held.pending).toHaveLength(MAX_TAPE_ROWS);
  expect(held.pending[0]).toMatchObject({ price: 2000 + MAX_TAPE_ROWS + 49 });
  const released = tapeReducer(held, { type: "release" });
  expect(visibleEntries(released, "combined", 0).entries).toHaveLength(MAX_TAPE_ROWS);
});

test("멈춘 동안에는 겹친 조회 행도 그대로 두었다가 풀면 정리한다", () => {
  const history = tapeOf([print("10:00:03", 103, 1), print("10:00:01", 101, 1)]);
  const held = run({ type: "history", tape: history }, { type: "hold" }, { type: "live", trades: [live("10:00:02", 202, 5)], receivedAt: 0 });
  expect(times(held)).toEqual(["h103", "h101"]);
  const released = tapeReducer(held, { type: "release" });
  expect(times(released)).toEqual(["l202", "h101"]);
  expect(released.holding).toBe(false);
});

test("끊김은 구분 줄 하나로 보이고 이어지면 같은 줄이 닫힌다", () => {
  const state = run({ type: "live", trades: [live("10:00:00", 1, 1)], receivedAt: 0 }, { type: "link", live: false, at: at("10:00:05") }, { type: "link", live: false, at: at("10:00:06") });
  expect(times(state)).toEqual(["gap", "l1"]);
  const closed = tapeReducer(state, { type: "link", live: true, at: at("10:00:20") });
  expect(visibleEntries(closed, "combined", 0).entries[0]).toMatchObject({ kind: "gap", fromSecond: 36005, toSecond: 36020 });
  expect(times(tapeReducer(closed, { type: "link", live: true, at: at("10:00:21") }))).toEqual(["gap", "l1"]);
});

test("체결강도는 가장 최근에 받은 값이고 없으면 비어 있다", () => {
  expect(run({ type: "live", trades: [live("10:00:00", 1, 1)], receivedAt: 0 }).strength).toBeNull();
  const fromHistory = run({ type: "history", tape: tapeOf([print("10:00:02", 1, 1, "krx", 112.34), print("10:00:01", 1, 1, "krx", 110)]) });
  expect(fromHistory.strength).toBe(112.34);
  const state = run({ type: "live", trades: [live("10:00:00", 1, 1, "krx", 101.5), live("10:00:01", 1, 1, "krx", 102.25), live("10:00:02", 1, 1, "krx", null)], receivedAt: 0 });
  expect(state.strength).toBe(102.25);
  const liveThenHistory = run({ type: "live", trades: [live("10:00:03", 1, 1, "krx", 130)], receivedAt: 0 }, { type: "history", tape: tapeOf([print("10:00:02", 1, 1, "krx", 112.34)]) });
  expect(liveThenHistory.strength).toBe(130);
  const laterHistory = run(
    { type: "history", tape: tapeOf([print("10:00:01", 1, 1, "krx", 105)]) },
    { type: "history", tape: tapeOf([print("10:00:02", 1, 1, "krx", 108.5)]) },
  );
  expect(laterHistory.strength).toBe(108.5);
  const emptyRetry = tapeReducer(laterHistory, { type: "history", tape: tapeOf([]) });
  expect(emptyRetry.strength).toBe(108.5);
});

test("체결강도 추이는 조회한 체결과 실시간 체결을 시간순으로 잇고 초기화하면 비운다", () => {
  const history: TapeAction = { type: "history", tape: tapeOf([print("10:00:03", 1, 1, "krx", 113), print("10:00:02", 1, 1, "krx", 112), print("10:00:01", 1, 1, "krx")]) };
  const received: TapeAction = { type: "live", trades: [live("10:00:03", 1, 1, "krx", 130), live("10:00:04", 1, 1, "krx", null), live("10:00:05", 1, 1, "krx", 131)], receivedAt: 0 };
  const joined = [112, 130, 131];
  expect(run(history, received).strengthTrend.map((point) => point.value)).toEqual(joined);
  expect(run(received, history).strengthTrend.map((point) => point.value)).toEqual(joined);
  expect(run(history, received, { type: "reset" }).strengthTrend).toEqual([]);
});

test("동시간비는 가장 최근에 받은 값을 유지하고 초기화하면 사라진다", () => {
  expect(run({ type: "live", trades: [live("10:00:00", 1, 1)], receivedAt: 0 }).sameTimeRatio).toBeNull();
  const state = run(
    { type: "live", trades: [live("10:00:00", 1, 1, "krx", null, 93.95), live("10:00:01", 1, 1, "krx", null, 95.5), live("10:00:02", 1, 1, "krx", null)], receivedAt: 0 },
    { type: "live", trades: [live("10:00:03", 1, 1, "krx", null)], receivedAt: 0 },
  );
  expect(state.sameTimeRatio).toBe(95.5);
  expect(tapeReducer(state, { type: "reset" }).sameTimeRatio).toBeNull();
});

test("수량의 부호가 방향이고 누적은 줄 수 상한과 무관하다", () => {
  const state = run({ type: "history", tape: tapeOf([print("09:59:00", 100, -4)]) }, { type: "live", trades: [live("10:00:00", 100, 3)], receivedAt: 0 });
  const entries = visibleEntries(state, "combined", 0).entries;
  expect(entries.map((e) => (e.kind === "trade" ? [e.side, e.quantity] : []))).toEqual([["buy", 3], ["sell", 4]]);
  expect(recentBuySell(entries)).toEqual({ buy: 3, sell: 4 });
  expect(cumulativeQuantity(state, "combined")).toBe(7);
  const many = run(...Array.from({ length: MAX_TAPE_ROWS + 10 }, (_, i): TapeAction => ({ type: "live", trades: [live("10:00:00", 100, 1 + (i % 2))], receivedAt: 0 })));
  expect(cumulativeQuantity(many, "combined")).toBe(Math.ceil((MAX_TAPE_ROWS + 10) / 2) * 1 + Math.floor((MAX_TAPE_ROWS + 10) / 2) * 2);
});

test("초기화하면 앞 거래소의 조회·실시간 체결과 체결강도가 사라진다", () => {
  const filled = run({ type: "history", tape: tapeOf([print("10:00:01", 101, 1)]) }, { type: "live", trades: [live("10:00:02", 202, 5, "nxt", 150)], receivedAt: 0 });
  expect(filled.strength).toBe(150);
  const reset = tapeReducer(filled, { type: "reset" });
  expect(reset.strength).toBeNull();
  expect(reset.historyVenue).toBeNull();
  expect(times(reset, "krx")).toEqual([]);
});

test("조회가 500건으로 잘려도 누적은 당일 거래량과 같다", () => {
  const history = tapeOf(Array.from({ length: MAX_TAPE_ROWS }, (_, i) => print("09:30:00", 70_000 + i, 2)));
  const beforeLive = run({ type: "history", tape: history });
  expect(cumulativeDayVolume(beforeLive, "combined", 12_345_678)).toBe(12_345_678);
  const afterLive = tapeReducer(beforeLive, { type: "live", trades: [live("10:00:00", 71_000, 30, "krx"), live("10:00:01", 71_100, -15, "nxt")], receivedAt: 0 });
  expect(cumulativeDayVolume(afterLive, "combined", 12_345_678)).toBe(12_345_723);
  expect(cumulativeDayVolume(afterLive, "krx", 10_000_000)).toBe(10_000_030);
  expect(cumulativeDayVolume(afterLive, "combined", null)).toBe(cumulativeQuantity(afterLive, "combined"));
});

test("day-summary 갱신 기준점을 동기화하면 이전 실시간 체결을 중복 집계하지 않고 이후 체결만 더한다", () => {
  const initial = run({ type: "history", tape: tapeOf([print("09:30:00", 70_000, 10)]) });
  const anchor1 = syncDayVolumeAnchor(null, "combined", 100_000, 1_000, initial.liveTotals);
  expect(cumulativeDayVolume(initial, "combined", 100_000, anchor1?.liveTotals)).toBe(100_000);

  const afterBatch1 = tapeReducer(initial, {
    type: "live",
    trades: [live("10:00:00", 71_000, 30, "krx"), live("10:00:01", 71_100, -15, "nxt")],
    receivedAt: 2_000,
  });
  const sameAnchor = syncDayVolumeAnchor(anchor1, "combined", 100_000, 1_000, afterBatch1.liveTotals);
  expect(sameAnchor).toBe(anchor1);
  expect(cumulativeDayVolume(afterBatch1, "combined", 100_000, sameAnchor?.liveTotals)).toBe(100_045);

  const anchor2 = syncDayVolumeAnchor(sameAnchor, "combined", 100_045, 6_000, afterBatch1.liveTotals);
  expect(cumulativeDayVolume(afterBatch1, "combined", 100_045, anchor2?.liveTotals)).toBe(100_045);

  const afterBatch2 = tapeReducer(afterBatch1, {
    type: "live",
    trades: [live("10:00:06", 71_200, 20, "krx")],
    receivedAt: 7_000,
  });
  const keptAnchor2 = syncDayVolumeAnchor(anchor2, "combined", 100_045, 6_000, afterBatch2.liveTotals);
  expect(keptAnchor2).toBe(anchor2);
  expect(cumulativeDayVolume(afterBatch2, "combined", 100_045, keptAnchor2?.liveTotals)).toBe(100_065);

  const reset = tapeReducer(afterBatch2, { type: "reset" });
  const afterResetAnchor = syncDayVolumeAnchor(keptAnchor2, "combined", 100_045, 6_000, reset.liveTotals);
  const afterResetLive = tapeReducer(reset, {
    type: "live",
    trades: [live("10:00:08", 71_300, 12, "krx")],
    receivedAt: 8_000,
  });
  expect(cumulativeDayVolume(afterResetLive, "combined", 100_045, afterResetAnchor?.liveTotals)).toBe(100_057);

  const switchedVenue = syncDayVolumeAnchor(afterResetAnchor, "krx", 80_000, 6_000, afterResetLive.liveTotals);
  expect(cumulativeDayVolume(afterResetLive, "krx", 80_000, switchedVenue?.liveTotals)).toBe(80_000);
});

test("큰 체결 1건 뒤 작은 체결 600건이 와도 1억 필터에 그 1건이 남는다", () => {
  const actions: TapeAction[] = [
    { type: "live", trades: [live("10:00:00", 100_000, 1_500, "krx")], receivedAt: 0 },
    ...Array.from({ length: 600 }, (_, i): TapeAction => ({
      type: "live",
      trades: [live("10:01:00", 70_000, 1 + (i % 3), "krx")],
      receivedAt: 0,
    })),
  ];
  const state = run(...actions);
  expect(visibleEntries(state, "combined", minAmountWon("all")).entries).toHaveLength(601);
  const big = visibleEntries(state, "combined", minAmountWon("100m")).entries;
  expect(big).toHaveLength(1);
  expect(big[0]).toMatchObject({ kind: "trade", price: 100_000, quantity: 1_500 });
});

test("올림 전환은 상태를 바꾸지 않고 보유 줄만 즉시 거르며 내림 전환은 floor 경계에서 bottom을 more로 돌려준다", () => {
  const history = tapeOf([
    print("09:59:58", 100_000, 1_200),
    print("09:59:57", 100_000, 400),
    print("09:59:56", 100_000, 10),
  ]);
  const allState = run(
    { type: "history", tape: history, floorWon: 0 },
    { type: "live", trades: [live("10:00:01", 100_000, 50), live("10:00:02", 100_000, 1_500)], receivedAt: 0 },
  );
  const raised = visibleEntries(allState, "combined", minAmountWon("100m"));
  expect(raised.entries.map((e) => (e.kind === "trade" ? e.quantity : 0))).toEqual([1_500, 1_200]);
  expect(raised.bottom).toEqual({ kind: "more", untilSecond: 35_996, floorWon: minAmountWon("100m") });

  const highFloorHistory = tapeOf([
    print("09:59:58", 100_000, 1_200),
    print("09:59:50", 100_000, 1_100),
  ]);
  const highState = run(
    { type: "history", tape: highFloorHistory, floorWon: minAmountWon("100m") },
    { type: "live", trades: [live("10:00:01", 100_000, 50)], receivedAt: 0 },
  );
  const lowered = visibleEntries(highState, "combined", minAmountWon("all"));
  expect(lowered.entries.map((e) => (e.kind === "trade" ? e.quantity : 0))).toEqual([50]);
  expect(lowered.bottom).toEqual({ kind: "more", untilSecond: 36_000, floorWon: 0 });
});

test("첫 쪽과 전체 응답의 도착 순서가 달라도 보이는 줄과 바닥 커서가 같다", () => {
  const firstPage = tapeOf([print("10:00:03", 103, 1), print("10:00:02", 102, 1)]);
  const full = tapeOf([print("10:00:03", 103, 1), print("10:00:02", 102, 1), print("10:00:01", 101, 1), print("10:00:00", 100, 1)]);
  const liveOne: TapeAction = { type: "live", trades: [live("10:00:03", 203, 5)], receivedAt: 0 };

  const orders: TapeAction[][] = [
    [{ type: "history", tape: firstPage }, { type: "history", tape: full }, liveOne],
    [{ type: "history", tape: full }, { type: "history", tape: firstPage }, liveOne],
    [liveOne, { type: "history", tape: firstPage }, { type: "history", tape: full }],
    [liveOne, { type: "history", tape: full }, { type: "history", tape: firstPage }],
  ];
  const views = orders.map((actions) => {
    const view = visibleEntries(run(...actions), "combined", 0);
    return {
      rows: view.entries.map((e) => (e.kind === "trade" ? `${e.origin[0]}${e.price}` : "gap")),
      bottom: view.bottom,
    };
  });
  for (const view of views.slice(1)) {
    expect(view).toEqual(views[0]);
  }
  expect(views[0]).toEqual({
    rows: ["l203", "h102", "h101", "h100"],
    bottom: { kind: "more", untilSecond: 36_000, floorWon: 0 },
  });
});

test("pending이 500줄을 넘은 뒤 release하면 segments를 비우고 pending 가장 오래된 초를 bottom으로 둔다", () => {
  const initialHistory = tapeOf([print("09:30:00", 70_000, 10)]);
  const overflowActions: TapeAction[] = [
    { type: "history", tape: initialHistory, floorWon: 0 },
    { type: "hold" },
    ...Array.from({ length: MAX_TAPE_ROWS + 50 }, (_, i): TapeAction => ({
      type: "live",
      trades: [live(`10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}`, 2000 + i, 1)],
      receivedAt: 0,
    })),
  ];
  const held = run(...overflowActions);
  expect(held.pendingOverflowed).toBe(true);
  expect(held.pending).toHaveLength(MAX_TAPE_ROWS);

  const released = tapeReducer(held, { type: "release" });
  expect(released.holding).toBe(false);
  expect(released.pendingOverflowed).toBe(false);
  expect(released.pending).toHaveLength(0);
  expect(released.head).toHaveLength(MAX_TAPE_ROWS);
  expect(released.segments).toEqual([]);
  expect(released.bottom).toEqual({ kind: "more", untilSecond: 36_050, floorWon: 0 });
  expect(visibleEntries(released, "combined", 0).entries).toHaveLength(MAX_TAPE_ROWS);
});

test("5,000줄 보유 중 실시간 1틱이 와도 구간 참조가 유지돼 구간 거르기를 다시 돌지 않는다", () => {
  let priceReads = 0;
  const rows = Array.from({ length: 5_000 }, (_, i) => {
    const row = {
      kind: "trade" as const,
      key: `h${i}`,
      origin: "history" as const,
      secondOfDay: 35_000 - Math.floor(i / 10),
      quantity: 10,
      side: "buy" as const,
      venue: "krx" as const,
      receivedAt: 0,
      get price() {
        priceReads += 1;
        return 70_000;
      },
    };
    return row;
  });
  const base: TapeState = {
    ...emptyTape,
    segments: [{ rows, floorWon: 0, newestSecond: 35_000, oldestSecond: 34_500, upperSecond: 35_000 }],
    bottom: { kind: "more", untilSecond: 34_500, floorWon: 0 },
  };

  const firstView = visibleEntries(base, "combined", minAmountWon("30m"));
  expect(firstView.entries).toHaveLength(0);
  expect(priceReads).toBe(5_000);

  const afterTick = tapeReducer(base, { type: "live", trades: [live("10:00:01", 100_000, 500, "krx")], receivedAt: 0 });
  expect(afterTick.segments).toBe(base.segments);
  const secondView = visibleEntries(afterTick, "combined", minAmountWon("30m"));
  expect(secondView.entries).toHaveLength(1);
  expect(priceReads).toBe(5_000);
});

test("pendingTradeCount는 hold 중 필터와 거래소를 통과하는 체결만 세고 끊김 줄은 제외한다", () => {
  const held = run(
    { type: "hold" },
    { type: "link", live: false, at: at("10:00:00") },
    { type: "live", trades: [live("10:00:01", 100_000, 10, "krx"), live("10:00:02", 100_000, 500, "krx"), live("10:00:03", 100_000, 1_500, "nxt")], receivedAt: 0 },
  );
  expect(pendingTradeCount(held, "combined", 0)).toBe(3);
  expect(pendingTradeCount(held, "combined", minAmountWon("30m"))).toBe(2);
  expect(pendingTradeCount(held, "combined", minAmountWon("100m"))).toBe(1);
  expect(pendingTradeCount(held, "krx", minAmountWon("30m"))).toBe(1);
  expect(pendingTradeCount(tapeReducer(held, { type: "release" }), "combined", 0)).toBe(0);
});

const olderPageOf = (
  trades: TradeTapeOlder["trades"],
  nextUntilSec: number | null,
  coverage: TradeTapeOlder["coverage"] = "collected",
  venue: Venue = "combined",
): TradeTapeOlder => ({ symbol: "005930", venue, coverage, trades, nextUntilSec, gaps: [] });

test("older 합치기는 위 구간과 아래 구간과 floor가 낮은 구간을 보존하고 미수집이면 unavailable로 바꾼다", () => {
  const initial = run(
    { type: "live", trades: [live("10:00:10", 100_000, 10)], receivedAt: 0 },
    {
      type: "history",
      tape: tapeOf([
        print("09:59:59", 100_000, 1_200),
        print("09:59:55", 100_000, 1_100),
        print("09:59:50", 100_000, 1_300),
      ]),
      floorWon: minAmountWon("100m"),
    },
  );
  const afterMid = tapeReducer(initial, {
    type: "older",
    floorWon: minAmountWon("30m"),
    untilSecond: 35_999,
    page: olderPageOf(
      [
        print("09:59:59", 100_000, 1_200),
        print("09:59:57", 100_000, 400),
        print("09:59:55", 100_000, 1_100),
      ],
      35_994,
    ),
  });
  expect(afterMid.segments.map((s) => s.floorWon)).toEqual([minAmountWon("30m"), minAmountWon("100m")]);
  expect(visibleEntries(afterMid, "combined", minAmountWon("100m")).entries.map((e) => (e.kind === "trade" ? e.quantity : 0))).toEqual([1_200, 1_100, 1_300]);
  const view30 = visibleEntries(afterMid, "combined", minAmountWon("30m"));
  expect(view30.entries.map((e) => (e.kind === "trade" ? e.quantity : 0))).toEqual([1_200, 400, 1_100]);
  expect(view30.bottom).toEqual({ kind: "more", untilSecond: 35_994, floorWon: minAmountWon("30m") });

  const afterHigher = tapeReducer(afterMid, {
    type: "older",
    floorWon: minAmountWon("100m"),
    untilSecond: 35_999,
    page: olderPageOf([print("09:59:59", 100_000, 9_999)], 35_998),
  });
  expect(visibleEntries(afterHigher, "combined", minAmountWon("30m")).entries.map((e) => (e.kind === "trade" ? e.quantity : 0))).toEqual([1_200, 400, 1_100]);

  const toStart = tapeReducer(afterMid, {
    type: "older",
    floorWon: minAmountWon("30m"),
    untilSecond: 35_994,
    page: olderPageOf([print("09:59:50", 100_000, 1_300), print("09:00:00", 100_000, 500)], null),
  });
  expect(visibleEntries(toStart, "combined", minAmountWon("30m")).bottom).toEqual({ kind: "start-of-day" });

  const unavailableSymbol = tapeReducer(initial, {
    type: "older",
    floorWon: 0,
    untilSecond: 35_999,
    page: olderPageOf([], null, "symbol_not_collected"),
  });
  expect(visibleEntries(unavailableSymbol, "combined", 0).bottom).toEqual({
    kind: "unavailable",
    reason: "symbol_not_collected",
  });

  const unavailableDay = tapeReducer(initial, {
    type: "older",
    floorWon: 0,
    untilSecond: 35_999,
    page: olderPageOf([], null, "day_not_collected"),
  });
  expect(visibleEntries(unavailableDay, "combined", 0).bottom).toEqual({
    kind: "unavailable",
    reason: "day_not_collected",
  });

  const emptiedByOlder = tapeReducer(
    run({
      type: "history",
      tape: tapeOf([print("10:00:01", 100_000, 5_000)]),
      floorWon: 500_000_000,
    }),
    {
      type: "older",
      floorWon: minAmountWon("100m"),
      untilSecond: 36_001,
      page: olderPageOf([], null),
    },
  );
  expect(emptiedByOlder.emptyHistoryFloor).toBe(minAmountWon("100m"));
  expect(visibleEntries(emptiedByOlder, "combined", 0).blocked).toBe(true);

  const highFloorStartOfDay = tapeReducer(
    run({
      type: "history",
      tape: tapeOf([print("10:00:00", 100_000, 10)]),
      floorWon: 0,
    }),
    {
      type: "older",
      floorWon: 500_000_000,
      untilSecond: 36_000,
      page: olderPageOf([], null),
    },
  );
  expect(visibleEntries(highFloorStartOfDay, "combined", 500_000_000).bottom).toEqual({ kind: "start-of-day" });
  expect(visibleEntries(highFloorStartOfDay, "combined", 0)).toMatchObject({
    blocked: true,
    bottom: { kind: "more", untilSecond: 35_999, floorWon: 0 },
  });
});

test("첫 쪽·전체·이전 쪽 도착 순서 6가지 모두 같은 visibleEntries를 만든다", () => {
  const firstPage: TapeAction = { type: "history", tape: tapeOf([print("10:00:04", 104, 1), print("10:00:03", 103, 1)]), floorWon: 0 };
  const full: TapeAction = { type: "history", tape: tapeOf([print("10:00:04", 104, 1), print("10:00:03", 103, 1), print("10:00:02", 102, 1)]), floorWon: 0 };
  const older: TapeAction = {
    type: "older",
    floorWon: 0,
    untilSecond: 36_002,
    page: olderPageOf([print("10:00:02", 102, 1), print("10:00:01", 101, 1)], null),
  };
  const permutations: TapeAction[][] = [
    [firstPage, full, older],
    [firstPage, older, full],
    [full, firstPage, older],
    [full, older, firstPage],
    [older, firstPage, full],
    [older, full, firstPage],
  ];
  const results = permutations.map((actions) =>
    visibleEntries(run(...actions), "combined", 0).entries.map((e) => (e.kind === "trade" ? `${e.secondOfDay}:${e.price}` : "gap")),
  );
  for (const rows of results.slice(1)) {
    expect(rows).toEqual(results[0]);
  }
  expect(results[0]).toEqual(["36004:104", "36003:103", "36002:102", "36001:101"]);
});

test("5,000줄을 넘으면 hold 아닐 때 가장 오래된 구간 floor를 0→3천만→1억 순으로 올리고 1억도 넘으면 줄을 버린다", () => {
  const makeRows = (count: number, startSec: number, price: number, quantity: number) =>
    Array.from({ length: count }, (_, i) => ({
      kind: "trade" as const,
      key: `s${startSec}-${i}`,
      origin: "history" as const,
      secondOfDay: startSec - Math.floor(i / 5),
      price,
      quantity,
      side: "buy" as const,
      venue: "krx" as const,
      receivedAt: 0,
    }));

  const stateZero: TapeState = {
    ...emptyTape,
    segments: [
      { rows: makeRows(2_600, 36_000, 100_000, 10), floorWon: 0, newestSecond: 36_000, oldestSecond: 35_481, upperSecond: 36_000 },
      {
        rows: [...makeRows(2_300, 35_400, 100_000, 10), ...makeRows(200, 34_900, 100_000, 500)],
        floorWon: 0,
        newestSecond: 35_400,
        oldestSecond: 34_861,
        upperSecond: 35_400,
      },
    ],
    bottom: { kind: "start-of-day" },
  };
  const raisedTo30m = tapeReducer(stateZero, {
    type: "older",
    floorWon: 0,
    untilSecond: 34_860,
    page: olderPageOf([print("09:30:00", 100_000, 10)], null),
  });
  expect(heldRowCount(raisedTo30m)).toBeLessThanOrEqual(MAX_HELD_ROWS);
  expect(raisedTo30m.segments.at(-1)!.floorWon).toBe(minAmountWon("30m"));

  const state30m: TapeState = {
    ...emptyTape,
    segments: [
      { rows: makeRows(2_600, 36_000, 100_000, 500), floorWon: minAmountWon("30m"), newestSecond: 36_000, oldestSecond: 35_481, upperSecond: 36_000 },
      {
        rows: [...makeRows(2_300, 35_400, 100_000, 500), ...makeRows(200, 34_900, 100_000, 1_500)],
        floorWon: minAmountWon("30m"),
        newestSecond: 35_400,
        oldestSecond: 34_861,
        upperSecond: 35_400,
      },
    ],
    bottom: { kind: "start-of-day" },
  };
  const raisedTo100m = tapeReducer(state30m, {
    type: "older",
    floorWon: minAmountWon("30m"),
    untilSecond: 34_860,
    page: olderPageOf([print("09:30:00", 100_000, 500)], null),
  });
  expect(heldRowCount(raisedTo100m)).toBeLessThanOrEqual(MAX_HELD_ROWS);
  expect(raisedTo100m.segments.at(-1)!.floorWon).toBe(minAmountWon("100m"));

  const state100m: TapeState = {
    ...emptyTape,
    segments: [{ rows: makeRows(MAX_HELD_ROWS, 36_000, 100_000, 1_500), floorWon: minAmountWon("100m"), newestSecond: 36_000, oldestSecond: 35_001, upperSecond: 36_000 }],
    bottom: { kind: "start-of-day" },
  };
  const dropped = tapeReducer(state100m, {
    type: "older",
    floorWon: minAmountWon("100m"),
    untilSecond: 35_000,
    page: olderPageOf([print("09:40:00", 100_000, 1_500), print("09:39:59", 100_000, 1_500)], null),
  });
  expect(heldRowCount(dropped)).toBe(MAX_HELD_ROWS);
  expect(dropped.bottom).toEqual({ kind: "more", untilSecond: dropped.segments.at(-1)!.oldestSecond, floorWon: minAmountWon("100m") });

  const stateCustom50m: TapeState = {
    ...emptyTape,
    segments: [
      { rows: makeRows(2_600, 36_000, 100_000, 600), floorWon: 50_000_000, newestSecond: 36_000, oldestSecond: 35_481, upperSecond: 36_000 },
      {
        rows: [...makeRows(2_200, 35_400, 100_000, 600), ...makeRows(200, 34_900, 100_000, 1_500)],
        floorWon: 50_000_000,
        newestSecond: 35_400,
        oldestSecond: 34_861,
        upperSecond: 35_400,
      },
    ],
    bottom: { kind: "start-of-day" },
  };
  const raisedCustom = tapeReducer(stateCustom50m, {
    type: "older",
    floorWon: 50_000_000,
    untilSecond: 34_860,
    page: olderPageOf([print("09:30:00", 100_000, 600)], null),
  });
  expect(heldRowCount(raisedCustom)).toBeLessThanOrEqual(MAX_HELD_ROWS);
  expect(raisedCustom.segments.at(-1)!.floorWon).toBe(100_000_000);
});

test("hold 중에는 5,000줄이 넘어도 줄이지 않고 바닥이 capped가 된다", () => {
  const rows = Array.from({ length: MAX_HELD_ROWS }, (_, i) => ({
    kind: "trade" as const,
    key: `h${i}`,
    origin: "history" as const,
    secondOfDay: 36_000 - Math.floor(i / 10),
    price: 70_000,
    quantity: 10,
    side: "buy" as const,
    venue: "krx" as const,
    receivedAt: 0,
  }));
  const heldState: TapeState = {
    ...emptyTape,
    holding: true,
    segments: [{ rows, floorWon: 0, newestSecond: 36_000, oldestSecond: 35_501, upperSecond: 36_000 }],
    bottom: { kind: "more", untilSecond: 35_500, floorWon: 0 },
  };
  const afterOlder = tapeReducer(heldState, {
    type: "older",
    floorWon: 0,
    untilSecond: 35_500,
    page: olderPageOf([print("09:50:00", 70_000, 10)], 35_399),
  });
  expect(heldRowCount(afterOlder)).toBe(MAX_HELD_ROWS + 1);
  expect(visibleEntries(afterOlder, "combined", 0).bottom).toEqual({ kind: "capped" });
});

test("미수집 종목 API 폴백은 nextCursor를 이어 전달하고 source가 api가 아니면 unavailable로 멈춘다", () => {
  const fullTape: TradeTape = {
    symbol: "005935",
    venue: "combined",
    trades: [print("10:00:04", 100_000, 10), print("10:00:02", 100_000, 10)],
    skippedRows: 0,
    nextCursor: "CUR_FULL",
    nextUntilSec: 36_002,
  };
  const firstPageTape: TradeTape = {
    symbol: "005935",
    venue: "combined",
    trades: [print("10:00:04", 100_000, 10)],
    skippedRows: 0,
    nextCursor: "CUR_FIRST",
    nextUntilSec: 36_004,
  };
  const afterHistory = run({ type: "history", tape: fullTape, floorWon: 0 }, { type: "history", tape: firstPageTape, floorWon: 0 });
  expect(visibleEntries(afterHistory, "combined", 0).bottom).toEqual({
    kind: "more",
    untilSecond: 36_002,
    floorWon: 0,
    cursor: "CUR_FULL",
  });
  expect(visibleEntries(afterHistory, "combined", minAmountWon("100m")).bottom).toEqual({
    kind: "more",
    untilSecond: 36_002,
    floorWon: minAmountWon("100m"),
    cursor: "CUR_FULL",
  });

  const apiOlder: TradeTapeOlder = {
    symbol: "005935",
    venue: "combined",
    coverage: "symbol_not_collected",
    source: "api",
    trades: [print("10:00:02", 100_000, 10), print("10:00:01", 100_000, 20)],
    nextUntilSec: 36_000,
    nextCursor: "CUR_OLDER_2",
    gaps: [],
  };
  const afterApiOlder = tapeReducer(afterHistory, { type: "older", page: apiOlder, floorWon: 0, untilSecond: 36_002 });
  const apiView = visibleEntries(afterApiOlder, "combined", 0);
  expect(apiView.entries.map((entry) => (entry.kind === "trade" ? `${entry.secondOfDay}:${entry.quantity}` : "gap"))).toEqual([
    "36004:10",
    "36002:10",
    "36001:20",
  ]);
  expect(apiView.bottom).toEqual({
    kind: "more",
    untilSecond: 36_000,
    floorWon: 0,
    cursor: "CUR_OLDER_2",
  });

  const finished = tapeReducer(afterApiOlder, {
    type: "older",
    floorWon: 0,
    untilSecond: 36_000,
    page: {
      symbol: "005935",
      venue: "combined",
      coverage: "symbol_not_collected",
      source: "api",
      trades: [print("09:59:59", 100_000, 30)],
      nextUntilSec: null,
      gaps: [],
    },
  });
  expect(visibleEntries(finished, "combined", 0).bottom).toEqual({ kind: "start-of-day" });

  const higherFloor = tapeReducer(emptyTape, {
    type: "history",
    floorWon: minAmountWon("100m"),
    tape: {
      symbol: "005935",
      venue: "combined",
      trades: [],
      skippedRows: 0,
      nextCursor: "CUR_100M",
      nextUntilSec: 35_000,
    },
  });
  expect(visibleEntries(higherFloor, "combined", minAmountWon("100m")).bottom).toEqual({
    kind: "more",
    untilSecond: 35_000,
    floorWon: minAmountWon("100m"),
    cursor: "CUR_100M",
  });
  expect(visibleEntries(higherFloor, "combined", 0).bottom).toEqual({
    kind: "more",
    untilSecond: MAX_SECOND_OF_DAY,
    floorWon: 0,
  });
});

test("높은 minWon 초기 조회 후 minWon을 낮추면 newestSecond 위 조회 상한까지 빠짐없이 이어 요청한다", () => {
  const highHistory = tapeOf([print("09:59:50", 100_000, 1_200)]);
  const withoutLive = run({ type: "history", tape: highHistory, floorWon: minAmountWon("100m") });
  expect(visibleEntries(withoutLive, "combined", 0)).toMatchObject({
    blocked: true,
    bottom: { kind: "more", untilSecond: MAX_SECOND_OF_DAY, floorWon: 0 },
  });

  const liveFirst = run(
    { type: "live", trades: [live("10:00:10", 100_000, 10)], receivedAt: 0 },
    { type: "history", tape: highHistory, floorWon: minAmountWon("100m") },
  );
  expect(visibleEntries(liveFirst, "combined", 0)).toMatchObject({
    blocked: true,
    bottom: { kind: "more", untilSecond: 36_009, floorWon: 0 },
  });

  const historyFirst = run(
    { type: "history", tape: highHistory, floorWon: minAmountWon("100m") },
    { type: "live", trades: [live("10:00:10", 100_000, 10)], receivedAt: 0 },
  );
  expect(visibleEntries(historyFirst, "combined", 0)).toMatchObject({
    blocked: true,
    bottom: { kind: "more", untilSecond: 36_009, floorWon: 0 },
  });

  const refilled = tapeReducer(liveFirst, {
    type: "older",
    floorWon: 0,
    untilSecond: 36_009,
    page: olderPageOf([print("10:00:05", 100_000, 20), print("09:59:55", 100_000, 30)], 35_994),
  });
  const refilledView = visibleEntries(refilled, "combined", 0);
  expect(refilledView.entries.map((entry) => (entry.kind === "trade" ? `${entry.secondOfDay}:${entry.quantity}` : "gap"))).toEqual([
    "36010:10",
    "36005:20",
    "35995:30",
  ]);
  expect(refilledView.bottom).toEqual({ kind: "more", untilSecond: 35_994, floorWon: 0 });

  const emptyHighHistory = run(
    { type: "live", trades: [live("10:00:10", 100_000, 10)], receivedAt: 0 },
    { type: "history", tape: tapeOf([]), floorWon: minAmountWon("100m") },
  );
  expect(visibleEntries(emptyHighHistory, "combined", minAmountWon("100m")).bottom).toEqual({ kind: "idle" });
  expect(visibleEntries(emptyHighHistory, "combined", 0)).toMatchObject({
    blocked: true,
    bottom: { kind: "more", untilSecond: 36_009, floorWon: 0 },
  });
  const emptyRefilled = tapeReducer(emptyHighHistory, {
    type: "older",
    floorWon: 0,
    untilSecond: 36_009,
    page: olderPageOf([], null),
  });
  expect(visibleEntries(emptyRefilled, "combined", 0).bottom).toEqual({ kind: "start-of-day" });
});

test("F19: 낮은 floor 세그먼트 아래 높은 floor 세그먼트 구간에서 빈 older 응답과 non-null nextUntilSec를 받으면 blocked bottom의 untilSecond가 전진한다", () => {
  const initial = run(
    { type: "history", tape: tapeOf([print("10:00:10", 100_000, 10)]), floorWon: 0 },
    {
      type: "older",
      floorWon: minAmountWon("30m"),
      untilSecond: 36_009,
      page: olderPageOf([print("09:50:00", 100_000, 500)], null),
    },
  );
  const blockedBefore = visibleEntries(initial, "combined", 0);
  expect(blockedBefore.blocked).toBe(true);
  expect(blockedBefore.bottom).toEqual({ kind: "more", untilSecond: 36_009, floorWon: 0 });

  const afterEmptyPage = tapeReducer(initial, {
    type: "older",
    floorWon: 0,
    untilSecond: 36_009,
    page: olderPageOf([], 35_700),
  });
  const blockedAfter = visibleEntries(afterEmptyPage, "combined", 0);
  expect(blockedAfter.blocked).toBe(true);
  expect(blockedAfter.bottom).toEqual({ kind: "more", untilSecond: 35_700, floorWon: 0 });
});

test("F1: 고액(30m) 빈 older 응답으로 35700 이하 세그먼트가 생긴 뒤 minWon=0으로 복귀하면 35701..36009 구간을 건너뛰지 않고 36009부터 조회한다", () => {
  const state = run(
    { type: "history", tape: tapeOf([print("10:00:10", 100_000, 10)]), floorWon: 0 },
    {
      type: "older",
      floorWon: minAmountWon("30m"),
      untilSecond: 36_009,
      page: olderPageOf([], 35_700),
    },
    {
      type: "older",
      floorWon: minAmountWon("30m"),
      untilSecond: 35_700,
      page: olderPageOf([print("09:50:00", 100_000, 500)], null),
    },
  );
  const view = visibleEntries(state, "combined", 0);
  expect(view.blocked).toBe(true);
  expect(view.bottom).toEqual({ kind: "more", untilSecond: 36_009, floorWon: 0 });
});
