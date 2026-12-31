import { describe, expect, it } from "vitest";
import type { Quote } from "../../api/generated/Quote";
import { summarizeGroup } from "./groupSummary";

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
