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
    holdDays: 0, holdMin: 0, holdBucket: 0, buys, sells, qty, buyAmt, sellAmt, fee: cost, tax: 0, cost, costEstimated: true,
    gross: sellAmt - buyAmt, net: sellAmt - buyAmt - cost, avgBuy: buyAmt / qty, avgSell: sellAmt / qty,
    afterBuy: null, exitRet: 0, styleIdx: 0, entrySlot: 1, exitSlot: 1, pairIdx: 0,
    defaultTags: [], defaultMemo: "", demoSeed: 1,
    ...extra,
  };
}

const context = (bars: Record<string, readonly JournalBar[]> = {}, extra: Partial<SimulationContext> = {}): SimulationContext => ({
  afterCost: false,
  tagsOf: (item) => item.defaultTags,
  patterns: new Map(),
  held: [],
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

  it("같은 시간의 사지 않기와 그때에만 사기는 서로 겹치지 않게 뺀다", () => {
    const after = simulateRules([morning, late], [{ kind: "hours", from: at(14, 0), to: at(20, 0), mode: "never" }], context());
    const before = simulateRules([morning, late], [{ kind: "hours", from: at(14, 0), to: at(20, 0), mode: "only" }], context());
    expect([after.total, after.changedCount]).toEqual([1000, 1]);
    expect([before.total, before.changedCount]).toEqual([-1000, 1]);
  });

  it("그때에만 사기를 둘 두면 어느 한쪽에 든 매매를 남긴다", () => {
    const noon = simple("n", at(12, 0), 900);
    const rules = [{ kind: "hours", from: at(9, 0), to: at(10, 0), mode: "only" }, { kind: "hours", from: at(14, 0), to: at(15, 0), mode: "only" }] as const;
    expect(simulateRules([morning, noon, late], rules, context()).trades.map((item) => item.skipped)).toEqual([false, true, false]);
  });

  it("산 자리를 모르는 매매는 지킨 것으로 치지 않고 센다", () => {
    const result = simulateRules([morning], [{ kind: "pattern", key: "x" }], context());
    expect([result.total, result.unmeasuredCount]).toEqual([1000, 1]);
  });

  it("태그와 종목으로 뺀다", () => {
    expect(simulateRules([morning, late], [{ kind: "tags", tags: ["추격매수"] }], context()).total).toBe(1000);
    expect(simulateRules([morning, late], [{ kind: "symbols", codes: ["005930"] }], context()).total).toBe(-1000);
  });

  it("같은 매매에 겹치는 규칙은 한 번만 뺀다", () => {
    const rules = [{ kind: "tags", tags: ["추격매수"] }, { kind: "symbols", codes: ["000660"] }] as const;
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
    const gross = simulateRules([averaged], [{ kind: "add", when: "down" }], context());
    const net = simulateRules([averaged], [{ kind: "add", when: "down" }], context({}, { afterCost: true }));
    expect(gross.total).toBe(-1000);
    expect(net.total).toBe(-1100);
    expect(gross.trades[0]).toMatchObject({ skipped: false, changed: true });
    expect(simulateRules([averaged], [{ kind: "add", when: "up" }], context()).total).toBe(averaged.gross);
  });
});

describe("급히 오를 때 사지 않기", () => {
  const rule = [{ kind: "chase", percent: 3 }] as const;
  const bought = simple("a", at(10, 0), 900);
  const rising = (before: number) => [bar(at(9, 54), 900, 900, 900, 900), bar(at(9, 55), 960, 970, 950, before), bar(at(9, 58), 990, 990, 990, 990), bar(at(10, 0), 1000, 1000, 1000, 1000), bar(at(10, 10), 900, 900, 900, 900)];

  it("산 때 5분 전의 종가보다 정한 만큼 올라 있으면 뺀다", () => {
    expect(simulateRules([bought], rule, context({ a: rising(970) })).trades[0]!.skipped).toBe(true);
    expect(simulateRules([bought], rule, context({ a: rising(980) })).trades[0]!.skipped).toBe(false);
  });

  it("장이 열리고 5분이 안 됐으면 그날 첫 시가에 견준다", () => {
    const early = simple("a", at(9, 2), 900);
    const bars = [bar(at(15, 20), 500, 500, 500, 500, "2026-07-17"), bar(at(9, 0), 960, 990, 960, 990), bar(at(9, 2), 1000, 1000, 1000, 1000), bar(at(9, 12), 900, 900, 900, 900)];
    expect(simulateRules([early], rule, context({ a: bars })).trades[0]!.skipped).toBe(true);
  });

  it("봉이 없으면 실제 손익으로 두고 센다", () => {
    const result = simulateRules([bought], rule, context());
    expect([result.total, result.missingCount]).toEqual([bought.gross, 1]);
  });
});

