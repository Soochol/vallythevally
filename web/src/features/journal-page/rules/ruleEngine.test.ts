import { describe, expect, it } from "vitest";
import type { JournalBar, JournalFill, JournalTrade } from "../journalTypes";
import { simulateRules, type SimulationContext, type TradeBars } from "./ruleEngine";

const DAY = "2026-07-20";
const NEXT_DAY = "2026-07-21";
const at = (hour: number, minute: number) => hour * 60 + minute;

const fill = (side: JournalFill["side"], minutes: number, price: number, qty: number, day = DAY): JournalFill =>
  ({ side, day, minutes, timeLabel: "", price, qty, orderNo: `${side}-${day}-${minutes}`, fillAt: 0 });

const bar = (minutes: number, o: number, h: number, l: number, c: number, day = DAY): JournalBar =>
  ({ t: minutes * 60, o, h, l, c, v: 1, day, minutes });

function trade(id: string, buys: JournalFill[], sells: JournalFill[], extra: Partial<JournalTrade> = {}): JournalTrade {
  const qty = buys.reduce((sum, item) => sum + item.qty, 0);
  const buyAmt = buys.reduce((sum, item) => sum + item.price * item.qty, 0);
  const sellAmt = sells.reduce((sum, item) => sum + item.price * item.qty, 0);
  const cost = extra.cost ?? 0;
  const first = buys[0]!;
  const last = sells[sells.length - 1]!;
  const ord = (item: JournalFill) => Number(item.day.replaceAll("-", "")) * 1440 + item.minutes;
  return {
    id, code: "005930", name: "삼성전자", venue: "krx", entryDay: first.day, exitDay: last.day,
    entryMin: first.minutes, exitMin: last.minutes, entryOrd: ord(first), exitOrd: ord(last), swing: first.day !== last.day,
    holdDays: 0, holdMin: 0, holdBucket: 0, buys, sells, qty, buyAmt, sellAmt, fee: cost, tax: 0, cost,
    gross: sellAmt - buyAmt, net: sellAmt - buyAmt - cost, avgBuy: buyAmt / qty, avgSell: sellAmt / qty,
    mfe: 0, mae: 0, measuredExcursion: false, exitRet: 0, styleIdx: 0, entrySlot: 1, exitSlot: 1, fillSlots: [], pairIdx: 0,
    defaultTags: [], defaultMemo: "", demoSeed: 1,
    ...extra,
  };
}

const context = (bars: Record<string, readonly JournalBar[]> = {}, extra: Partial<SimulationContext> = {}): SimulationContext => ({
  afterCost: false,
  tagsOf: (item) => item.defaultTags,
  patterns: new Map(),
  barsOf: (item): TradeBars => {
    const found = bars[item.id];
    return found ? { kind: "loaded", bars: found } : { kind: "missing" };
  },
  ...extra,
});

const simple = (id: string, minute: number, sellPrice: number, extra: Partial<JournalTrade> = {}) =>
  trade(id, [fill("buy", minute, 1000, 10)], [fill("sell", minute + 10, sellPrice, 10)], extra);

describe("사지 않기 규칙", () => {
  const morning = simple("a", at(9, 30), 1100, { defaultTags: ["돌파매매"] });
  const late = simple("b", at(14, 0), 900, { code: "000660", defaultTags: ["추격매수"] });

  it("정한 시각부터와 그 전을 서로 겹치지 않게 뺀다", () => {
    const after = simulateRules([morning, late], [{ kind: "time", minute: at(14, 0), side: "after" }], context());
    const before = simulateRules([morning, late], [{ kind: "time", minute: at(14, 0), side: "before" }], context());
    expect([after.total, after.changedCount]).toEqual([1000, 1]);
    expect([before.total, before.changedCount]).toEqual([-1000, 1]);
  });

  it("태그와 종목으로 뺀다", () => {
    expect(simulateRules([morning, late], [{ kind: "tag", tag: "추격매수" }], context()).total).toBe(1000);
    expect(simulateRules([morning, late], [{ kind: "symbol", code: "005930" }], context()).total).toBe(-1000);
  });

  it("같은 매매에 겹치는 규칙은 한 번만 뺀다", () => {
    const rules = [{ kind: "tag", tag: "추격매수" }, { kind: "symbol", code: "000660" }] as const;
    const combined = simulateRules([morning, late], rules, context());
    expect([combined.total, combined.changedCount]).toEqual([1000, 1]);
  });

  it("내릴 때 더 산 매매는 빼지 않고 처음 산 수량만 남긴다", () => {
    const averaged = trade(
      "c",
      [fill("buy", at(9, 0), 1000, 10), fill("buy", at(9, 5), 800, 30)],
      [fill("sell", at(9, 30), 900, 40)],
      { styleIdx: 2, cost: 400 },
    );
    const gross = simulateRules([averaged], [{ kind: "no_add_down" }], context());
    const net = simulateRules([averaged], [{ kind: "no_add_down" }], context({}, { afterCost: true }));
    expect(gross.total).toBe(-1000);
    expect(net.total).toBe(-1100);
    expect(gross.trades[0]).toMatchObject({ skipped: false, changed: true });
    expect(simulateRules([averaged], [{ kind: "no_add_up" }], context()).total).toBe(averaged.gross);
  });
});

