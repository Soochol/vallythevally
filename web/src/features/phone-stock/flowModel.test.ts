import { describe, expect, test } from "vitest";
import { buildStockFlowModel, STRIP_BUCKETS } from "./flowModel";

describe("buildStockFlowModel", () => {
  test("computes 5 axes and consensus dots without composite score when all sources are ready", () => {
    const model = buildStockFlowModel({
      tickCvd: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: 1000, whaleNetMillionWon: 120, largeNetMillionWon: 10, midNetMillionWon: 0, retailNetMillionWon: -20 },
          { t: 1060, whaleNetMillionWon: 180, largeNetMillionWon: 20, midNetMillionWon: 0, retailNetMillionWon: -10 },
        ],
      },
      program: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: 1000, netBuyAmountMillionWon: 90, netBuyQty: 1200, buyAmountMillionWon: 140, sellAmountMillionWon: 50, programSharePct: 24.2 },
        ],
      },
      foreignBroker: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: 1000, foreignEstNetQty: 15_000, top5ForeignNetQty: 12_000 },
        ],
      },
      etf: {
        code: "005930",
        name: "삼성전자",
        ma: { ma20: "above", ma60: "above", ma120: "above" },
        maAsOf: "2026-11-09",
        holders: [
          {
            weightBps: 2500,
            fund: {
              code: "069500",
              name: "KODEX 200",
              issuer: "삼성",
              style: "passive",
              benchmark: "KOSPI 200",
              holdingsCount: 200,
              top5WeightBps: 4200,
              effectiveHoldings: 40,
              status: { source: "snapshot", holdingsAsOf: "2026-11-09", lastAttemptAt: null, refreshFailed: false },
              recentActivity: null,
              latestAumWon: 6_000_000_000_000,
              netFlow5dWon: 150_000_000_000,
            },
          },
        ],
      },
      tapeVelocity: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: 1000, tps: 12, turnoverMillionWon: 45, buyRatioPct: 35, strength: 88 },
        ],
      },
    });

    expect(model.totalCount).toBe(5);
    expect(model.availableCount).toBe(5);
    expect(model.buyCount).toBe(4);
    expect(model.sellCount).toBe(1);
    expect(model.consensusAxes).toHaveLength(5);
    expect(model.axes.every((axis) => axis.strip.length === STRIP_BUCKETS)).toBe(true);
    expect(model.axes[0]!.kind).toBe("available");
    expect(model.axes[4]!.kind).toBe("available");
    if (model.axes[4]!.kind === "available") {
      expect(model.axes[4]!.direction).toBe("down");
    }
  });

  test("marks missing axes cleanly and reports remaining available count", () => {
    const model = buildStockFlowModel({
      tickCvd: { symbol: "005930", period: "1m", state: "disabled", points: [] },
      program: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: 1000, netBuyAmountMillionWon: -240, netBuyQty: -3000, buyAmountMillionWon: 10, sellAmountMillionWon: 250, programSharePct: 18.5 },
        ],
      },
      foreignBroker: null,
      etf: null,
      tapeVelocity: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [{ t: 1000, tps: 5, turnoverMillionWon: 20, buyRatioPct: 64, strength: 132 }],
      },
    });

    expect(model.availableCount).toBe(2);
    expect(model.buyCount).toBe(1);
    expect(model.sellCount).toBe(1);
    expect(model.axes.filter((axis) => axis.kind === "missing")).toHaveLength(3);
    expect(model.consensusAxes.find((axis) => axis.key === "whale")?.direction).toBe("flat");
  });
});
