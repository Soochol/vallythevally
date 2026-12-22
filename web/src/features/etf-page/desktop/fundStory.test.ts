import { expect, test } from "vitest";
import type { EtfHolding } from "../../../api/generated/EtfHolding";
import { comparedHoldings, fundDayHeadline, fundDayOf, fundMovesHeadline, pullRowsOf } from "./fundStory";
import type { HoldingMove } from "./stockMoves";

const holding = (code: string, name: string, weightBps: number): EtfHolding => ({ code, name, weightBps, ma: { ma20: null, ma60: null, ma120: null } });
const HOLDINGS = [holding("1", "삼성전자", 3000), holding("2", "SK하이닉스", 2500), holding("3", "NAVER", 2500), holding("4", "기아", 2000)];

test("비중에 등락을 곱해 끌어올린 종목과 끌어내린 종목을 나눈다", () => {
  const day = fundDayOf(HOLDINGS, new Map([["1", -4], ["2", 2], ["3", -2]]));
  expect(day.coverage).toBe(0.8);
  expect(day.totalPoints).toBeCloseTo(-1.2);
  const rows = pullRowsOf(day);
  expect(rows.raised.map((pull) => pull.code)).toEqual(["2"]);
  expect(rows.lowered.map((pull) => pull.code)).toEqual(["1", "3"]);
  expect(rows.largest).toBeCloseTo(1.2);
});

test("머리 문장은 한 종목이 거의 다 움직였는지에 따라 달라진다", () => {
  const headline = (rates: readonly (readonly [string, number])[]) => fundDayHeadline(HOLDINGS, fundDayOf(HOLDINGS, new Map(rates)), "오늘");
  expect(headline([["1", -4], ["2", -3], ["3", -2]])).toBe("오늘 구성 종목으로 셈하면 2.5% 내렸고, 그중 1.2%p가 삼성전자에서 나왔습니다");
  expect(headline([["1", 5], ["2", 0], ["3", -1]])).toBe("오늘 구성 종목으로 셈하면 1.3% 올랐고, 가장 크게 끌어올린 종목은 삼성전자입니다");
  expect(headline([["1", 5]])).toBe("4종목을 담고 있고, 가장 큰 종목은 삼성전자입니다");
  expect(fundDayHeadline([], fundDayOf([], new Map()), "오늘")).toBe("담은 종목 자료가 없습니다");
});

test("바뀐 비중의 머리 문장은 가장 많이 담은 종목과 덜어낸 종목을 말한다", () => {
  const move = (name: string): HoldingMove => ({ code: name, name, kind: "increased", strength: 2, beforeBps: 100, afterBps: 200 });
  expect(fundMovesHeadline({ bought: [move("삼성물산")], sold: [move("삼성SDI")] }, 5)).toBe("삼성물산을 가장 많이 담고, 삼성SDI를 가장 많이 덜어냈습니다");
  expect(fundMovesHeadline({ bought: [], sold: [move("기아")] }, 5)).toBe("기아를 가장 많이 덜어냈습니다");
  expect(fundMovesHeadline({ bought: [], sold: [] }, 3)).toBe("최근 3일 동안 비중을 바꾼 종목이 없습니다");
});

test("두 ETF를 견줄 때 한쪽에만 있는 종목은 다른 쪽을 0으로 둔다", () => {
  const rows = comparedHoldings(HOLDINGS.slice(0, 2), [holding("1", "삼성전자", 1000), holding("9", "현대차", 6000)]);
  expect(rows.map((row) => [row.code, row.ownBps, row.otherBps])).toEqual([["9", 0, 6000], ["1", 3000, 1000], ["2", 2500, 0]]);
});
