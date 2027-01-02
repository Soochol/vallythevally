import { describe, expect, it } from "vitest";
import type { MarketBreadthToday } from "../../../api/generated/MarketBreadthToday";
import type { MarketIndexMover } from "../../../api/generated/MarketIndexMover";
import type { MarketIndexMovers } from "../../../api/generated/MarketIndexMovers";
import { bandsOf, dayStory, dayTitle, moverBars } from "./breadthStories";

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

describe("등락과 순위", () => {
  it("지수와 종목이 엇갈리면 둘을 함께 말한다", () => {
    expect(dayTitle(today(67, 8, 25, -1.16))).toBe("코스피는 내렸지만 셋 중 두 종목은 올랐습니다");
    expect(dayTitle(today(20, 5, 75, 0.4))).toBe("코스피는 올랐지만 넷 중 세 종목은 내렸습니다");
  });

  it("같은 쪽이면 종목만 말하고, 차이가 작으면 어느 쪽도 고르지 않는다", () => {
    expect(dayTitle(today(55, 5, 40, 0.4))).toBe("절반 넘는 종목이 올랐습니다");
    expect(dayTitle(today(46, 14, 40, 0.4))).toBe("오른 종목이 더 많습니다");
    expect(dayTitle(today(46, 9, 45, 0.4))).toBe("오른 종목과 내린 종목이 비슷합니다");
  });

  it("두 종목이 지수의 절반 넘게 움직였으면 그 몫을 이어서 말한다", () => {
    const withKospi = (kospi: MarketIndexMovers) => dayStory({ ...today(67, 8, 25, 0), kospi });
    expect(withKospi(movers(-1.16, [0.1], [-0.67, -0.42, -0.1]))).toBe("코스피는 내렸지만 셋 중 두 종목은 올랐습니다. 코스피 −1.16% 가운데 1.09%p가 내림1과 내림2 몫입니다");
    expect(withKospi(movers(-1.16, [], [-0.2, -0.1]))).toBe("코스피는 내렸지만 셋 중 두 종목은 올랐습니다");
    expect(withKospi(movers(-0.3, [], [-0.67, -0.42]))).toBe("코스피는 내렸지만 셋 중 두 종목은 올랐습니다");
  });

  it("가장 강하게 내린 구간부터 차례로 놓고 가운데가 보합이다", () => {
    const bands = bandsOf([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(bands.map(({ range }) => range)).toEqual(["−10%~", "−5~10%", "−2~5%", "−0~2%", "보합", "+0~2%", "+2~5%", "+5~10%", "+10%~"]);
    expect(bands.map(({ count }) => count)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(bands.map(({ tone }) => tone)).toEqual(["down", "down", "down", "down", "flat", "up", "up", "up", "up"]);
  });

  it("지수를 크게 움직인 차례로 놓고 막대는 같은 0선에서 양쪽으로 뻗는다", () => {
    const { zero, bars } = moverBars(movers(-1, [0.25, 0.05], [-0.75, -0.5]), 3);
    expect(bars.map(({ mover: { name } }) => name)).toEqual(["내림1", "내림2", "오름1"]);
    expect(zero).toBe(75);
    expect(bars.map(({ left, width }) => [left, left + width])).toEqual([[0, 75], [25, 75], [75, 100]]);
  });
});
