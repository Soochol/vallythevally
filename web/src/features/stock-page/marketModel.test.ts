import { describe, expect, test } from "vitest";
import { averageReturns, compareHeadline, compareLead, type InvestorNet, priceBands, priceTicks, returnsOn, roundedPrice } from "./marketModel";
import type { DayClose } from "./stockPageModel";

const day = (date: string, low: number, high: number, close = high): DayClose => ({ date, close, volume: 10, high, low });
const net = (date: string, individual: number): InvestorNet => ({ day: date, individual, foreign: -individual, institution: 0 });

describe("수익률 비교", () => {
  const dates = ["2026-11-05", "2026-11-06", "2026-11-09"];

  test("첫날을 0으로 놓고 거래가 없던 날은 앞 종가를 쓴다", () => {
    expect(returnsOn(dates, [day("2026-11-04", 1, 100), day("2026-11-09", 1, 150)])).toEqual([0, 0, 50]);
  });

  test("기간 중간에 상장한 종목은 평균에서 뺀다", () => {
    const old = [day("2026-11-05", 1, 100), day("2026-11-09", 1, 120)];
    const late = [day("2026-11-06", 1, 100), day("2026-11-09", 1, 900)];
    const average = averageReturns(dates, [late, old]);
    expect(average?.used).toEqual([1]);
    expect(average?.rates.at(-1)).toBeCloseTo(20);
    expect(averageReturns(dates, [late])).toBeNull();
  });

  test("같은 쪽으로 움직였을 때만 많고 적음을 말한다", () => {
    expect(compareHeadline("삼성전자", -3.21, "1년 동안")).toBe("1년 동안 삼성전자는 3.2% 내렸습니다");
    expect(compareLead(30, [{ name: "코스피", rate: 10 }, { name: "반도체 테마", rate: -5 }])).toBe("코스피는 10.0% 올랐습니다. 반도체 테마는 5.0% 내렸습니다. 코스피보다는 많이 올랐습니다.");
    expect(compareLead(-30, [{ name: "코스피", rate: -10 }, { name: "반도체 테마", rate: -50 }])).toBe("코스피는 10.0% 내렸습니다. 반도체 테마는 50.0% 내렸습니다. 코스피보다는 많이, 반도체 테마보다는 적게 내렸습니다.");
    expect(compareLead(30, [{ name: "코스피", rate: 10 }, { name: "반도체 테마", rate: 20 }])).toBe("코스피는 10.0% 올랐습니다. 반도체 테마는 20.0% 올랐습니다. 둘보다 많이 올랐습니다.");
  });
});

describe("가격대별 순매수", () => {
  test("하루 순매수를 저가와 고가 사이에 나누고 합은 그대로다", () => {
    const bands = priceBands([day("2026-11-05", 0, 100), day("2026-11-06", 0, 50, 50)], [net("2026-11-05", 100), net("2026-11-06", -20)], "shares", 2)!;
    const individual = bands.investors.find(({ key }) => key === "individual")!;
    expect(individual.nets).toEqual([30, 50]);
    expect(individual.total).toBe(80);
    expect(individual.above).toBe(50);
    expect(bands.volumes).toEqual([15, 5]);
  });

  test("값이 하나뿐인 날도 그 가격대에 넣는다", () => {
    const bands = priceBands([day("2026-11-05", 0, 100), day("2026-11-06", 100, 100)], [net("2026-11-06", 7)], "shares", 2)!;
    expect(bands.investors[0]!.nets).toEqual([0, 7]);
  });

  test("순매수한 날과 순매도한 날의 평균 가격을 따로 낸다", () => {
    const bands = priceBands([day("2026-11-05", 100, 100), day("2026-11-06", 200, 200), day("2026-11-09", 300, 300)], [net("2026-11-05", 30), net("2026-11-06", 10), net("2026-11-09", -5)], "shares", 4)!;
    expect(bands.investors[0]).toMatchObject({ boughtAt: 125, soldAt: 300 });
    expect(bands.investors[2]).toMatchObject({ boughtAt: null, soldAt: null });
  });

  test("투자자 자료가 없으면 그리지 않는다", () => {
    expect(priceBands([day("2026-11-05", 1, 2)], [], "amount", 4)).toBeNull();
  });

  test("눈금과 가격은 읽기 쉬운 수로 맞춘다", () => {
    expect(priceTicks(106_200, 380_000)).toEqual([150_000, 200_000, 250_000, 300_000, 350_000]);
    expect(roundedPrice(187_432)).toBe(187_000);
    expect(roundedPrice(2_345)).toBe(2_350);
  });
});
