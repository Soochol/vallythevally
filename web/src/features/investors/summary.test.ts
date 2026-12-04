import { describe, expect, test } from "vitest";
import type { InvestorDay } from "../../api/generated/InvestorDay";
import { computeLeadingStreak, summarizePeriod } from "./summary";

function makeDay(day: string, individual: number, foreign: number, institution: number): InvestorDay {
  return {
    day,
    closeWon: 60000,
    changeRateBp: 100,
    volume: 100000,
    turnoverMillionWon: 6000,
    individual,
    foreign,
    institution,
    financialInvestment: 0,
    insurance: 0,
    investmentTrust: 0,
    otherFinancial: 0,
    bank: 0,
    pensionFund: 0,
    privateFund: 0,
    government: 0,
    otherCorporation: 0,
    domesticForeign: 0,
  };
}

describe("summarizePeriod", () => {
  test("선택한 기간(5/20/60일)만큼 최신 행부터 누적합과 상대 비율을 계산한다", () => {
    const rows: InvestorDay[] = Array.from({ length: 25 }, (_, i) => {
      const dd = String(25 - i).padStart(2, "0");
      return makeDay(`2026-10-${dd}`, -100, 300, 150);
    });

    const s5 = summarizePeriod(rows, "d5");
    expect(s5.requestedDays).toBe(5);
    expect(s5.actualDays).toBe(5);
    expect(s5.actors.map((a) => [a.key, a.total, a.ratio])).toEqual([
      ["individual", -500, 500 / 1500],
      ["foreign", 1500, 1],
      ["institution", 750, 0.5],
    ]);

    const s20 = summarizePeriod(rows, "d20");
    expect(s20.actualDays).toBe(20);
    expect(s20.actors[1].total).toBe(6000);

    const s60 = summarizePeriod(rows, "d60");
    expect(s60.requestedDays).toBe(60);
    expect(s60.actualDays).toBe(25);
    expect(s60.actors[1].total).toBe(7500);
  });

  test("행이 비어 있으면 모두 0과 비율 0이다", () => {
    const summary = summarizePeriod([], "d20");
    expect(summary.actualDays).toBe(0);
    expect(summary.actors.every((a) => a.total === 0 && a.ratio === 0 && a.streak === null)).toBe(true);
  });
});

describe("computeLeadingStreak", () => {
  test("최신 행부터 3일 이상 같은 부호가 이어지면 방향과 일수를 반환한다", () => {
    const rows = [
      makeDay("2026-11-05", -10, 50, 20),
      makeDay("2026-11-04", -20, 40, 10),
      makeDay("2026-11-03", -30, 30, 0),
      makeDay("2026-11-02", -40, -10, 15),
    ];

    expect(computeLeadingStreak(rows, "individual")).toEqual({ direction: "sell", days: 4 });
    expect(computeLeadingStreak(rows, "foreign")).toEqual({ direction: "buy", days: 3 });
    expect(computeLeadingStreak(rows, "institution")).toBeNull();
  });

  test("2일 연속이나 첫 행이 0이면 연속 강조 대상이 아니다", () => {
    const rows = [
      makeDay("2026-11-05", 0, 10, -5),
      makeDay("2026-11-04", 10, 20, -5),
      makeDay("2026-11-03", 10, -1, 5),
    ];

    expect(computeLeadingStreak(rows, "individual")).toBeNull();
    expect(computeLeadingStreak(rows, "foreign")).toBeNull();
    expect(computeLeadingStreak(rows, "institution")).toBeNull();
  });
});