describe("하루 한도", () => {
  it("하루에 정한 횟수까지만 산 순서대로 남긴다", () => {
    const trades = [simple("c", at(11, 0), 900), simple("a", at(9, 0), 1100), simple("b", at(10, 0), 900)];
    const next = trade("d", [fill("buy", at(9, 0), 1000, 10, NEXT_DAY)], [fill("sell", at(9, 10), 900, 10, NEXT_DAY)]);
    const result = simulateRules([...trades, next], [{ kind: "daily_count", count: 1 }], context());
    expect(result.trades.filter((item) => !item.skipped).map((item) => item.trade.id)).toEqual(["a", "d"]);
  });

  it("그날 먼저 끝난 매매의 손실이 한도에 닿은 뒤부터 뺀다", () => {
    const open = trade("open", [fill("buy", at(9, 0), 1000, 10)], [fill("sell", at(15, 0), 0, 10)]);
    const loss = simple("loss", at(9, 5), 0);
    const during = simple("during", at(9, 10), 1100);
    const later = simple("later", at(9, 17), 1100);
    const result = simulateRules([open, loss, during, later], [{ kind: "daily_loss", manwon: 1 }], context());
    expect(result.trades.filter((item) => item.skipped).map((item) => item.trade.id)).toEqual(["later"]);
  });
});

describe("팔기 규칙", () => {
  const held = simple("a", at(9, 0), 1100);
  const bars = [
    bar(at(9, 0), 1000, 1000, 1000, 1000),
    bar(at(9, 1), 1000, 1040, 960, 1000),
    bar(at(9, 2), 1000, 1060, 990, 1050),
    bar(at(9, 10), 1050, 1120, 1050, 1100),
  ];

  it("한 봉에 손절과 익절이 함께 닿으면 손절을 먼저 친다", () => {
    const rules = [{ kind: "take", percent: 3 }, { kind: "stop", percent: 3 }] as const;
    expect(simulateRules([held], rules, context({ a: bars })).total).toBe(-300);
    expect(simulateRules([held], [{ kind: "take", percent: 3 }], context({ a: bars })).total).toBe(300);
  });

  it("시작가가 이미 넘어가 있으면 시작가에 판다", () => {
    const gap = [bars[0]!, bar(at(9, 1), 900, 910, 890, 900), bars[3]!];
    expect(simulateRules([held], [{ kind: "stop", percent: 3 }], context({ a: gap })).total).toBe(-1000);
  });

  it("마지막 봉에서는 실제로 판 가격을 넘는 값은 보지 않는다", () => {
    expect(simulateRules([held], [{ kind: "take", percent: 11 }], context({ a: bars })).total).toBe(held.gross);
  });

  it("정한 시간이 지난 첫 봉의 시작가에 판다", () => {
    const result = simulateRules([held], [{ kind: "hold", minutes: 2 }], context({ a: bars }));
    expect([result.total, result.changedCount, result.sellJudgedCount]).toEqual([0, 1, 1]);
  });

  it("나눠 판 수량은 그대로 두고 남은 수량에만 규칙을 적용한다", () => {
    const partial = trade("a", [fill("buy", at(9, 0), 1000, 10)], [fill("sell", at(9, 1), 1020, 5), fill("sell", at(9, 10), 1100, 5)]);
    const result = simulateRules([partial], [{ kind: "stop", percent: 1 }], context({ a: [bars[0]!, bar(at(9, 1), 1000, 1030, 995, 1020), bar(at(9, 2), 1000, 1000, 980, 985), bars[3]!] }));
    expect(result.total).toBe(5 * 20 + 5 * -10);
  });

  it("날을 넘긴 매매는 다음 날 봉까지 걷는다", () => {
    const swing = trade("a", [fill("buy", at(15, 0), 1000, 10)], [fill("sell", at(10, 0), 1100, 10, NEXT_DAY)]);
    const two = [bar(at(15, 0), 1000, 1000, 1000, 1000), bar(at(9, 0), 940, 950, 930, 940, NEXT_DAY), bar(at(10, 0), 1100, 1100, 1090, 1100, NEXT_DAY)];
    expect(simulateRules([swing], [{ kind: "stop", percent: 3 }], context({ a: two })).total).toBe(-600);
  });

  it("봉이 없거나 체결가와 맞지 않는 매매는 실제 손익으로 두고 센다", () => {
    const adjusted = bars.map((item) => ({ ...item, o: item.o / 5, h: item.h / 5, l: item.l / 5, c: item.c / 5 }));
    for (const candidate of [context(), context({ a: adjusted }), context({ a: bars.slice(1) })]) {
      const result = simulateRules([held], [{ kind: "stop", percent: 3 }], candidate);
      expect([result.total, result.missingCount, result.sellJudgedCount]).toEqual([held.gross, 1, 0]);
    }
  });

  it("아직 받지 않은 봉은 빠진 것과 따로 센다", () => {
    const result = simulateRules([held], [{ kind: "stop", percent: 3 }], context({}, { barsOf: () => ({ kind: "pending" }) }));
    expect([result.pendingCount, result.missingCount, result.total]).toEqual([1, 0, held.gross]);
  });

  it("바뀐 손익과 판 시각이 하루 손실 한도에 쓰인다", () => {
    const first = trade("a", [fill("buy", at(9, 0), 1000, 100)], [fill("sell", at(9, 10), 1100, 100)]);
    const second = simple("b", at(9, 5), 1100);
    const rules = [{ kind: "stop", percent: 3 }, { kind: "daily_loss", manwon: 0.2 }] as const;
    const result = simulateRules([first, second], rules, context({ a: bars }));
    expect(result.trades.map((item) => item.skipped)).toEqual([false, true]);
  });
});
