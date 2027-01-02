import { describe, expect, test } from "vitest";
import type { EtfStockHolders } from "../../api/generated/EtfStockHolders";
import { buildStockFlowModel, etfInflowText, type FlowAxisKey, type FlowWindowMinutes, type StockFlowInput } from "./flowModel";

const at = (time: string): number => Date.parse(`2026-11-10T${time}:00+09:00`) / 1000;

const EMPTY: StockFlowInput = { tickCvd: null, program: null, foreignBroker: null, tapeVelocity: null };

const whale = (points: readonly (readonly [number, number])[]): StockFlowInput["tickCvd"] => ({
  symbol: "005930",
  period: "1m",
  state: "ready",
  points: points.map(([t, value]) => ({ t, whaleNetMillionWon: value, largeNetMillionWon: 0, midNetMillionWon: 0, retailNetMillionWon: 0 })),
});

const pressure = (points: readonly (readonly [number, number])[]): StockFlowInput["tapeVelocity"] => ({
  symbol: "005930",
  period: "1m",
  state: "ready",
  points: points.map(([t, ratio]) => ({ t, tps: 1, turnoverMillionWon: 1, buyRatioPct: ratio, strength: 100 })),
});

const etf = (flows: readonly (number | null)[]): EtfStockHolders => ({
  code: "005930",
  name: "삼성전자",
  ma: { ma20: "above", ma60: "above", ma120: "above" },
  maAsOf: "2026-11-10",
  flow5dWon: null,
  holders: flows.map((netFlow5dWon, index) => ({
    weightBps: 100,
    fund: {
      code: `00000${index}`,
      name: "합성 ETF",
      issuer: "합성",
      style: "passive",
      picksStocks: false,
      benchmark: "합성",
      holdingsCount: 10,
      top5WeightBps: 100,
      effectiveHoldings: 10,
      status: { source: "snapshot", holdingsAsOf: "2026-11-10", lastAttemptAt: null, refreshFailed: false, holdingsUpdatedAt: null },
      recentActivity: null,
      latestAumWon: 1,
      netFlow5dWon,
    },
  })),
});

const textOf = (input: Partial<StockFlowInput>, key: FlowAxisKey, minutes: FlowWindowMinutes): string => {
  const cell = buildStockFlowModel({ ...EMPTY, ...input }).find((axis) => axis.key === key)!.cells[minutes];
  return cell.kind === "value" ? cell.text : cell.kind;
};

describe("buildStockFlowModel", () => {
  test("네 축을 표 순서대로 만들고 자료가 없는 축은 빈 칸이다", () => {
    const axes = buildStockFlowModel(EMPTY);
    expect(axes.map((axis) => axis.key)).toEqual(["whale", "program", "broker", "pressure"]);
    expect(axes.flatMap((axis) => [axis.cells[10].kind, axis.cells[30].kind])).toEqual(Array(8).fill("missing"));
  });

  test("최근 10분과 30분은 누적값의 차이를 각 창 안에서만 더한다", () => {
    const tickCvd = whale([[at("10:00"), 1_000], [at("10:10"), 900], [at("10:30"), 1_100], [at("10:39"), 1_150]]);
    expect(textOf({ tickCvd }, "whale", 10)).toBe("+2.5억");
    expect(textOf({ tickCvd }, "whale", 30)).toBe("+1.5억");
    const longer = whale([[at("10:00"), 1_000], [at("10:20"), 400], [at("10:39"), 450]]);
    expect(textOf({ tickCvd: longer }, "whale", 10)).toBe("+0.5억");
    expect(textOf({ tickCvd: longer }, "whale", 30)).toBe("−5.5억");
  });

  test("전날 누적값은 오늘 창에 섞지 않는다", () => {
    const tickCvd = whale([
      [Date.parse("2026-11-09T15:20:00+09:00") / 1000, 1_000],
      [at("09:00"), 50],
      [at("09:05"), 80],
    ]);
    expect(textOf({ tickCvd }, "whale", 10)).toBe("+0.8억");
  });

  test("보이는 값이 0이면 부호를 붙이지 않고 방향이 없다", () => {
    const tickCvd = whale([[at("10:00"), 100], [at("11:00"), 103]]);
    const cell = buildStockFlowModel({ ...EMPTY, tickCvd })[0]!.cells[10];
    expect(cell).toEqual({ kind: "value", text: "0.0억", direction: "flat" });
  });

  test("장중에 처음 받은 누적값은 창 안의 값으로 보이지 않는다", () => {
    const points = [[at("10:20"), 9_000], [at("10:25"), 9_200], [at("10:39"), 9_500]].map(([t, value]) => ({ t, netBuyAmountMillionWon: value }));
    const program = { symbol: "005930", period: "1m", state: "ready", points } as unknown as StockFlowInput["program"];
    expect(textOf({ program }, "program", 10)).toBe("+3.0억");
    expect(textOf({ program }, "program", 30)).toBe("missing");
  });

  test("개장 때부터 받은 누적값은 첫 분도 더한다", () => {
    const points = [[at("09:00"), 100], [at("09:05"), 300]].map(([t, value]) => ({ t, netBuyAmountMillionWon: value }));
    const program = { symbol: "005930", period: "1m", state: "ready", points } as unknown as StockFlowInput["program"];
    expect(textOf({ program }, "program", 10)).toBe("+3.0억");
  });

  test("창구는 추정값으로 바뀌기 전 누적을 합산하지 않는다", () => {
    const foreignBroker: StockFlowInput["foreignBroker"] = {
      symbol: "005930",
      period: "1m",
      state: "ready",
      points: [
        { t: at("09:00"), top5ForeignNetQty: -50_000 },
        { t: at("09:01"), foreignEstNetQty: 100_000, top5ForeignNetQty: -40_000 },
        { t: at("09:02"), foreignEstNetQty: 120_000, top5ForeignNetQty: -30_000 },
      ],
    };
    expect(textOf({ foreignBroker }, "broker", 30)).toBe("+20,000주");
  });

  test("체결 압력은 창 안 매수 비중의 평균이고 숫자가 아닌 점은 뺀다", () => {
    const tapeVelocity = pressure([[at("10:00"), 20], [at("10:25"), Number.NaN], [at("10:29"), 70]]);
    expect(textOf({ tapeVelocity }, "pressure", 10)).toBe("70%");
    expect(textOf({ tapeVelocity }, "pressure", 30)).toBe("45%");
  });

});

describe("etfInflowText", () => {
  test("5거래일 순유입인 ETF 수를 담은 ETF 수와 함께 말한다", () => {
    expect(etfInflowText(etf([5, -1, 2, null]))).toBe("2 / 4 유입");
  });

  test("값이 없거나 모두 0이면 말하지 않는다", () => {
    expect(etfInflowText(etf([null, 0]))).toBeNull();
    expect(etfInflowText(null)).toBeNull();
  });
});
