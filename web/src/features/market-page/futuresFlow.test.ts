import { describe, expect, it } from "vitest";
import type { MarketOverviewFuturesFlow } from "../../api/generated/MarketOverviewFuturesFlow";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import { futuresTotals, hasIntradayFutures, signedContracts, syncVerdict } from "./futuresFlow";

const intradayPoint = (
  at: number,
  programEok: number | null,
  futuresForeignEok?: number,
): MarketOverviewIntradayPoint =>
  ({
    at,
    individualEok: null,
    foreignEok: null,
    institutionEok: null,
    programEok,
    ...(futuresForeignEok === undefined ? {} : { futuresForeignEok }),
  });

describe("futuresTotals", () => {
  it("원장이 비었거나 없으면 null 합계와 0일을 돌려준다", () => {
    expect(futuresTotals(null, 20)).toEqual({
      eok: { individual: null, foreign: null, institution: null },
      contracts: { individual: null, foreign: null, institution: null },
      coverageDays: 0,
      targetDays: 20,
      hasContracts: false,
    });
    expect(futuresTotals({ index: "kospi200", days: [], coverageDays: 0 }, 5).hasContracts).toBe(false);
  });

  it("일별 원장 금액과 계약을 합산하고 부분 계약 누락을 구분한다", () => {
    const flow: MarketOverviewFuturesFlow = {
      index: "kospi200",
      coverageDays: 3,
      days: [
        { date: "2026-12-02", individualEok: -100, foreignEok: 300, institutionEok: -200, individualContracts: -90, foreignContracts: 280, institutionContracts: -190 },
        { date: "2026-12-03", individualEok: 40, foreignEok: -120, institutionEok: 80, individualContracts: 35, foreignContracts: -110, institutionContracts: 75 },
        { date: "2026-12-04", individualEok: -60, foreignEok: 220, institutionEok: -160, individualContracts: -55, foreignContracts: 205, institutionContracts: -150 },
      ],
    };
    expect(futuresTotals(flow, 20)).toEqual({
      eok: { individual: -120, foreign: 400, institution: -280 },
      contracts: { individual: -110, foreign: 375, institution: -265 },
      coverageDays: 3,
      targetDays: 20,
      hasContracts: true,
    });

    const partialContracts: MarketOverviewFuturesFlow = {
      index: "kospi200",
      coverageDays: 2,
      days: [
        { date: "2026-12-03", individualEok: 10, foreignEok: -20, institutionEok: 10, individualContracts: 9, foreignContracts: -18, institutionContracts: 9 },
        { date: "2026-12-04", individualEok: 20, foreignEok: -40, institutionEok: 20 },
      ],
    };
    const totals = futuresTotals(partialContracts, 5);
    expect(totals.eok).toEqual({ individual: 30, foreign: -60, institution: 30 });
    expect(totals.hasContracts).toBe(false);
    expect(totals.contracts).toEqual({ individual: null, foreign: null, institution: null });
  });
});

describe("syncVerdict", () => {
  it("표본이 20개 미만이면 판단 보류로 돌려준다", () => {
    const points = Array.from({ length: 19 }, (_, idx) => intradayPoint(idx * 60, idx * 2, idx * 5));
    expect(syncVerdict(points)).toEqual({
      state: "none",
      deltaFuturesEok: null,
      deltaProgramEok: null,
      label: "동조 판단 표본 부족",
    });
  });

  it("최근 30분 외국인 선물과 프로그램이 같은 방향으로 충분히 움직이면 동조다", () => {
    const points = Array.from({ length: 35 }, (_, idx) => intradayPoint(idx * 60, idx * 3, idx * 10));
    const verdict = syncVerdict(points, 30);
    expect(verdict.state).toBe("sync");
    expect(verdict.deltaFuturesEok).toBe(300);
    expect(verdict.deltaProgramEok).toBe(90);
    expect(verdict.label).toBe("최근 30분 동조 · 선물 +300억 / 프로그램 +90억");
  });

  it("반대 방향이거나 변화 폭이 작으면 괴리로 판정한다", () => {
    const splitPoints = Array.from({ length: 31 }, (_, idx) => intradayPoint(idx * 60, idx * 3, -idx * 8));
    const split = syncVerdict(splitPoints, 30);
    expect(split.state).toBe("split");
    expect(split.label).toContain("최근 30분 괴리");

    const flatPoints = Array.from({ length: 31 }, (_, idx) => intradayPoint(idx * 60, idx * 0.2, idx * 0.5));
    expect(syncVerdict(flatPoints, 30).state).toBe("split");
  });
});

describe("signedContracts & hasIntradayFutures", () => {
  it("계약 수량 부호와 천 단위 구분을 서식화한다", () => {
    expect(signedContracts(1234)).toBe("+1,234계약");
    expect(signedContracts(-560)).toBe("−560계약");
    expect(signedContracts(0)).toBe("0계약");
    expect(signedContracts(null)).toBe("—");
  });

  it("장중 선물 표본 유무를 판별한다", () => {
    expect(hasIntradayFutures([intradayPoint(0, 10)])).toBe(false);
    expect(hasIntradayFutures([intradayPoint(0, 10), intradayPoint(60, 20, 150)])).toBe(true);
  });
});
