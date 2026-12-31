import { describe, expect, test } from "vitest";
import { watchDayOf } from "../watch/dayLine";
import { rateAtMinute, rateTickLabel, rateTicks, storyLine } from "./storyLine";

const CLOSE = 20 * 60;
const day = watchDayOf(
  [
    { symbol: "가", startMinute: 530, rates: [9, 9, 1, 2, 3] },
    { symbol: "나", startMinute: 545, rates: [4] },
  ],
  5,
);
const stocks = [
  { code: "가", name: "가", rate: 3, amountWon: 300 },
  { code: "나", name: "나", rate: 4, amountWon: 100 },
];

describe("이유의 하루 선", () => {
  test("가격제한폭은 상한가와 하한가로 적는다", () => {
    expect([-30, -5, 0, 10, 30].map(rateTickLabel)).toEqual(["하한가", "−5%", "0%", "+10%", "상한가"]);
  });

  test("9시부터 거래대금으로 무게를 준 등락률을 잇고, 조용한 종목은 마지막 값을 유지하며, 끝은 지금 등락률이다", () => {
    expect(storyLine(stocks, day, CLOSE, 3.5)).toEqual([
      { minute: 540, rate: 1 },
      { minute: 545, rate: 2.5 },
      { minute: 550, rate: 3.25 },
      { minute: 555, rate: 3.5 },
    ]);
  });

  test("선 자료가 없으면 비운다", () => {
    expect(storyLine([{ code: "다", name: "다", rate: 1, amountWon: 1 }], day, CLOSE, 1)).toEqual([]);
  });

  test("기사 시각의 등락률은 앞뒤 점 사이에서 읽고, 선 밖이면 없다", () => {
    const line = [{ minute: 540, rate: 1 }, { minute: 550, rate: 3 }];
    expect(rateAtMinute(line, 545)).toBe(2);
    expect(rateAtMinute(line, 540)).toBe(1);
    expect(rateAtMinute(line, 500)).toBeNull();
    expect(rateAtMinute(line, 700)).toBeNull();
  });

  test("눈금은 다섯 개를 넘지 않는다", () => {
    expect(rateTicks(-2, 11)).toEqual([0, 5, 10]);
    expect(rateTicks(0, 3)).toEqual([0, 1, 2, 3]);
  });
});
