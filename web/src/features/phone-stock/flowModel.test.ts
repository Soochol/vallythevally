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
        flow5dWon: null,
        holders: [
          {
            weightBps: 2500,
            fund: {
              code: "069500",
              name: "KODEX 200",
              issuer: "삼성",
              style: "passive",
              picksStocks: false,
              benchmark: "KOSPI 200",
              holdingsCount: 200,
              top5WeightBps: 4200,
              effectiveHoldings: 40,
              status: { source: "snapshot", holdingsAsOf: "2026-11-09", lastAttemptAt: null, refreshFailed: false, holdingsUpdatedAt: null },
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

  test("F36/F43: resets intraday diff at KST day boundary and excludes prior-day cumulative jumps from recent 30m window", () => {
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
      expect(whale.valueText).toBe("+0.8억");
      expect(whale.evidence).toBe("최근 6분 순매수 +0.8억");
      expect(whale.strip.slice(0, 24).every((v) => v === null)).toBe(true);
      expect(whale.strip[24]).toBeCloseTo(1, 5);
      expect(whale.strip[25]).toBe(0);
      expect(whale.strip[29]).toBeCloseTo(0.6, 5);
      expect(program.direction).toBe("up");
      expect(program.valueText).toBe("+0.8억");
      expect(broker.direction).toBe("up");
      expect(broker.valueText).toBe("+500주");
    }
  });

  test("F43: excludes morning cumulative surge from sparse afternoon 30m window so direction is not inverted", () => {
    const morning = Date.parse("2026-11-10T09:05:00+09:00") / 1000;
    const afternoonA = Date.parse("2026-11-10T14:20:00+09:00") / 1000;
    const afternoonB = Date.parse("2026-11-10T14:30:00+09:00") / 1000;
    const model = buildStockFlowModel({
      tickCvd: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: morning, whaleNetMillionWon: 1_000, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
          { t: afternoonA, whaleNetMillionWon: 950, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
          { t: afternoonB, whaleNetMillionWon: 800, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
        ],
      },
      program: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: morning, netBuyAmountMillionWon: 1_000, netBuyQty: 1_000, buyAmountMillionWon: 1_000, sellAmountMillionWon: 0, programSharePct: 12 },
          { t: afternoonA, netBuyAmountMillionWon: 940, netBuyQty: 940, buyAmountMillionWon: 1_000, sellAmountMillionWon: 60, programSharePct: 12 },
          { t: afternoonB, netBuyAmountMillionWon: 840, netBuyQty: 840, buyAmountMillionWon: 1_000, sellAmountMillionWon: 160, programSharePct: 12 },
        ],
      },
      foreignBroker: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: morning, foreignEstNetQty: 10_000, top5ForeignNetQty: 10_000 },
          { t: afternoonA, foreignEstNetQty: 9_600, top5ForeignNetQty: 9_600 },
          { t: afternoonB, foreignEstNetQty: 9_000, top5ForeignNetQty: 9_000 },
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
      expect(whale.direction).toBe("down");
      expect(whale.valueText).toBe("-2.0억");
      expect(whale.evidence).toBe("최근 30분 순매도 -2.0억");
      expect(whale.strip[19]).toBeCloseTo(-50 / 150, 5);
      expect(whale.strip[20]).toBe(0);
      expect(whale.strip[29]).toBeCloseTo(-1, 5);
      expect(program.direction).toBe("down");
      expect(program.valueText).toBe("-1.6억");
      expect(broker.direction).toBe("down");
      expect(broker.valueText).toBe("-1,000주");
    }
    expect(model.buyCount).toBe(0);
    expect(model.sellCount).toBe(3);
  });

  test("F46: keeps direction flat when rounded display value is 0.0억", () => {
    const t0 = Date.parse("2026-11-10T10:00:00+09:00") / 1000;
    const model = buildStockFlowModel({
      tickCvd: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: t0, whaleNetMillionWon: 100, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
          { t: t0 + 60, whaleNetMillionWon: 103, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
        ],
      },
      program: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: t0, netBuyAmountMillionWon: 100, netBuyQty: 100, buyAmountMillionWon: 100, sellAmountMillionWon: 0, programSharePct: 5 },
          { t: t0 + 60, netBuyAmountMillionWon: 96, netBuyQty: 96, buyAmountMillionWon: 100, sellAmountMillionWon: 4, programSharePct: 5 },
        ],
      },
      foreignBroker: null,
      etf: null,
      tapeVelocity: null,
    });

    const t1 = Date.parse("2026-11-10T11:00:00+09:00") / 1000;
    const flatModel = buildStockFlowModel({
      tickCvd: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: t0, whaleNetMillionWon: 100, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
          { t: t1, whaleNetMillionWon: 103, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
        ],
      },
      program: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: t0, netBuyAmountMillionWon: 100, netBuyQty: 100, buyAmountMillionWon: 100, sellAmountMillionWon: 0, programSharePct: 5 },
          { t: t1, netBuyAmountMillionWon: 96, netBuyQty: 96, buyAmountMillionWon: 100, sellAmountMillionWon: 4, programSharePct: 5 },
        ],
      },
      foreignBroker: null,
      etf: null,
      tapeVelocity: null,
    });

    expect(model.axes[0]?.kind).toBe("available");
    const [whale, program] = flatModel.axes;
    expect(whale?.kind).toBe("available");
    expect(program?.kind).toBe("available");
    if (whale?.kind === "available" && program?.kind === "available") {
      expect(whale.valueText).toBe("0.0억");
      expect(whale.direction).toBe("flat");
      expect(whale.evidence).toContain("균형 0.0억");
      expect(program.valueText).toBe("0.0억");
      expect(program.direction).toBe("flat");
      expect(program.evidence).toContain("균형 0.0억");
    }
    expect(flatModel.buyCount).toBe(0);
    expect(flatModel.sellCount).toBe(0);
  });

  test("F47: skips non-finite points consistently across program, broker, whale, and pressure axes", () => {
    const t0 = Date.parse("2026-11-10T10:00:00+09:00") / 1000;
    const model = buildStockFlowModel({
      tickCvd: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: t0, whaleNetMillionWon: Number.NaN, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
          { t: t0 + 60, whaleNetMillionWon: 120, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
        ],
      },
      program: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: t0, netBuyAmountMillionWon: Number.NaN, netBuyQty: 0, buyAmountMillionWon: 0, sellAmountMillionWon: 0, programSharePct: Number.NaN },
          { t: t0 + 60, netBuyAmountMillionWon: -200, netBuyQty: -100, buyAmountMillionWon: 0, sellAmountMillionWon: 200, programSharePct: 14.2 },
        ],
      },
      foreignBroker: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: t0, foreignEstNetQty: Number.POSITIVE_INFINITY, top5ForeignNetQty: Number.NaN },
          { t: t0 + 60, foreignEstNetQty: 400, top5ForeignNetQty: 300 },
        ],
      },
      etf: null,
      tapeVelocity: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: t0, tps: 1, turnoverMillionWon: 1, buyRatioPct: Number.NaN, strength: Number.NaN },
          { t: t0 + 60, tps: 2, turnoverMillionWon: 2, buyRatioPct: 70, strength: 120 },
        ],
      },
    });

    for (const axis of model.axes) {
      if (axis.kind !== "available") continue;
      expect(axis.valueText).not.toContain("NaN");
      expect(axis.evidence).not.toContain("NaN");
      expect(axis.strip.every((v) => v === null || Number.isFinite(v))).toBe(true);
    }
    const [whale, program, broker, , pressure] = model.axes;
    expect(whale?.kind === "available" && whale.valueText).toBe("+1.2억");
    expect(program?.kind === "available" && program.valueText).toBe("-2.0억");
    expect(broker?.kind === "available" && broker.valueText).toBe("+400주");
    expect(pressure?.kind === "available" && pressure.valueText).toBe("70%");
  });

  test("F10/F11: aligns pressure direction with rounded %, averages same-bucket samples, guards NaN ETF weightBps, and labels non-1m spans accurately", () => {
    const t0 = Date.parse("2026-11-10T10:00:00+09:00") / 1000;
    const upModel = buildStockFlowModel({
      tickCvd: {
        symbol: "005930",
        period: "5m",
        state: "ready",
        points: [
          { t: t0, whaleNetMillionWon: 0, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
          { t: t0 + 300, whaleNetMillionWon: 150, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
        ],
      },
      program: null,
      foreignBroker: null,
      etf: {
        code: "005930",
        name: "삼성전자",
        ma: { ma20: "above", ma60: "above", ma120: "above" },
        maAsOf: "2026-11-10",
        flow5dWon: null,
        holders: [
          {
            weightBps: Number.NaN,
            fund: {
              code: "069500",
              name: "KODEX 200",
              issuer: "삼성",
              style: "passive",
              picksStocks: false,
              benchmark: "KOSPI 200",
              holdingsCount: 200,
              top5WeightBps: 4200,
              effectiveHoldings: 40,
              status: { source: "snapshot", holdingsAsOf: "2026-11-10", lastAttemptAt: null, refreshFailed: false, holdingsUpdatedAt: null },
              recentActivity: null,
              latestAumWon: 5_000_000_000_000,
              netFlow5dWon: 10_000_000_000,
            },
          },
        ],
      },
      tapeVelocity: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: t0, tps: 2, turnoverMillionWon: 10, buyRatioPct: 50.6, strength: 102 },
          { t: t0 + 20, tps: 2, turnoverMillionWon: 10, buyRatioPct: 50.6, strength: 102 },
        ],
      },
    });

    const whale = upModel.axes[0];
    const etf = upModel.axes[3];
    const pressure = upModel.axes[4];
    expect(whale?.kind === "available" && whale.evidence).toContain("최근 10분");
    expect(etf?.kind === "available" && etf.direction).toBe("up");
    expect(etf?.kind === "available" && etf.strength).toBe(1);
    expect(pressure?.kind === "available" && pressure.valueText).toBe("51%");
    expect(pressure?.kind === "available" && pressure.direction).toBe("up");

    const flatPressureModel = buildStockFlowModel({
      tickCvd: null,
      program: null,
      foreignBroker: null,
      etf: null,
      tapeVelocity: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [{ t: t0, tps: 2, turnoverMillionWon: 10, buyRatioPct: 50.4, strength: 100 }],
      },
    });
    const flatPressure = flatPressureModel.axes[4];
    expect(flatPressure?.kind === "available" && flatPressure.valueText).toBe("50%");
    expect(flatPressure?.kind === "available" && flatPressure.direction).toBe("flat");
    expect(flatPressure?.kind === "available" && flatPressure.strength).toBe(0);
    expect(flatPressure?.kind === "available" && flatPressure.normalizedValue).toBe(0);
  });

  test("F20: top5에서 fid267로 sourceSwitched 전환 시 전환 전 top5 누적 기준값을 합산해 방향을 반전시키지 않는다", () => {
    const t0 = Date.parse("2026-11-10T09:00:00+09:00") / 1000;
    const model = buildStockFlowModel({
      tickCvd: null,
      program: null,
      foreignBroker: {
        symbol: "005930",
        period: "1m",
        state: "ready",
        points: [
          { t: t0, top5ForeignNetQty: -50_000 },
          { t: t0 + 60, foreignEstNetQty: 100_000, top5ForeignNetQty: -40_000 },
          { t: t0 + 120, foreignEstNetQty: 120_000, top5ForeignNetQty: -30_000 },
        ],
      },
      etf: null,
      tapeVelocity: null,
    });

    const broker = model.axes[2];
    expect(broker?.kind).toBe("available");
    if (broker?.kind === "available") {
      expect(broker.direction).toBe("up");
      expect(broker.valueText).toBe("+20,000주");
      expect(broker.evidence).toBe("상위 창구 2분 순매수 +20,000주");
    }
    expect(model.buyCount).toBe(1);
    expect(model.sellCount).toBe(0);
  });

  test("120분·240분 주기에서도 정확한 봉 간격으로 시간 창과 요약 문구를 계산한다", () => {
    const kst0800 = Date.parse("2026-11-10T08:00:00+09:00") / 1000;
    for (const [period, stepSec, expectedSpan] of [
      ["120m", 7_200, "240분"],
      ["240m", 14_400, "480분"],
    ] as const) {
      const model = buildStockFlowModel({
        tickCvd: {
          symbol: "005930",
          period,
          state: "ready",
          points: [
            { t: kst0800, whaleNetMillionWon: 100, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
            { t: kst0800 + stepSec, whaleNetMillionWon: 250, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 },
          ],
        },
        program: null,
        foreignBroker: null,
        etf: null,
        tapeVelocity: null,
      });
      const whale = model.axes[0];
      expect(whale?.kind).toBe("available");
      if (whale?.kind === "available") {
        expect(whale.direction).toBe("up");
        expect(whale.evidence).toContain(`최근 ${expectedSpan}`);
      }
    }
  });
});
