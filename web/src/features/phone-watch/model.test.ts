import { describe, expect, it } from "vitest";
import type { Quote } from "../../api/generated/Quote";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS, PHONE_VIRTUAL_MAX_ROWS } from "../phone-ui";
import {
  planPhoneWatchTable,
  sortSectionSymbols,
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
