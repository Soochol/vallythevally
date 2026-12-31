import { describe, expect, it } from "vitest";
import type { JournalTrade } from "../journalTypes";
import type { SimulationContext, TradeBars } from "./ruleEngine";
import { findRules, type FoundRules } from "./ruleFinder";

const context: SimulationContext = { afterCost: true, tagsOf: (trade) => trade.defaultTags, patterns: new Map(), held: [], barsOf: () => ({ kind: "missing" }) };

function trade(index: number, entryMin: number, net: number, extra: Partial<JournalTrade> = {}): JournalTrade {
  const day = `2026-07-${String(1 + index).padStart(2, "0")}`;
  const ord = index * 1440 + entryMin;
  return {
    id: `${index}-${entryMin}`, code: String(index).padStart(6, "0"), name: `종목 ${index}`, venue: "krx", entryDay: day, exitDay: day, entryMin, exitMin: entryMin + 10,
    entryOrd: ord, exitOrd: ord + 10, gross: net, net, cost: 0, qty: 1, styleIdx: 0, buys: [], sells: [], defaultTags: [], defaultMemo: "", ...extra,
  } as unknown as JournalTrade;
}

function find(trades: readonly JournalTrade[], barsOf: (trade: JournalTrade) => TradeBars = context.barsOf): FoundRules {
  const steps = findRules(trades, { ...context, barsOf });
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
  }
}

const days = Array.from({ length: 20 }, (_, index) => index);
const midday = days.map((index) => trade(index, 700, 50_000));
const findingOf = (found: FoundRules, kind: string) => found.findings.find((finding) => finding.kind === kind)!;

describe("나에게 맞는 규칙 찾기", () => {
  it("앞뒤 절반에서 모두 잃은 시간대를 사지 않게 제안한다", () => {
    const found = find([...midday, ...days.filter((index) => index % 2 === 0).map((index) => trade(index, 545, -30_000))]);
    const { clear, trials, best } = findingOf(found, "hours");
    expect(clear).toBe(true);
    expect(trials[best]).toMatchObject({ spec: { from: 480, to: 570, mode: "never" }, difference: 300_000, changedCount: 10, firstHalf: 150_000, secondHalf: 150_000 });
    expect(found.together.specs).toEqual([trials[best]!.spec]);
  });

  it("앞 절반에서만 잃은 시간대와 한 건 덕분에 나아진 시간대는 제안하지 않는다", () => {
    const firstOnly = find([...midday, ...days.slice(0, 6).map((index) => trade(index, 545, -30_000))]);
    expect(findingOf(firstOnly, "hours").clear).toBe(false);
    const single = find([...midday, ...days.filter((index) => index % 2 === 0).map((index) => trade(index, 545, index === 10 ? -900_000 : 1_000))]);
    expect(findingOf(single, "hours").clear).toBe(false);
    expect(single.together.specs).toEqual([]);
  });

  it("다섯 건보다 적게 달라지거나 매매의 40%를 넘게 막는 규칙은 제안하지 않는다", () => {
    const few = find([...midday, ...[2, 6, 12, 16].map((index) => trade(index, 545, -30_000))]);
    expect(findingOf(few, "hours").clear).toBe(false);
    const most = find([...days.slice(0, 8).map((index) => trade(index, 700, 50_000)), ...days.map((index) => trade(index, 545, -30_000))]);
    expect(findingOf(most, "hours").clear).toBe(false);
  });

  it("효과가 같으면 가장 느슨한 값을 고르되, 옆 값이 이익이 아닌 값은 거른다", () => {
    const again = days.flatMap((index) => [trade(index, 600, -10_000), trade(index, 622, -40_000), trade(index, 760, 60_000), trade(index, 800, 50_000), trade(index, 820, 50_000)]);
    const { clear, trials, best } = findingOf(find(again), "cool");
    expect(clear).toBe(true);
    expect(trials[best]!.spec).toEqual({ kind: "cool", minutes: 20 });
  });

  it("태그는 실제로 붙인 것만 보고, 팔고 나서야 아는 태그는 뺀다", () => {
    const tagged = days.map((index) => trade(index, 720, -20_000, { defaultTags: index % 2 === 0 ? ["추격매수"] : ["손절지연"] }));
    expect(findingOf(find([...midday, ...tagged]), "tags").trials.map(({ spec }) => spec)).toEqual([{ kind: "tags", tags: ["추격매수"] }]);
  });

  it("분봉을 모르는 매매는 앞뒤 절반과 달라진 수에서 빼고 몇 건인지 알린다", () => {
    const climb = (index: number): JournalTrade => {
      const base = trade(index, 600, -30_000);
      const fill = (side: "buy" | "sell", minutes: number, price: number) => ({ side, day: base.entryDay, minutes, price, qty: 1 });
      return { ...base, buys: [fill("buy", 600, 1040)], sells: [fill("sell", 610, 1000)] } as unknown as JournalTrade;
    };
    const bars = (item: JournalTrade): TradeBars => {
      if (item.entryOrd < 20 * 1440 || item.buys.length === 0) return { kind: "capped" };
      const bar = (minutes: number, price: number) => ({ t: 0, o: price, h: price, l: price, c: price, v: 1, day: item.entryDay, minutes });
      return { kind: "loaded", bars: [bar(594, 1000), bar(595, 1000), bar(600, 1040), bar(610, 1000)] };
    };
    const trades = Array.from({ length: 30 }, (_, index) => climb(index));
    const { trials } = findingOf(find(trades, bars), "chase");
    expect(trials.find(({ spec }) => spec.kind === "chase" && spec.percent === 3)).toMatchObject({ changedCount: 10, firstHalf: 150_000, secondHalf: 150_000, unknownCount: 20 });
  });

  it("매매가 없으면 제안하지 않는다", () => {
    expect(find([]).together.specs).toEqual([]);
  });
});
