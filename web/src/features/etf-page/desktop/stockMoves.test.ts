import { expect, test } from "vitest";
import type { EtfAccumulationContributor } from "../../../api/generated/EtfAccumulationContributor";
import type { EtfAccumulationRow } from "../../../api/generated/EtfAccumulationRow";
import { busiestFunds, fundActivityOf, movesOfFund, moveStrength, stockMovesOf } from "./stockMoves";
import { mostMoved, wallHeadline, wallLead, wonHeadline } from "./wallStory";

const contributor = (fundCode: string, kind: EtfAccumulationContributor["kind"], before: number | null, after: number | null, realChange: number | null = null): EtfAccumulationContributor => ({
  fundCode,
  fundName: `${fundCode} 액티브`,
  style: "active",
  kind,
  realChange,
  beforeWeightBps: before,
  afterWeightBps: after,
});

const row = (code: string, name: string, contributors: EtfAccumulationContributor[]): EtfAccumulationRow => ({
  code,
  name,
  buyingEtfCount: 0,
  addedEtfCount: 0,
  increasedEtfCount: 0,
  sellingEtfCount: 0,
  removedEtfCount: 0,
  decreasedEtfCount: 0,
  medianRealChange: null,
  ma: { ma20: null, ma60: null, ma120: null },
  contributors,
});

const STOCKS = stockMovesOf(
  [
    row("000660", "SK하이닉스", [contributor("A", "increased", 100, 130, 0.2), contributor("B", "added", null, 90)]),
    row("005930", "삼성전자", [contributor("A", "increased", 500, 510, 0.02)]),
  ],
  [
    row("005930", "삼성전자", [contributor("B", "decreased", 400, 200, -0.5), contributor("C", "removed", 80, null)]),
    row("086520", "에코프로", [contributor("C", "decreased", 80, 70, -0.05)]),
  ],
);

test("산 줄과 판 줄을 종목 하나로 합치고 크게 바꾼 ETF를 앞에 둔다", () => {
  expect(STOCKS.map((stock) => stock.code)).toEqual(["000660", "005930", "086520"]);
  const samsung = STOCKS[1]!;
  expect(samsung.bought.map((move) => move.fundCode)).toEqual(["A"]);
  expect(samsung.sold.map((move) => [move.fundCode, move.beforeBps, move.afterBps])).toEqual([["C", 80, 0], ["B", 400, 200]]);
  expect(STOCKS[0]!.bought.map((move) => move.fundCode)).toEqual(["B", "A"]);
});

test("블록 진하기는 실제로 바꾼 수량의 크기를 따른다", () => {
  expect(moveStrength("added", null)).toBe(4);
  expect(moveStrength("removed", null)).toBe(4);
  expect([0.05, 0.12, 0.5].map((change) => moveStrength("increased", change))).toEqual([1, 2, 3]);
  expect([-0.05, -0.1, -0.3].map((change) => moveStrength("decreased", change))).toEqual([1, 2, 3]);
});

test("ETF마다 담은 종목과 덜어낸 종목을 센다", () => {
  const activity = fundActivityOf(STOCKS);
  expect(activity.get("B")).toEqual({ code: "B", name: "B 액티브", bought: 1, sold: 1 });
  expect(busiestFunds(activity, 2).map((fund) => fund.code)).toEqual(["A", "B"]);
  const moves = movesOfFund(STOCKS, "C");
  expect(moves.bought).toEqual([]);
  expect(moves.sold.map((move) => move.code)).toEqual(["005930", "086520"]);
});

test("머리 문장은 가장 많은 ETF가 담은 종목과 덜어낸 종목을 말한다", () => {
  expect(mostMoved(STOCKS, "bought")?.code).toBe("000660");
  expect(wallHeadline(STOCKS)).toBe("액티브 ETF 2개가 SK하이닉스를 담고, 2개가 삼성전자를 덜어냈습니다");
  expect(wallHeadline(STOCKS.slice(0, 1))).toBe("액티브 ETF 2개가 SK하이닉스를 담았습니다");
  expect(wallHeadline([])).toBeNull();
  expect(wallLead(STOCKS, { from: "2026-12-15", to: "2026-12-22" })).toBe(
    "12월 15일과 12월 22일의 구성을 비교했습니다. 비중을 늘린 종목이 2개(새로 담은 종목 1개), 줄인 종목이 2개(모두 덜어낸 종목 1개)입니다.",
  );
});

test("금액 문장은 담은 금액에서 덜어낸 금액을 뺀 값으로 말한다", () => {
  const caps = new Map([["A", 1e13], ["B", 1e13], ["C", 1e13]]);
  expect(wonHeadline(STOCKS, caps)).toBe("액티브 ETF가 SK하이닉스를 약 1,100억원 담고, 삼성전자를 약 2,700억원 덜어냈습니다");
  expect(wonHeadline(STOCKS, new Map())).toBeNull();
});
