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

  test("F36: reports zero and flat direction when cumulative series stays flat across recent 30 minutes", () => {
    const startSec = Date.parse("2026-11-09T09:00:00+09:00") / 1000;
    const totalPoints = STRIP_BUCKETS + 1;
    const model = buildStockFlowModel({
      tickCvd: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: Array.from({ length: totalPoints }, (_, i) => ({
          t: startSec + i * 60,
          whaleNetMillionWon: 1_000,
          largeNetMillionWon: 0,
          midNetMillionWon: 0,
          retailNetMillionWon: 0,
        })),
      },
      program: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: Array.from({ length: totalPoints }, (_, i) => ({
          t: startSec + i * 60,
          netBuyAmountMillionWon: 1_000,
          netBuyQty: 10_000,
          buyAmountMillionWon: 1_200,
          sellAmountMillionWon: 200,
          programSharePct: 18.0,
        })),
      },
      foreignBroker: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: Array.from({ length: totalPoints }, (_, i) => ({
          t: startSec + i * 60,
          foreignEstNetQty: 10_000,
          top5ForeignNetQty: 10_000,
        })),
      },
      etf: null,
      tapeVelocity: null,
    });

    const [whale, program, broker] = model.axes;
    expect(whale?.kind).toBe("available");
    expect(program?.kind).toBe("available");
    expect(broker?.kind).toBe("available");
    if (whale?.kind === "available" && program?.kind === "available" && broker?.kind === "available") {
      expect(whale.direction).toBe("flat");
      expect(whale.valueText).toBe("0.0억");
      expect(whale.evidence).toContain("균형 0.0억");
      expect(program.direction).toBe("flat");
      expect(program.valueText).toBe("0.0억");
      expect(broker.direction).toBe("flat");
      expect(broker.valueText).toBe("0주");
    }
    expect(model.buyCount).toBe(0);
    expect(model.sellCount).toBe(0);
  });

  test("F36: reports negative net sell and down direction when cumulative positive series declines by 2.9억 over 30 minutes", () => {
    const startSec = Date.parse("2026-11-09T09:00:00+09:00") / 1000;
    const cumMillion = [1_000, ...Array.from({ length: STRIP_BUCKETS }, (_, i) => 1_000 - i * 10)];
    const cumQty = [10_000, ...Array.from({ length: STRIP_BUCKETS }, (_, i) => 10_000 - i * 100)];
    const model = buildStockFlowModel({
      tickCvd: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: cumMillion.map((val, i) => ({
          t: startSec + i * 60,
          whaleNetMillionWon: val,
          largeNetMillionWon: 0,
          midNetMillionWon: 0,
          retailNetMillionWon: 0,
        })),
      },
      program: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: cumMillion.map((val, i) => ({
          t: startSec + i * 60,
          netBuyAmountMillionWon: val,
          netBuyQty: val * 10,
          buyAmountMillionWon: 1_500,
          sellAmountMillionWon: 1_500 - val,
          programSharePct: 12.5,
        })),
      },
      foreignBroker: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: cumQty.map((qty, i) => ({
          t: startSec + i * 60,
          foreignEstNetQty: qty,
          top5ForeignNetQty: qty,
        })),
      },
      etf: null,
      tapeVelocity: null,
    });

    const [whale, program, broker] = model.axes;
    expect(whale?.kind).toBe("available");
    expect(program?.kind).toBe("available");
    expect(broker?.kind).toBe("available");
    if (whale?.kind === "available" && program?.kind === "available" && broker?.kind === "available") {
      expect(whale.direction).toBe("down");
      expect(whale.valueText).toBe("-2.9억");
      expect(whale.evidence).toBe("최근 30분 순매도 -2.9억");
      expect(program.direction).toBe("down");
      expect(program.valueText).toBe("-2.9억");
      expect(program.evidence).toContain("순매도 -2.9억");
      expect(broker.direction).toBe("down");
      expect(broker.valueText).toBe("-2,900주");
      expect(broker.evidence).toBe("상위 창구 30분 순매도 -2,900주");
    }
    expect(model.buyCount).toBe(0);
    expect(model.sellCount).toBe(3);
  });

  test("F36: resets intraday diff at KST day boundary and handles sparse empty minutes", () => {
    const day1Close = Date.parse("2026-11-09T15:20:00+09:00") / 1000;
    const day2Open = Date.parse("2026-11-10T09:00:00+09:00") / 1000;
    const model = buildStockFlowModel({
      tickCvd: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: day1Close - 60, whaleNetMillionWon: 1_000, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
          { t: day1Close, whaleNetMillionWon: 1_000, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
          { t: day2Open, whaleNetMillionWon: 50, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
          { t: day2Open + 300, whaleNetMillionWon: 80, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
        ],
      },
      program: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: day1Close - 60, netBuyAmountMillionWon: 1_000, netBuyQty: 1_000, buyAmountMillionWon: 1_000, sellAmountMillionWon: 0, programSharePct: 10 },
          { t: day1Close, netBuyAmountMillionWon: 1_000, netBuyQty: 1_000, buyAmountMillionWon: 1_000, sellAmountMillionWon: 0, programSharePct: 10 },
          { t: day2Open, netBuyAmountMillionWon: 50, netBuyQty: 50, buyAmountMillionWon: 50, sellAmountMillionWon: 0, programSharePct: 10 },
          { t: day2Open + 300, netBuyAmountMillionWon: 80, netBuyQty: 80, buyAmountMillionWon: 80, sellAmountMillionWon: 0, programSharePct: 10 },
        ],
      },
      foreignBroker: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: day1Close - 60, foreignEstNetQty: 5_000, top5ForeignNetQty: 5_000 },
          { t: day1Close, foreignEstNetQty: 5_000, top5ForeignNetQty: 5_000 },
          { t: day2Open, foreignEstNetQty: 300, top5ForeignNetQty: 300 },
          { t: day2Open + 300, foreignEstNetQty: 500, top5ForeignNetQty: 500 },
        ],
      },
      etf: null,
      tapeVelocity: null,
    });

    const [whale, program, broker] = model.axes;
    expect(whale?.kind).toBe("available");
    expect(program?.kind).toBe("available");
    expect(broker?.kind).toBe("available");
    if (whale?.kind === "available" && program?.kind === "available" && broker?.kind === "available") {
      expect(whale.direction).toBe("up");
      expect(whale.valueText).toBe("+10.8억");
      expect(program.direction).toBe("up");
      expect(program.valueText).toBe("+10.8억");
      expect(broker.direction).toBe("up");
      expect(broker.valueText).toBe("+5,500주");
    }
  });
});
