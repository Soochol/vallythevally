import { expect, test } from "vitest";
import type { EtfHolding } from "../../../api/generated/EtfHolding";
import { heldStocks, parseBundle } from "./fundBundle";

const holding = (code: string, weightBps: number): EtfHolding => ({ code, name: code, weightBps, ma: { ma20: null, ma60: null, ma120: null } });

test("ETF마다 넣은 금액을 비중대로 나눠 같은 종목끼리 더한다", () => {
  const stocks = heldStocks(
    [{ code: "A", manwon: 100 }, { code: "B", manwon: 200 }],
    new Map([["A", [holding("삼성", 5000), holding("하이닉스", 5000)]], ["B", [holding("삼성", 1000)]]]),
  );
  expect(stocks.map(({ code, manwon, byFund }) => [code, manwon, byFund])).toEqual([["삼성", 70, [50, 20]], ["하이닉스", 50, [50, 0]]]);
});

test("저장한 묶음은 맞는 줄만 네 개까지 읽는다", () => {
  const good = { code: "069500", manwon: 100 };
  expect(parseBundle(JSON.stringify([good, { code: 1, manwon: 1 }, { code: "A", manwon: -1 }, null]))).toEqual([good]);
  expect(parseBundle(JSON.stringify(Array.from({ length: 6 }, () => good)))).toHaveLength(4);
  expect([parseBundle(null), parseBundle("{")]).toEqual([[], []]);
});
