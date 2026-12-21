import { describe, expect, it } from "vitest";
import type { MarketOverviewFuturesDay } from "../../api/generated/MarketOverviewFuturesDay";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import {
  formatContractMonthLabel,
  formatLedgerCoverage,
  formatSignedContracts,
  FUTURES_FLOW_STATUS_LABEL,
  futuresFlowStatusAt,
  futuresPriceSpark,
  latestFuturesFlow,
  sumFuturesPeriodFlow,
} from "./futuresModel";

const DAY = "2026-11-09";
const at = (clock: string, day = DAY) => Date.parse(`${day}T${clock}:00+09:00`) / 1000;

const point = (clock: string, extra: Partial<MarketOverviewIntradayPoint> = {}): MarketOverviewIntradayPoint => ({
  at: at(clock),
  individualEok: null,
  foreignEok: null,
  institutionEok: null,
  programEok: null,
  ...extra,
});

describe("futuresFlowStatusAt", () => {
  it("07:45~15:44는 잠정, 15:45~16:09는 집계 중, 16:10~07:44는 확정이다", () => {
    expect(futuresFlowStatusAt(at("07:44"), undefined)).toBe("confirmed");
    expect(futuresFlowStatusAt(at("07:45"), undefined)).toBe("provisional");
    expect(futuresFlowStatusAt(at("10:30"), undefined)).toBe("provisional");
    expect(futuresFlowStatusAt(at("15:44"), undefined)).toBe("provisional");
    expect(futuresFlowStatusAt(at("15:45"), undefined)).toBe("tallying");
    expect(futuresFlowStatusAt(at("15:50"), undefined)).toBe("tallying");
    expect(futuresFlowStatusAt(at("16:09"), undefined)).toBe("tallying");
    expect(futuresFlowStatusAt(at("16:10"), undefined)).toBe("confirmed");
    expect(futuresFlowStatusAt(at("21:00"), undefined)).toBe("confirmed");
    expect(FUTURES_FLOW_STATUS_LABEL).toEqual({
      provisional: "잠정",
      tallying: "집계 중",
      confirmed: "확정",
    });
  });

  it("직전 영업일 스냅샷이면 시각과 관계없이 확정이다", () => {
    expect(futuresFlowStatusAt(at("10:30"), "2026-11-06")).toBe("confirmed");
    expect(futuresFlowStatusAt(at("15:50"), "2026-11-06")).toBe("confirmed");
  });
});

describe("formatContractMonthLabel", () => {
  it("YYYYMM을 N월물로 바꾸고 잘못된 형식은 빈 문자열을 돌려준다", () => {
    expect(formatContractMonthLabel("202612")).toBe("12월물");
    expect(formatContractMonthLabel("202703")).toBe("3월물");
    expect(formatContractMonthLabel("202600")).toBe("");
    expect(formatContractMonthLabel("202613")).toBe("");
    expect(formatContractMonthLabel("")).toBe("");
  });
});

describe("formatSignedContracts", () => {
  it("부호와 천 단위 쉼표를 붙여 계약 수로 적는다", () => {
    expect(formatSignedContracts(3598)).toBe("+3,598계약");
    expect(formatSignedContracts(-1327)).toBe("−1,327계약");
    expect(formatSignedContracts(0)).toBe("0계약");
  });
});

describe("futuresPriceSpark", () => {
  it("08:45~15:45 선물 가격만 스파크라인으로 만들고 가격이 없으면 null이다", () => {
    expect(futuresPriceSpark(DAY, [point("09:00")], 560, 88, 36)).toBeNull();
    const spark = futuresPriceSpark(
      DAY,
      [
        point("08:40", { futuresPrice: 550 }),
        point("15:45", { futuresPrice: 564 }),
        point("08:45", { futuresPrice: 560 }),
        point("15:50", { futuresPrice: 570 }),
      ],
      562,
      88,
      36,
    )!;
    expect(spark.path).toBe("M0.0 36.0 L88.0 0.0");
    expect(spark.baseY).toBeCloseTo(18);
  });
});

describe("latestFuturesFlow", () => {
  it("시각 순 마지막 선물 수급과 계약 수를 읽고 없으면 null이다", () => {
    expect(latestFuturesFlow([])).toEqual({
      foreignEok: null,
      institutionEok: null,
      individualEok: null,
      foreignContracts: null,
      institutionContracts: null,
      individualContracts: null,
    });
    const snapshot = latestFuturesFlow([
      point("15:45", { futuresForeignEok: 3850, futuresForeignContracts: 3598 }),
      point("09:00", { futuresForeignEok: 100, futuresInstitutionEok: -80, futuresIndividualEok: -20, futuresInstitutionContracts: -90 }),
    ]);
    expect(snapshot).toEqual({
      foreignEok: 3850,
      institutionEok: -80,
      individualEok: -20,
      foreignContracts: 3598,
      institutionContracts: -90,
      individualContracts: null,
    });
  });
});

describe("sumFuturesPeriodFlow", () => {
  const days: MarketOverviewFuturesDay[] = [
    { date: "2026-11-05", foreignEok: -250, institutionEok: 130, individualEok: 120, foreignContracts: -430, institutionContracts: 220, individualContracts: 210 },
    { date: "2026-11-06", foreignEok: 420, institutionEok: -340, individualEok: -80, foreignContracts: 730, institutionContracts: -590 },
  ];

  it("일별 억원 합계를 구하고 계약 수는 모든 날에 값이 있는 주체만 합한다", () => {
    expect(sumFuturesPeriodFlow(days)).toEqual({
      foreignEok: 170,
      institutionEok: -210,
      individualEok: 40,
      foreignContracts: 300,
      institutionContracts: -370,
      individualContracts: null,
    });
    expect(sumFuturesPeriodFlow([])).toEqual({
      foreignEok: null,
      institutionEok: null,
      individualEok: null,
      foreignContracts: null,
      institutionContracts: null,
      individualContracts: null,
    });
  });
});

describe("formatLedgerCoverage", () => {
  it("원장 커버리지 일수를 N/기간일 형식으로 적는다", () => {
    expect(formatLedgerCoverage(12, "20")).toBe("12/20일");
    expect(formatLedgerCoverage(5, "5")).toBe("5/5일");
    expect(formatLedgerCoverage(0, "60")).toBe("0/60일");
  });
});
