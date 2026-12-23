import { describe, expect, it } from "vitest";
import type { Quote } from "../../api/generated/Quote";
import type { WatchSection } from "../../lib/watchlist";
import {
  type ConsensusAxisPoint,
  PHONE_MAX_QUOTE_SUBSCRIPTIONS,
  PHONE_VIRTUAL_MAX_ROWS,
  type PhoneDirection,
} from "../phone-ui";
import {
  buildWatchMapTiles,
  deriveWatchConsensus,
  formatWatchConsensusSignal,
  planPhoneWatchList,
  planPhoneWatchTable,
  sortSectionSymbols,
  summarizeGroup,
  type WatchSortSnapshot,
} from "./model";

function makeQuote(symbol: string, overrides: Partial<Quote> = {}): Quote {
  return {
    symbol,
    price: 70_000,
    change: 1_000,
    changeRate: 1.45,
    volume: 100_000,
    t: 1_794_186_000,
    venue: "combined",
    tradedMillionWon: 5_000,
    source: "realtime",
    ...overrides,
  };
}

describe("sortSectionSymbols", () => {
  const codes = ["005930", "000660", "035420", "086520"] as const;
  const snapshots: Record<string, WatchSortSnapshot> = {
    "005930": { name: "삼성전자", quote: makeQuote("005930", { price: 72_000, changeRate: 1.5, tradedMillionWon: 9_000 }), micro: { programNetMillionWon: 300, whaleNetMillionWon: 120 } },
    "000660": { name: "SK하이닉스", quote: makeQuote("000660", { price: 210_000, changeRate: -2.1, tradedMillionWon: 12_000 }), micro: { programNetMillionWon: -400, whaleNetMillionWon: 500 } },
    "035420": { name: "NAVER", quote: makeQuote("035420", { price: 195_000, changeRate: 1.5, tradedMillionWon: undefined }), micro: { programNetMillionWon: undefined, whaleNetMillionWon: undefined } },
    "086520": { name: "에코프로", quote: undefined, micro: { programNetMillionWon: 100, whaleNetMillionWon: undefined } },
  };
  const snapshotOf = (code: string): WatchSortSnapshot => snapshots[code] ?? {};

  it("manual preserves saved order", () => {
    expect(sortSectionSymbols(codes, { key: "manual", direction: "asc" }, snapshotOf)).toEqual(codes);
  });

  it("sorts numeric metrics with missing values always last and code tie-break", () => {
    expect(sortSectionSymbols(codes, { key: "changeRate", direction: "desc" }, snapshotOf)).toEqual([
      "005930",
      "035420",
      "000660",
      "086520",
    ]);
    expect(sortSectionSymbols(codes, { key: "changeRate", direction: "asc" }, snapshotOf)).toEqual([
      "000660",
      "005930",
      "035420",
      "086520",
    ]);
    expect(sortSectionSymbols(codes, { key: "tradedValue", direction: "desc" }, snapshotOf)).toEqual([
      "000660",
      "005930",
      "035420",
      "086520",
    ]);
    expect(sortSectionSymbols(codes, { key: "program", direction: "desc" }, snapshotOf)).toEqual([
      "005930",
      "086520",
      "000660",
      "035420",
    ]);
    expect(sortSectionSymbols(codes, { key: "whale", direction: "desc" }, snapshotOf)).toEqual([
      "000660",
      "005930",
      "035420",
      "086520",
    ]);
  });

  it("sorts by name in Korean locale order", () => {
    expect(sortSectionSymbols(codes, { key: "name", direction: "asc" }, snapshotOf)).toEqual([
      "005930",
      "086520",
      "035420",
      "000660",
    ]);
  });
});

describe("summarizeGroup", () => {
  it("computes average changeRate and direction across valid quotes", () => {
    const quotes: Record<string, Quote | undefined> = {
      A: makeQuote("A", { changeRate: 3.0 }),
      B: makeQuote("B", { changeRate: -1.0 }),
      C: undefined,
    };
    expect(summarizeGroup(["A", "B", "C"], (code) => quotes[code])).toEqual({
      count: 3,
      avgChangeRate: 1.0,
      direction: "up",
      expected: false,
    });
    expect(summarizeGroup(["C"], (code) => quotes[code])).toEqual({
      count: 1,
      avgChangeRate: null,
      direction: "flat",
      expected: false,
    });
  });

  it("marks the average as expected when any averaged rate is an expected price", () => {
    const quotes: Record<string, Quote | undefined> = {
      A: makeQuote("A", { changeRate: 3.0 }),
      B: makeQuote("B", { changeRate: -1.0, source: "expected" }),
      C: makeQuote("C", { changeRate: Number.NaN, source: "expected" }),
    };
    const summary = (codes: string[]) => summarizeGroup(codes, (code) => quotes[code]);
    expect(summary(["A", "B"]).expected).toBe(true);
    expect(summary(["B", "A"]).expected).toBe(true);
    expect(summary(["A", "C"]).expected).toBe(false);
  });
});

