import { describe, expect, test } from "vitest";
import { buildLimitStripModel, buildPriceChips, describeExecutionHint, quantityForWon, roundPriceToTick } from "./normalOrderRules";
import type { BuyingPower } from "./orderRules";

const cashBuying: BuyingPower = {
  funding: "cash",
  amount: 8_500_000,
  marginAmount: 21_250_000,
  cashAmount: 8_500_000,
  creditEligible: true,
  creditUnavailableReason: null,
};

const cashBuyingNoMargin: BuyingPower = { ...cashBuying, marginAmount: null };

const cashMarginBuying: BuyingPower = { ...cashBuying, funding: "cash_margin", amount: 21_250_000 };

const cashMarginBuyingNoMargin: BuyingPower = { ...cashMarginBuying, amount: 8_500_000, marginAmount: null };

const creditBlocked: BuyingPower = {
  funding: "credit",
  amount: 0,
  marginAmount: null,
  cashAmount: 0,
  creditEligible: false,
  creditUnavailableReason: "신용 불가 종목",
};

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
    expect(describeExecutionHint({ side: "buy", orderType: "market", price: 0, lastPrice: 72400, ask1: 72500, bid1: 72400 }).text).toBe("즉시 체결 · 가격 변동 주의");
    expect(describeExecutionHint({ side: "buy", orderType: "best_limit", price: 0, lastPrice: 72400, ask1: 72500, bid1: 72400 }).text).toBe("상대 1호가 지정가");
    expect(describeExecutionHint({ side: "buy", orderType: "limit", price: 72500, lastPrice: 72400, ask1: 72500, bid1: 72400 }).text).toContain("즉시 체결 예상");
    expect(describeExecutionHint({ side: "buy", orderType: "limit", price: 72000, lastPrice: 72400, ask1: 72500, bid1: 72400 }).text).toContain("호가 대기");
  });

  test("KRX 호가단위 반올림과 금액 기반 수량 계산이 정확하다", () => {
    expect(roundPriceToTick(72440, { lower: 50000, upper: 92000 })).toBe(72400);
    expect(roundPriceToTick(72460, { lower: 50000, upper: 92000 })).toBe(72500);
    expect(quantityForWon(3_000_000, 72400)).toBe(41);
    expect(quantityForWon(3_000_000, null)).toBe(0);
  });

  const buy = (funding: "cash" | "cash_margin" | "credit", buying: BuyingPower | null, requiredAmount: number, quantity: number) =>
    buildLimitStripModel({ side: "buy", funding, nxtNotTraded: false, requiredAmount, evalPrice: 72400, quantity, buying, holdingQuantity: 120, sellableQuantity: 100 });

  test("현금은 미수 막대 없이 현금 한도에서 막히고, 미수로 가능하면 현금+미수로 바꾸기를 권한다", () => {
    const within = buy("cash", cashBuying, 3_620_000, 50);
    expect(within.blocked).toBe(false);
    expect(within.marginPct).toBe(0);
    expect(within.leftLabel).toBe("현금");
    expect(within.leftValue).toBe("850만");
    expect(within.rightLabel).toBe("한도");
    expect(within.rightValue).toBe("850만");

    const fitsMargin = buy("cash", cashBuying, 13_000_000, 180);
    expect(fitsMargin.blocked).toBe(true);
    expect(fitsMargin.marginPct).toBe(0);
    expect(fitsMargin.fixLabel).toBe("현금+미수로 바꾸기");
    expect(fitsMargin.fixKind).toBe("funding_cash_margin");
    expect(fitsMargin.fixQuantity).toBeNull();

    const beyondMargin = buy("cash", cashBuying, 28_960_000, 400);
    expect(beyondMargin.fixLabel).toBe("최대로 맞추기");
    expect(beyondMargin.fixKind).toBe("fit_max_buy");
    expect(beyondMargin.fixQuantity).toBe(117);

    const noMargin = buy("cash", cashBuyingNoMargin, 13_000_000, 180);
    expect(noMargin.fixKind).toBe("fit_max_buy");
    expect(noMargin.fixQuantity).toBe(117);
  });

  test("현금+미수는 현금을 넘는 몫을 미수 막대로 그리고 미수 한도에서 막힌다", () => {
    const normal = buy("cash_margin", cashMarginBuying, 3_620_000, 50);
    expect(normal.blocked).toBe(false);
    expect(normal.marginPct).toBe(0);
    expect(normal.leftLabel).toBe("현금");
    expect(normal.leftValue).toBe("850만");
    expect(normal.rightLabel).toBe("미수 포함");
    expect(normal.rightValue).toBe("2,125만");

    const margin = buy("cash_margin", cashMarginBuying, 13_000_000, 180);
    expect(margin.blocked).toBe(false);
    expect(margin.marginPct).toBeGreaterThan(0);
    expect(margin.dangerText).toBeNull();

    const over = buy("cash_margin", cashMarginBuying, 28_960_000, 400);
    expect(over.blocked).toBe(true);
    expect(over.fixKind).toBe("fit_max_buy");
    expect(over.fixQuantity).toBe(293);

    const noMargin = buy("cash_margin", cashMarginBuyingNoMargin, 13_000_000, 180);
    expect(noMargin.blocked).toBe(true);
    expect(noMargin.marginPct).toBe(0);
    expect(noMargin.fixKind).toBe("fit_max_buy");
    expect(noMargin.fixQuantity).toBe(117);
    expect(buy("cash_margin", cashMarginBuyingNoMargin, 3_620_000, 50).rightLabel).toBe("한도");
  });

  test("한도 스트립은 NXT·신용불가·매도초과를 고정 1줄 모델로 만든다", () => {
    expect(buy("cash_margin", null, 0, 0).leftLabel).toBe("현금+미수");

    const nxt = buildLimitStripModel({ side: "buy", funding: "cash", nxtNotTraded: true, requiredAmount: 72400, evalPrice: 72400, quantity: 1, buying: cashBuying, holdingQuantity: 120, sellableQuantity: 100 });
    expect(nxt.blocked).toBe(true);
    expect(nxt.fixKind).toBe("route_sor");

    const credit = buildLimitStripModel({ side: "buy", funding: "credit", nxtNotTraded: false, requiredAmount: 72400, evalPrice: 72400, quantity: 1, buying: creditBlocked, holdingQuantity: 120, sellableQuantity: 100 });
    expect(credit.blocked).toBe(true);
    expect(credit.fixKind).toBe("funding_cash");

    const overSell = buildLimitStripModel({ side: "sell", funding: "cash", nxtNotTraded: false, requiredAmount: 0, evalPrice: 72400, quantity: 150, buying: cashBuying, holdingQuantity: 120, sellableQuantity: 100 });
    expect(overSell.blocked).toBe(true);
    expect(overSell.fixKind).toBe("fit_max_sell");
    expect(overSell.fixQuantity).toBe(100);
  });
});
