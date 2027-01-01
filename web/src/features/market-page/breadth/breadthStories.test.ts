import { describe, expect, it } from "vitest";
import type { MarketBreadthDay } from "../../../api/generated/MarketBreadthDay";
import type { MarketBreadthToday } from "../../../api/generated/MarketBreadthToday";
import type { MarketIndexMover } from "../../../api/generated/MarketIndexMover";
import type { MarketIndexMovers } from "../../../api/generated/MarketIndexMovers";
import type { MarketLargeStock } from "../../../api/generated/MarketLargeStock";
import { daysTitle, dayTitle, featuredTitle, marketCapTitle, mostMovedTitle, moverBars, moversTitle } from "./breadthStories";

const mover = (name: string, indexPointsPct: number): MarketIndexMover => ({ code: name, name, changeRate: indexPointsPct, indexPointsPct });
const movers = (changeRate: number, rising: readonly number[], falling: readonly number[]): MarketIndexMovers => ({
  changeRate,
  rising: rising.map((points, at) => mover(`오름${at + 1}`, points)),
  falling: falling.map((points, at) => mover(`내림${at + 1}`, points)),
});
const today = (up: number, flat: number, down: number, kospi: number): MarketBreadthToday => ({
  date: "2026-12-30",
  counts: [0, 0, 0, down, flat, up, 0, 0, 0],
  halfPercentCounts: [],
  samples: [],
  kospi: movers(kospi, [], []),
  kosdaq: null,
  largest: [],
});
const day = (median: number, kospiRate: number): MarketBreadthDay => ({ date: "2026-12-30", p10: -2, p25: -1, median, p75: 1, p90: 2, risingPct: 50, kospiRate, kosdaqRate: null });

describe("등락 분포 제목", () => {
  it("지수와 종목이 엇갈리면 둘을 함께 말한다", () => {
    expect(dayTitle(today(67, 8, 25, -1.16))).toBe("코스피는 내렸지만 셋 중 두 종목은 올랐습니다");
    expect(dayTitle(today(20, 5, 75, 0.4))).toBe("코스피는 올랐지만 넷 중 세 종목은 내렸습니다");
  });

  it("같은 쪽이면 종목만 말하고, 차이가 작으면 어느 쪽도 고르지 않는다", () => {
    expect(dayTitle(today(55, 5, 40, 0.4))).toBe("절반 넘는 종목이 올랐습니다");
    expect(dayTitle(today(46, 14, 40, 0.4))).toBe("오른 종목이 더 많습니다");
    expect(dayTitle(today(46, 9, 45, 0.4))).toBe("오른 종목과 내린 종목이 비슷합니다");
  });

  it("두 종목의 몫에 따라 지수 문장이 달라진다", () => {
    expect(moversTitle("코스피", movers(-1, [0.1], [-0.6, -0.3]))).toBe("코스피 하락은 거의 내림1과 내림2 몫입니다");
    expect(moversTitle("코스피", movers(-1, [0.1], [-0.4, -0.2]))).toBe("코스피 하락의 절반 넘게 내림1과 내림2 몫입니다");
    expect(moversTitle("코스닥", movers(2, [0.3, 0.2], [-0.1]))).toBe("오름1과 오름2가 코스닥을 가장 많이 올렸습니다");
  });

  it("막대는 앞 막대가 끝난 곳에서 이어지고 나머지까지 더하면 지수가 된다", () => {
    const bars = moverBars("코스피", movers(-1, [0.2, 0.1], [-0.6, -0.3]), 2, 2);
    expect(bars.map((bar) => bar.label)).toEqual(["내림1", "내림2", "나머지", "오름2", "오름1", "코스피"]);
    bars.slice(1, -1).forEach((bar, at) => expect(bar.from).toBe(bars[at]!.to));
    expect(bars.at(-2)!.to).toBeCloseTo(-1);
  });

  it("며칠째인지 세고, 코스피만 다르게 움직이면 그렇게 적는다", () => {
    expect(daysTitle([day(-1, 1), day(0.3, 1), day(0.4, -1.2)])).toBe("가운데 종목은 이틀째 오르고 코스피만 내렸습니다");
    expect(daysTitle([day(1, 1), day(-0.4, -1.2)])).toBe("가운데 종목이 내렸습니다");
    expect(daysTitle(Array.from({ length: 6 }, () => day(0.4, 1)))).toBe("가운데 종목이 6일째 올랐습니다");
  });

  it("가장 큰 두 종목이 같은 시장이면 그 시장에서 차지하는 몫을 적는다", () => {
    const large = (name: string, market: MarketLargeStock["market"], marketSharePct: number): MarketLargeStock => ({ code: name, name, market, price: 1, changeRate: 0, marketCapWon: 1, marketSharePct, tradedMillionWon: 1 });
    expect(marketCapTitle([large("삼성전자", "kospi", 24.4), large("SK하이닉스", "kospi", 18.8)])).toBe("삼성전자와 SK하이닉스가 코스피의 43%입니다");
    expect(marketCapTitle([large("삼성전자", "kospi", 24.4), large("알테오젠", "kosdaq", 7)])).toBe("삼성전자의 시가총액이 가장 큽니다");
  });

  it("가장 많이 움직인 종목은 받침에 맞는 조사로 적는다", () => {
    expect(mostMovedTitle("범양건영", false)).toBe("범양건영이 가장 많이 내렸습니다");
    expect(mostMovedTitle("기아", true)).toBe("기아가 가장 많이 올랐습니다");
  });

  it("특징 종목이 없으면 없다고 적는다", () => {
    expect(featuredTitle("newHigh", 30, false)).toBe("30종목이 신고가를 새로 썼습니다");
    expect(featuredTitle("limitUp", 0, false)).toBe("상한가 종목이 없습니다");
  });
});