describe("deriveWatchConsensus", () => {
  it("derives 5 canonical axes from quote and micro data", () => {
    const quote = makeQuote("005930", { change: 2_000, changeRate: 2.5, volume: 500_000 });
    const axes = deriveWatchConsensus(quote, { whaleNetMillionWon: 800, programNetMillionWon: -1_000 });
    expect(axes.map((a) => a.key)).toEqual(["whale", "program", "broker", "etf", "pressure"]);
    expect(axes[0]).toMatchObject({ key: "whale", direction: "up" });
    expect(axes[0]!.strength).toBeGreaterThan(0);
    expect(axes[1]).toMatchObject({ key: "program", direction: "down" });
    expect(axes[1]!.strength).toBeGreaterThan(0);
    expect(axes[2]).toEqual({ key: "broker", label: "외국계 창구", direction: "flat", strength: 0 });
    expect(axes[3]).toEqual({ key: "etf", label: "ETF", direction: "flat", strength: 0 });
    expect(axes[4]).toMatchObject({ key: "pressure", direction: "up" });
    expect(axes[4]!.strength).toBeCloseTo(0.5);
  });

  it("keeps pressure flat when volume is zero or quote is missing", () => {
    const zeroVol = makeQuote("005930", { change: 500, changeRate: 1.0, volume: 0 });
    const axes = deriveWatchConsensus(zeroVol, { whaleNetMillionWon: undefined, programNetMillionWon: undefined });
    expect(axes.every((axis) => axis.direction === "flat" && axis.strength === 0)).toBe(true);
  });
});

describe("formatWatchConsensusSignal", () => {
  const makeAxes = (dirs: readonly PhoneDirection[]): readonly ConsensusAxisPoint[] =>
    dirs.map((dir, index) => ({
      key: (["whale", "program", "broker", "etf", "pressure"] as const)[index % 5]!,
      label: `축${index}`,
      direction: dir,
      strength: dir === "flat" ? 0 : 0.6,
    }));

  it("returns null when fewer than 3 axes agree", () => {
    expect(formatWatchConsensusSignal(makeAxes(["flat", "flat", "flat", "flat", "flat"]))).toBeNull();
    expect(formatWatchConsensusSignal(makeAxes(["up", "flat", "flat", "flat", "flat"]))).toBeNull();
    expect(formatWatchConsensusSignal(makeAxes(["up", "up", "down", "flat", "flat"]))).toBeNull();
    expect(formatWatchConsensusSignal(makeAxes(["down", "down", "flat", "flat", "flat"]))).toBeNull();
  });

  it("formats 3 or 4 aligned axes as N축 매수/매도", () => {
    expect(formatWatchConsensusSignal(makeAxes(["up", "up", "up", "flat", "flat"]))).toBe("3축 매수");
    expect(formatWatchConsensusSignal(makeAxes(["down", "down", "down", "up", "flat"]))).toBe("3축 매도");
    expect(formatWatchConsensusSignal(makeAxes(["up", "up", "up", "up", "down"]))).toBe("4축 매수");
    expect(formatWatchConsensusSignal(makeAxes(["down", "down", "down", "down", "flat"]))).toBe("4축 매도");
  });

  it("formats 5 aligned axes as 5축 모두 매수/매도", () => {
    expect(formatWatchConsensusSignal(makeAxes(["up", "up", "up", "up", "up"]))).toBe("5축 모두 매수");
    expect(formatWatchConsensusSignal(makeAxes(["down", "down", "down", "down", "down"]))).toBe("5축 모두 매도");
  });

  it("returns null on a tie", () => {
    expect(formatWatchConsensusSignal(makeAxes(["up", "up", "up", "down", "down", "down"]))).toBeNull();
  });
});

