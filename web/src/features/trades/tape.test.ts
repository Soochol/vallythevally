import { expect, test } from "vitest";
import type { FeedTrade } from "../../api/generated/FeedTrade";
import type { TradeTape } from "../../api/generated/TradeTape";
import type { Venue } from "../../api/generated/Venue";
import { cumulativeDayVolume, cumulativeQuantity, emptyTape, MAX_TAPE_ROWS, minAmountWon, pendingTradeCount, recentBuySell, tapeReducer, visibleEntries, type TapeAction, type TapeState } from "./tape";

const DAY = Date.UTC(2026, 10, 9) / 1000 - 9 * 3600;
const at = (hhmmss: string): number => {
  const [h, m, s] = hhmmss.split(":").map(Number);
  return DAY + h! * 3600 + m! * 60 + s!;
};

const print = (time: string, price: number, quantity: number, exchange: Venue | null = "krx") => ({ time, price, quantity, exchange });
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
  expect(times(run({ type: "resync", at: at("10:01:00") }))).toEqual(["gap"]);
});

test("체결강도는 가장 최근에 받은 값이고 없으면 비어 있다", () => {
  expect(run({ type: "live", trades: [live("10:00:00", 1, 1)], receivedAt: 0 }).strength).toBeNull();
  const state = run({ type: "live", trades: [live("10:00:00", 1, 1, "krx", 101.5), live("10:00:01", 1, 1, "krx", 102.25), live("10:00:02", 1, 1, "krx", null)], receivedAt: 0 });
  expect(state.strength).toBe(102.25);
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
  expect(lowered.bottom).toEqual({ kind: "more", untilSecond: 35_998, floorWon: 0 });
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
    segments: [{ rows, floorWon: 0, newestSecond: 35_000, oldestSecond: 34_500 }],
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
