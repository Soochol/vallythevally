import { describe, expect, test } from "vitest";
import { buildPriceChips, describeExecutionHint, quantityForWon, roundPriceToTick } from "./normalOrderRules";

describe("normalOrderRules", () => {
  test("가격 칩은 퍼센트 오프셋 없이 매수·매도별 필수 호가만 돌려준다", () => {
    expect(buildPriceChips({ side: "buy", ask1: 72500, bid1: 72400, lastPrice: 72400, holdingAvg: 71200 }).map((c) => c.label)).toEqual([
      "매도1",
      "현재가",
      "매수1",
    ]);
    expect(buildPriceChips({ side: "sell", ask1: 72500, bid1: 72400, lastPrice: 72400, holdingAvg: 71200 }).map((c) => c.label)).toEqual([
      "매수1",
      "현재가",
      "매도1",
      "평단",
    ]);
    expect(buildPriceChips({ side: "sell", ask1: 72500, bid1: 72400, lastPrice: 72400, holdingAvg: null }).map((c) => c.label)).toEqual([
      "매수1",
      "현재가",
      "매도1",
    ]);
  });

  test("체결 성격 힌트는 지정가/시장가/최유리에 맞게 문구를 만든다", () => {
    expect(describeExecutionHint({ side: "buy", orderType: "market", price: 0, lastPrice: 72400, ask1: 72500, bid1: 72400 }).text).toBe("바로 체결");
    expect(describeExecutionHint({ side: "buy", orderType: "best_limit", price: 0, lastPrice: 72400, ask1: 72500, bid1: 72400 }).text).toBe("상대 1호가");
    expect(describeExecutionHint({ side: "buy", orderType: "limit", price: 72500, lastPrice: 72400, ask1: 72500, bid1: 72400 }).text).toBe("바로 체결");
    expect(describeExecutionHint({ side: "buy", orderType: "limit", price: 72000, lastPrice: 72400, ask1: 72500, bid1: 72400 }).text).toBe("체결 대기");
  });

  test("KRX 호가단위 반올림과 금액 기반 수량 계산이 정확하다", () => {
    expect(roundPriceToTick(72440, { lower: 50000, upper: 92000 })).toBe(72400);
    expect(roundPriceToTick(72460, { lower: 50000, upper: 92000 })).toBe(72500);
    expect(quantityForWon(3_000_000, 72400)).toBe(41);
    expect(quantityForWon(3_000_000, null)).toBe(0);
  });
});