describe("잃은 뒤 쉬기", () => {
  const loss = simple("loss", at(9, 0), 900);
  const again = simple("again", at(9, 30), 900);
  const third = simple("third", at(9, 55), 1100);

  it("잃고 끝난 뒤 정한 시간 안에 산 매매를 빼고, 뺀 매매의 손실은 세지 않는다", () => {
    const result = simulateRules([loss, again, third], [{ kind: "cool", minutes: 20 }], context());
    expect(result.trades.map((item) => item.skipped)).toEqual([false, true, false]);
  });

  it("다음 날로는 넘기지 않는다", () => {
    const late = trade("late", [fill("buy", at(19, 50), 1000, 10)], [fill("sell", at(19, 59), 900, 10)]);
    const morning = trade("morning", [fill("buy", at(9, 0), 1000, 10, NEXT_DAY)], [fill("sell", at(9, 10), 1100, 10, NEXT_DAY)]);
    expect(simulateRules([late, morning], [{ kind: "cool", minutes: 720 }], context()).changedCount).toBe(0);
  });
});

describe("하루 한도", () => {
  it("하루에 정한 횟수까지만 산 순서대로 남긴다", () => {
    const trades = [simple("c", at(11, 0), 900), simple("a", at(9, 0), 1100), simple("b", at(10, 0), 900)];
    const next = trade("d", [fill("buy", at(9, 0), 1000, 10, NEXT_DAY)], [fill("sell", at(9, 10), 900, 10, NEXT_DAY)]);
    const result = simulateRules([...trades, next], [{ kind: "daily_count", count: 1 }], context());
    expect(result.trades.filter((item) => !item.skipped).map((item) => item.trade.id)).toEqual(["a", "d"]);
  });

  it("아직 들고 있는 매수도 그날 산 횟수에 센다", () => {
    const holding = simple("h", at(9, 0), 1000);
    const later = [simple("x", at(9, 30), 900), simple("y", at(10, 0), 900)];
    const skipped = (held: readonly JournalTrade[]) =>
      simulateRules(later, [{ kind: "daily_count", count: 2 }], context({}, { held })).trades.map((item) => item.skipped);
    expect([skipped([]), skipped([holding])]).toEqual([[false, false], [false, true]]);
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

  it("규칙이 닿은 봉에서 바로 판 매매는 지킨 것이다", () => {
    const stopped = simple("a", at(9, 0), 979);
    const falling = [bars[0]!, bar(at(9, 10), 990, 990, 975, 979)];
    const kept = [{ kind: "stop", percent: 2 }, { kind: "hold", minutes: 10 }] as const;
    for (const rule of kept) {
      const result = simulateRules([stopped], [rule], context({ a: falling }));
      expect([result.changedCount, result.total]).toEqual([0, -210]);
    }
  });

  it("마지막 봉에서는 실제로 판 가격을 넘는 값은 보지 않는다", () => {
    expect(simulateRules([held], [{ kind: "take", percent: 11 }], context({ a: bars })).total).toBe(held.gross);
  });

  it("정한 시간이 지난 첫 봉의 시작가에 판다", () => {
    const result = simulateRules([held], [{ kind: "hold", minutes: 2 }], context({ a: bars }));
    expect([result.total, result.changedCount, result.trades[0]!.exit]).toEqual([0, 1, { rule: "hold", value: 2, price: 1000 }]);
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
      expect([result.total, result.missingCount, result.changedCount]).toEqual([held.gross, 1, 0]);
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

describe("주식을 갖고 있지 않던 때의 값은 쓰지 않는다", () => {
  it("산 분에 다 판 매매는 팔기 규칙이 바꾸지 않는다", () => {
    const scalp = trade("s", [fill("buy", at(9, 0), 1000, 10)], [fill("sell", at(9, 0), 1030, 10)]);
    const result = simulateRules([scalp], [{ kind: "stop", percent: 1 }], context({ s: [bar(at(9, 0), 1000, 1035, 975, 980)] }));
    expect([result.total, result.changedCount, result.missingCount]).toEqual([300, 0, 0]);
  });

  it("더 산 봉에서는 종가만 본다", () => {
    const averaged = trade("a", [fill("buy", at(9, 0), 1000, 10), fill("buy", at(9, 5), 900, 10)], [fill("sell", at(9, 10), 910, 20)], { styleIdx: 2 });
    const two = [bar(at(9, 0), 1000, 1000, 1000, 1000), bar(at(9, 5), 1000, 1000, 895, 905), bar(at(9, 10), 905, 912, 905, 910)];
    expect(simulateRules([averaged], [{ kind: "take", percent: 3 }], context({ a: two })).total).toBe(-800);
  });

  it("일부만 판 봉의 고가와 저가는 남은 수량에 적용한다", () => {
    const partial = trade("p", [fill("buy", at(9, 0), 1000, 100)], [fill("sell", at(9, 5), 995, 1), fill("sell", at(9, 10), 990, 99)]);
    const three = [bar(at(9, 0), 1000, 1000, 1000, 1000), bar(at(9, 5), 999, 999, 900, 992), bar(at(9, 10), 992, 992, 988, 990)];
    expect(simulateRules([partial], [{ kind: "stop", percent: 2 }], context({ p: three })).total).toBe(-5 + 99 * -20);
  });

  it("일부를 판 뒤의 손절선은 남은 수량의 평균 매수가에서 잰다", () => {
    const rebought = trade(
      "m",
      [fill("buy", at(9, 0), 1000, 10), fill("buy", at(9, 2), 800, 5)],
      [fill("sell", at(9, 1), 1000, 5), fill("sell", at(9, 10), 900, 10)],
    );
    const four = [
      bar(at(9, 0), 1000, 1000, 1000, 1000),
      bar(at(9, 1), 1000, 1000, 1000, 1000),
      bar(at(9, 2), 800, 800, 800, 800),
      bar(at(9, 3), 900, 925, 900, 900),
      bar(at(9, 10), 900, 900, 900, 900),
    ];
    const result = simulateRules([rebought], [{ kind: "take", percent: 2 }], context({ m: four }));
    expect(result.total).toBe(10 * 18);
  });
});

describe("하루 손실 한도는 손실이 정해진 때에 센다", () => {
  const limit = [{ kind: "daily_loss", manwon: 10 }] as const;
  const later = trade("b", [fill("buy", at(10, 0), 10_000, 10)], [fill("sell", at(10, 5), 9_000, 10)], { code: "000660" });
  const skippedOf = (first: JournalTrade, afterCost = false, second = later) =>
    simulateRules([first, second], limit, context({}, { afterCost })).trades.find((item) => item.trade.id === second.id)!.skipped;

  it("나눠 팔아 정해진 손실은 판 때에 센다", () => {
    const first = trade("a", [fill("buy", at(9, 0), 10_000, 100)], [fill("sell", at(9, 5), 7_000, 90), fill("sell", at(15, 0), 10_000, 10)]);
    expect(skippedOf(first)).toBe(true);
  });

  it("세후에서는 판 수량만큼의 비용을 더해 센다", () => {
    const first = trade("a", [fill("buy", at(9, 0), 10_000, 100)], [fill("sell", at(9, 5), 8_900, 90), fill("sell", at(15, 0), 10_000, 10)], { cost: 4_000 });
    expect([skippedOf(first), skippedOf(first, true)]).toEqual([false, true]);
  });

  it("날을 넘긴 매매의 손실은 판 날에 센다", () => {
    const swing = trade("a", [fill("buy", at(15, 0), 10_000, 100)], [fill("sell", at(9, 5), 7_000, 90, NEXT_DAY), fill("sell", at(15, 0), 10_000, 10, NEXT_DAY)]);
    const nextDay = trade("b", [fill("buy", at(10, 0), 10_000, 10, NEXT_DAY)], [fill("sell", at(10, 5), 9_000, 10, NEXT_DAY)], { code: "000660" });
    expect(skippedOf(swing, false, nextDay)).toBe(true);
  });
});

describe("실제 손익으로 둔 매매를 까닭마다 한 번만 센다", () => {
  const old = simple("old", at(9, 0), 1100, { defaultTags: ["x"] });
  const kept = simple("kept", at(10, 0), 1100);

  it("다른 규칙이 뺀 매매는 세지 않고, 상한과 실패를 따로 센다", () => {
    const stop = { kind: "stop", percent: 1 } as const;
    const kinds = (kind: "capped" | "failed" | "missing") =>
      simulateRules([old, kept], [{ kind: "tags", tags: ["x"] }, stop], context({}, { barsOf: () => ({ kind }) }));
    expect([kinds("capped").cappedCount, kinds("capped").missingCount]).toEqual([1, 0]);
    expect([kinds("failed").failedCount, kinds("failed").pendingCount]).toEqual([1, 0]);
    expect(kinds("missing").missingCount).toBe(1);
  });

  it("처음 산 수량만 남긴 매매는 실제 손익으로 둔 것이 아니다", () => {
    const averaged = trade("c", [fill("buy", at(9, 0), 1000, 10), fill("buy", at(9, 5), 800, 10)], [fill("sell", at(9, 30), 900, 20)], { styleIdx: 2 });
    const result = simulateRules([averaged], [{ kind: "add", when: "down" }, { kind: "stop", percent: 1 }], context());
    expect([result.missingCount, result.total]).toEqual([0, -1000]);
  });
});

describe("걸리는 규칙이 없으면 실제 손익 그대로다", () => {
  const flat = (from: number, to: number, day = DAY) => Array.from({ length: to - from + 1 }, (_, index) => bar(from + index, 1000, 1001, 999, 1000, day));
  const unreachable = [
    { kind: "stop", percent: 30 },
    { kind: "take", percent: 100 },
    { kind: "hold", minutes: 100_000 },
    { kind: "daily_count", count: 100 },
    { kind: "daily_loss", manwon: 100_000 },
  ] as const;
  const cases: readonly (readonly [string, JournalTrade, readonly JournalBar[]])[] = [
    ["나눠 판 매매", trade("p", [fill("buy", at(9, 0), 1000, 10)], [fill("sell", at(9, 2), 999, 3), fill("sell", at(9, 4), 1001, 7)], { cost: 37 }), flat(at(9, 0), at(9, 4))],
    ["불타기", trade("u", [fill("buy", at(9, 0), 999, 3), fill("buy", at(9, 2), 1001, 7)], [fill("sell", at(9, 4), 1000, 10)], { cost: 41, styleIdx: 1 }), flat(at(9, 0), at(9, 4))],
    [
      "날을 넘긴 매매",
      trade("w", [fill("buy", at(15, 0), 1000, 10)], [fill("sell", at(9, 1), 1001, 4, NEXT_DAY), fill("sell", at(9, 3), 999, 6, NEXT_DAY)], { cost: 23 }),
      [...flat(at(15, 0), at(15, 2)), ...flat(at(9, 0), at(9, 3), NEXT_DAY)],
    ],
    ["산 분에 판 매매", trade("m", [fill("buy", at(9, 0), 1000, 10)], [fill("sell", at(9, 0), 1001, 10)], { cost: 19 }), flat(at(9, 0), at(9, 0))],
  ];

  it.each(cases)("%s", (_, held, bars) => {
    for (const afterCost of [false, true]) {
      const result = simulateRules([held], unreachable, context({ [held.id]: bars }, { afterCost }));
      expect([result.total, result.changedCount]).toEqual([afterCost ? held.net : held.gross, 0]);
    }
  });
});
