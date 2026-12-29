import { describe, expect, test } from "vitest";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import { gapToToday, heldTrades, holdingsNow, latestTradedDay, matchesHeldFilter, openingDay, runUpToToday, soldAfterHeld, soldAlongside, withHeldNotes } from "./heldTrades";
import { autoTfOf, buildDaySymbolGroups, matchFills } from "./journalEngine";
import { computeTradeFocusRange } from "./journalFocusRange";
import { replayKnowledge, replayStatus, replayWindow, tradeAsOf } from "./replay/replayModel";
import { matchesQuick } from "./review";
import { useJournalStore } from "./journalStore";
import { EMPTY_FILTERS, type JournalBar, type StoredDayExecutions, type StoredExecutionRecord } from "./journalTypes";

const TODAY = "2026-12-29";

const execution = (side: "buy" | "sell", orderNo: string, time: string, quantity: number, price: number): StoredExecutionRecord => ({
  orderNo, code: "005930", name: "삼성전자", side, quantity, price, time, venue: "krx", mfePct: null, maePct: null, fillAt: null,
});

const day = (date: string, ...executions: StoredExecutionRecord[]): StoredDayExecutions => ({ day: date, executions });

const holding = (quantity: number, price: number) => new Map([["005930", { quantity, price }]]);

const heldOf = (history: readonly StoredDayExecutions[], quantity: number, price = 1_100) => heldTrades(matchFills(history).open, holding(quantity, price), TODAY);

describe("보유 중인 거래", () => {
  test("사기만 한 종목은 산 날의 보유 거래이고 평가손익에서 팔 때의 비용을 뺀다", () => {
    const [held] = heldOf([day(TODAY, execution("buy", "1", "11:12:00", 80, 1_000))], 80);
    expect(held).toMatchObject({ entryDay: TODAY, exitDay: TODAY, qty: 80, buyAmt: 80_000, gross: 8_000, fee: 25, tax: 176, net: 7_799, sells: [], swing: false });
    expect(held?.exitRet).toBeCloseTo(10);
    expect(autoTfOf(held!)).toBe("3");
  });

  test("일부만 팔면 판 수량은 거래로, 남은 수량은 보유로 나뉜다", () => {
    const history = [day(TODAY, execution("buy", "1", "09:10:00", 90, 1_000), execution("sell", "2", "10:00:00", 10, 1_050))];
    const { trades } = matchFills(history);
    const [held] = heldOf(history, 80);
    expect(trades.map((trade) => trade.qty)).toEqual([10]);
    expect(held?.qty).toBe(80);
    expect(soldAlongside(held!, trades)).toBe(10);
    expect(buildDaySymbolGroups([...trades, held!], "time", -1, true)).toHaveLength(2);
  });

  test("모두 팔면 보유 거래가 없다", () => {
    const history = [day(TODAY, execution("buy", "1", "09:10:00", 10, 1_000), execution("sell", "2", "10:00:00", 10, 1_050))];
    expect(matchFills(history).open).toEqual([]);
  });

  test("여러 날 나눠 산 종목은 마지막으로 산 날에 한 줄로 보인다", () => {
    const [held] = heldOf([day("2026-12-24", execution("buy", "1", "09:10:00", 10, 1_000)), day("2026-12-28", execution("buy", "2", "09:20:00", 10, 1_200))], 20);
    expect(held).toMatchObject({ entryDay: "2026-12-24", exitDay: "2026-12-28", qty: 20, avgBuy: 1_100 });
    expect(autoTfOf(held!)).toBe("D");
  });

  test("잔고에 없는 종목은 빼고, 잔고보다 많으면 나중에 산 수량만 남긴다", () => {
    const history = [day("2026-12-24", execution("buy", "1", "09:10:00", 10, 1_000)), day("2026-12-28", execution("buy", "2", "09:20:00", 10, 1_200))];
    expect(heldTrades(matchFills(history).open, new Map(), TODAY)).toEqual([]);
    expect(heldOf(history, 15)[0]?.buys.map(({ orderNo, qty }) => [orderNo, qty])).toEqual([["1", 5], ["2", 10]]);
  });

  test("현금과 신용 잔고의 수량을 더한다", () => {
    const row = (quantity: number) => ({ code: "005930", quantity, currentPrice: 1_100 }) as TradingHolding;
    expect(holdingsNow({ holdings: [row(3)], creditHoldings: [row(4)] } as unknown as TradingBalance).get("005930")).toEqual({ quantity: 7, price: 1_100 });
  });

  test("오늘까지 받지 않은 날이 있으면 보유로 보지 않는다", () => {
    const history = [day("2026-12-24", execution("buy", "1", "09:10:00", 10, 1_000))];
    const received = ["2026-12-24", "2026-12-25", "2026-12-28", TODAY];
    expect(runUpToToday(history, new Set(received), TODAY)).toHaveLength(1);
    expect(runUpToToday(history, new Set(received.filter((date) => date !== "2026-12-28")), TODAY)).toEqual([]);
  });

  test("지난 기간에서 산 종목을 아직 들고 있으면 그 뒤부터 오늘까지를 더 받는다", () => {
    const history = [day("2026-11-20", execution("buy", "1", "09:10:00", 10, 1_000))];
    const viewed = ["2026-11-01", "2026-11-30"] as const;
    expect(gapToToday(history, new Set(["2026-11-20"]), viewed, holding(10, 1_100), TODAY)).toEqual(["2026-12-01", TODAY]);
    expect(gapToToday(history, new Set(["2026-11-20"]), viewed, new Map(), TODAY)).toBeNull();
    expect(gapToToday(history, new Set(["2026-11-20"]), ["2026-11-01", TODAY], holding(10, 1_100), TODAY)).toBeNull();
  });

  test("당일·스윙과 판 뒤에야 정해지는 조건에는 걸리지 않는다", () => {
    const [held] = heldOf([day(TODAY, execution("buy", "1", "11:12:00", 80, 1_000))], 80);
    const matches = (filters: Partial<typeof EMPTY_FILTERS>) => matchesHeldFilter(held!, { ...EMPTY_FILTERS, ...filters }, {}, true, new Map());
    expect(["all", "intraday", "swing", "unreviewed"].map((quick) => matchesQuick(held!, quick as "all", () => false))).toEqual([true, false, false, true]);
    expect([matches({}), matches({ sym: "005930" }), matches({ ret: 0 }), matches({ hold: 0 })]).toEqual([true, true, false, false]);
  });

  test("보유 중에 쓴 메모는 판 뒤의 거래로 이어진다", () => {
    const bought = day("2026-12-28", execution("buy", "1", "09:10:00", 10, 1_000));
    const [held] = heldOf([bought], 10);
    const sold = matchFills([bought, day(TODAY, execution("sell", "2", "10:00:00", 10, 1_050))]).trades;
    const note = { memo: "눌림에서 삼", tags: [] };
    expect(withHeldNotes({ [held!.id]: note }, sold)[sold[0]!.id]).toEqual(note);
    expect(soldAfterHeld(held!.id, sold)).toBe(sold[0]);
  });

  test("다시 보기와 차트 범위는 마지막 봉까지 이어지고 그 전에는 결과를 모른다", () => {
    const [held] = heldOf([day(TODAY, execution("buy", "1", "09:03:00", 10, 1_000))], 10);
    const bars: JournalBar[] = [0, 3, 6, 9].map((minute) => ({ t: minute * 60, day: TODAY, minutes: 540 + minute, o: 1_000, h: 1_100, l: 990, c: 1_050, v: 1 }));
    expect(replayWindow(held!, bars, "3")).toEqual({ entry: 1, exit: 3, end: 3 });
    expect(replayKnowledge(held!, bars, "3", 2).sold).toBe(false);
    expect(tradeAsOf(held!, bars, "3", 2)?.held).toBeUndefined();
    expect(replayStatus(held!, bars, "3", 3)).toMatchObject({ lead: "지금", won: 1_000 });
    expect(computeTradeFocusRange(bars, [held!], "3", true).to).toBeGreaterThan(3);
  });
});

