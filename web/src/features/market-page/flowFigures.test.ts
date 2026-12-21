import { describe, expect, it } from "vitest";
import type { MarketOverviewInvestorDay } from "../../api/generated/MarketOverviewInvestorDay";
import type { MarketOverviewProgramDay } from "../../api/generated/MarketOverviewProgramDay";
import { periodFigures } from "./flowFigures";

const investorDay = (date: string, individual: number, foreign: number, institution: number): MarketOverviewInvestorDay => ({
  date,
  individualEok: BigInt(individual),
  foreignEok: BigInt(foreign),
  institutionEok: BigInt(institution),
});

describe("periodFigures", () => {
  it("기간 프로그램의 차익·비차익을 합산한다", () => {
    const investors = [investorDay("2026-11-06", 10, -20, 10), investorDay("2026-11-09", -5, 15, -10)];
    const program: MarketOverviewProgramDay[] = [
      { date: "2026-11-06", arbitrageEok: 12.5, nonArbitrageEok: -30.5, totalEok: -18 },
      { date: "2026-11-09", arbitrageEok: -2.5, nonArbitrageEok: 40.5, totalEok: 38 },
    ];
    const figures = periodFigures(investors, program);
    expect(figures.arbitrage).toBe(10);
    expect(figures.nonArbitrage).toBe(10);
    expect(figures.program).toBe(20);
  });
});