describe("buildWatchMapTiles", () => {
  it("marks the rate of an expected price tile with *", () => {
    const [expected, traded] = buildWatchMapTiles(["100000", "100001"], (code) => code, (code) => makeQuote(code, { changeRate: 2, source: code === "100000" ? "expected" : "realtime" }));
    expect([expected?.sublabel, traded?.sublabel]).toEqual(["▲ +2.00%*", "▲ +2.00%"]);
  });

  it("caps unique tiles at 24 and falls back to weight 1 when tradedMillionWon is missing", () => {
    const codes = Array.from({ length: 40 }, (_, i) => String(100000 + i));
    const tiles = buildWatchMapTiles(
      ["100000", ...codes],
      (code) => `종목-${code}`,
      (code) =>
        code === "100000"
          ? makeQuote(code, { changeRate: 2.34, tradedMillionWon: 12_000 })
          : code === "100001"
            ? makeQuote(code, { changeRate: -1.2, tradedMillionWon: 0 })
            : undefined,
    );
    expect(tiles).toHaveLength(PHONE_MAX_QUOTE_SUBSCRIPTIONS);
    expect(tiles[0]).toEqual({
      id: "100000",
      label: "종목-100000",
      sublabel: "▲ +2.34%",
      weight: 12_000,
      changeRate: 2.34,
      direction: "up",
    });
    expect(tiles[1]).toEqual({
      id: "100001",
      label: "종목-100001",
      sublabel: "▼ −1.20%",
      weight: 1,
      changeRate: -1.2,
      direction: "down",
    });
    expect(tiles[2]).toMatchObject({ id: "100002", weight: 1, changeRate: 0, direction: "flat", sublabel: undefined });
  });
});

describe("planPhoneWatchList", () => {
  const symbols200 = Array.from({ length: 200 }, (_, i) => String(100000 + i));
  const singleSection: readonly WatchSection[] = [{ group: { id: "g1", name: "기본", symbols: symbols200 }, symbols: symbols200 }];

  it("virtualizes 200 symbols to <=30 rendered rows and <=24 strictly visible leased symbols", () => {
    const plan = planPhoneWatchList({
      sections: singleSection,
      heads: ["none"],
      rowHeight: 52,
      memoHeight: 44,
      blankHeight: 24,
      scrollTop: 0,
      viewportHeight: 624,
    });
    expect(plan.totalRowCount).toBe(200);
    expect(plan.renderedRowCount).toBeLessThanOrEqual(PHONE_VIRTUAL_MAX_ROWS);
    expect(plan.renderedRowCount).toBe(18);
    expect(plan.leasedSymbols).toHaveLength(12);
    expect(plan.leasedSymbols.length).toBeLessThanOrEqual(PHONE_MAX_QUOTE_SUBSCRIPTIONS);
    expect(plan.slices[0]!.paddingTop).toBe(0);
    expect(plan.slices[0]!.paddingBottom).toBe((200 - 18) * 52);
  });

  it("shifts visible leased window when scrolled down and still caps rendered rows at 30", () => {
    const plan = planPhoneWatchList({
      sections: singleSection,
      heads: ["none"],
      rowHeight: 44,
      memoHeight: 44,
      blankHeight: 24,
      scrollTop: 44 * 80,
      viewportHeight: 1_200,
    });
    expect(plan.renderedRowCount).toBeLessThanOrEqual(PHONE_VIRTUAL_MAX_ROWS);
    expect(plan.leasedSymbols.length).toBeLessThanOrEqual(PHONE_MAX_QUOTE_SUBSCRIPTIONS);
    expect(plan.leasedSymbols[0]).toBe(symbols200[80]);
  });

  it("handles grouped lists with empty sections and deduplicates leased symbols", () => {
    const sections: readonly WatchSection[] = [
      { group: { id: "g1", name: "반도체", symbols: ["005930", "000660"] }, symbols: ["005930", "000660"] },
      { group: { id: "g2", name: "빈 메모", symbols: [] }, symbols: [] },
      { group: { id: "g3", name: "중복", symbols: ["005930", "207940"] }, symbols: ["005930", "207940"] },
    ];
    const plan = planPhoneWatchList({
      sections,
      heads: ["memo", "memo", "blank"],
      rowHeight: 52,
      memoHeight: 44,
      blankHeight: 24,
      scrollTop: 0,
      viewportHeight: 624,
    });
    expect(plan.slices[1]).toMatchObject({ start: 0, end: 0, paddingTop: 0, paddingBottom: 0 });
    expect(plan.leasedSymbols).toEqual(["005930", "000660", "207940"]);
  });
});

describe("planPhoneWatchTable", () => {
  it("caps table DOM rows at 30 and visible leased window at 24", () => {
    const plan = planPhoneWatchTable({
      totalCount: 200,
      rowHeight: 44,
      scrollTop: 44 * 50,
      viewportHeight: 1_320,
    });
    expect(plan.renderedRowCount).toBeLessThanOrEqual(PHONE_VIRTUAL_MAX_ROWS);
    expect(plan.visibleEnd - plan.visibleStart).toBeLessThanOrEqual(PHONE_MAX_QUOTE_SUBSCRIPTIONS);
    expect(plan.paddingTop).toBe(plan.start * 44);
    expect(plan.paddingBottom).toBe((200 - plan.end) * 44);
  });
});