test("마지막으로 매매한 날은 최근 기간 안에서만 찾는다", () => {
  expect(latestTradedDay(["2026-12-22", "2026-12-18"], TODAY, 14)).toBe("2026-12-22");
  expect(latestTradedDay(["2026-12-01"], TODAY, 14)).toBeNull();
});

test("처음 여는 날은 그 뒤의 날을 모두 받았을 때 정하고, 매매가 없으면 다 받은 뒤 오늘로 정한다", () => {
  expect(openingDay("2026-12-25", new Set(), TODAY, false)).toBeNull();
  expect(openingDay("2026-12-28", new Set([TODAY]), TODAY, false)).toEqual({ day: "2026-12-28", final: true });
  expect(openingDay(null, new Set([TODAY]), TODAY, false)).toBeNull();
  expect(openingDay(null, new Set([TODAY]), TODAY, true)).toEqual({ day: TODAY, final: true });
});

test("오늘 답만 남았으면 저장된 마지막 매매일을 먼저 열고 확정하지 않는다", () => {
  expect(openingDay("2026-12-28", new Set(["2026-12-28"]), TODAY, false)).toEqual({ day: "2026-12-28", final: false });
});

describe("처음 기간", () => {
  const reset = () => useJournalStore.setState({ period: { type: "day", anchor: TODAY }, anchorTouched: false, periodPicked: false, filters: EMPTY_FILTERS });

  test("복기는 일, 수익 분석은 월로 열린다", () => {
    reset();
    useJournalStore.getState().openDefaultPeriod("month");
    expect(useJournalStore.getState().period.type).toBe("month");
    useJournalStore.getState().openDefaultPeriod("day");
    expect(useJournalStore.getState().period.type).toBe("day");
  });

  test("기간을 고른 뒤나 조건을 건 동안에는 화면을 옮겨도 그대로다", () => {
    reset();
    useJournalStore.getState().setPeriodType("week");
    useJournalStore.getState().openDefaultPeriod("month");
    expect(useJournalStore.getState().period.type).toBe("week");
    reset();
    useJournalStore.getState().openDefaultPeriod("month");
    useJournalStore.getState().setFilter("sym", "005930");
    useJournalStore.getState().openDefaultPeriod("day");
    expect(useJournalStore.getState().period.type).toBe("month");
  });
});
