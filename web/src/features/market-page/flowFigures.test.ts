import { describe, expect, it } from "vitest";
import type { MarketInstitutionDetailEok } from "../../api/generated/MarketInstitutionDetailEok";
import type { MarketOverviewInvestorDay } from "../../api/generated/MarketOverviewInvestorDay";
import type { MarketOverviewProgramDay } from "../../api/generated/MarketOverviewProgramDay";
import { periodDetailCoverage, periodFigures } from "./flowFigures";

const detail = (base: number): MarketInstitutionDetailEok => ({
  financialInvestment: base + 1,
  investmentTrust: -(base + 2),
  pensionFund: base + 3,
  privateFund: -(base + 4),
  insurance: base + 5,
  bank: -(base + 6),
  otherFinancial: base + 7,
  state: -(base + 8),
  otherCorporation: base + 9,
});

const investorDay = (
  date: string,
  individual: number,
  foreign: number,
  institution: number,
  institutionDetailEok?: MarketInstitutionDetailEok,
): MarketOverviewInvestorDay => ({
  date,
  individualEok: BigInt(individual),
  foreignEok: BigInt(foreign),
  institutionEok: BigInt(institution),
  ...(institutionDetailEok === undefined ? {} : { institutionDetailEok }),
});

describe("periodFigures", () => {
  it("기간 프로그램의 차익·비차익과 기관 세부 9칸을 합산한다", () => {
    const investors = [
      investorDay("2026-11-05", 20, -10, -10),
      investorDay("2026-11-06", 10, -20, 10, detail(10)),
      investorDay("2026-11-09", -5, 15, -10, detail(20)),
    ];
    const program: MarketOverviewProgramDay[] = [
      { date: "2026-11-06", arbitrageEok: 12.5, nonArbitrageEok: -30.5, totalEok: -18 },
      { date: "2026-11-09", arbitrageEok: -2.5, nonArbitrageEok: 40.5, totalEok: 38 },
    ];
    const figures = periodFigures(investors, program);
    expect(figures.arbitrage).toBe(10);
    expect(figures.nonArbitrage).toBe(10);
    expect(figures.program).toBe(20);
    expect(figures.financialInvestment).toBe(32);
    expect(figures.investmentTrust).toBe(-34);
    expect(figures.pensionFund).toBe(36);
    expect(figures.privateFund).toBe(-38);
    expect(figures.insurance).toBe(40);
    expect(figures.bank).toBe(-42);
    expect(figures.otherFinancial).toBe(44);
    expect(figures.state).toBe(-46);
    expect(figures.otherCorporation).toBe(48);
  });

  it("세부가 있는 날이 하나도 없으면 기관 세부 9칸은 null이다", () => {
    const figures = periodFigures([investorDay("2026-11-06", 10, -20, 10)], null);
    expect(figures.financialInvestment).toBeNull();
    expect(figures.otherCorporation).toBeNull();
    expect(figures.program).toBeNull();
    expect(figures.arbitrage).toBeNull();
    expect(figures.nonArbitrage).toBeNull();

    const emptyProgram = periodFigures([investorDay("2026-11-06", 10, -20, 10)], []);
    expect(emptyProgram.program).toBeNull();
    expect(emptyProgram.arbitrage).toBeNull();
    expect(emptyProgram.nonArbitrage).toBeNull();
  });
});

describe("periodDetailCoverage", () => {
  it("세부가 있는 날이 기간보다 적을 때만 날 수를 돌려준다", () => {
    const full20 = Array.from({ length: 20 }, (_, i) => investorDay(`2026-10-${String(i + 1).padStart(2, "0")}`, 0, 0, 0, detail(1)));
    expect(periodDetailCoverage(full20, "20")).toBeNull();

    const partial60 = Array.from({ length: 60 }, (_, i) =>
      investorDay(`2026-09-${String(i + 1).padStart(2, "0")}`, 0, 0, 0, i < 38 ? detail(1) : undefined),
    );
    expect(periodDetailCoverage(partial60, "60")).toEqual({ days: 38, total: 60 });

    const none60 = Array.from({ length: 60 }, (_, i) => investorDay(`2026-09-${String(i + 1).padStart(2, "0")}`, 0, 0, 0));
    expect(periodDetailCoverage(none60, "60")).toBeNull();
  });
});
