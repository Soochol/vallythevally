import { describe, expect, test } from "vitest";
import { buildLimitStripModel, buildPriceChips, describeExecutionHint, quantityForWon, roundPriceToTick } from "./normalOrderRules";
import { checkOrder } from "./orderCheck";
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

  const strip = (side: "buy" | "sell", funding: "cash" | "cash_margin" | "credit", buying: BuyingPower | null, quantity: number, nxtNotTraded = false) =>
    buildLimitStripModel({
      check: checkOrder({ side, orderType: "limit", price: 72_400, quantity }, { buying, sellable: 100, nxtNotTraded }),
      side,
      funding,
      holdingQuantity: 120,
    });

  test("현금 게이지는 현금과 한도를 보이고 초과 몫을 부족 금액으로 적는다", () => {
    const within = strip("buy", "cash", cashBuying, 50);
    expect(within).toMatchObject({ leftLabel: "현금", leftValue: "850만", rightLabel: "한도", rightValue: "850만", marginPct: 0, overPct: 0, dangerText: null });

    const fitsMargin = strip("buy", "cash", cashBuying, 180);
    expect(fitsMargin).toMatchObject({ dangerText: "한도 초과 · 453만 부족", fixLabel: "현금+미수로 바꾸기", marginPct: 0 });
    expect(fitsMargin.dangerTitle).toBe("현금 한도 8,500,000원을 넘습니다 · 최대 117");

    expect(strip("buy", "cash", cashBuying, 400).fixLabel).toBe("최대로 맞추기");
    expect(strip("buy", "cash", cashBuyingNoMargin, 180).fixLabel).toBe("최대로 맞추기");
  });

  test("현금+미수 게이지는 현금을 넘는 몫을 미수 막대로 그린다", () => {
    expect(strip("buy", "cash_margin", cashMarginBuying, 50)).toMatchObject({ leftLabel: "현금", leftValue: "850만", rightLabel: "미수 포함", rightValue: "2,125만", marginPct: 0 });

    const margin = strip("buy", "cash_margin", cashMarginBuying, 180);
    expect(margin.marginPct).toBeGreaterThan(0);
    expect(margin.dangerText).toBeNull();

    const over = strip("buy", "cash_margin", cashMarginBuying, 400);
    expect(over.overPct).toBeGreaterThan(0);
    expect(over.fixLabel).toBe("최대로 맞추기");

    expect(strip("buy", "cash_margin", cashMarginBuyingNoMargin, 50).rightLabel).toBe("한도");
  });

  test("한도를 모르면 값 없이 주문 구분만 보이고, NXT·신용 불가는 막대 전체를 초과로 칠하며 매도는 보유와 매도가능을 보인다", () => {
    expect(strip("buy", "cash_margin", null, 0)).toMatchObject({ leftLabel: "현금+미수", leftValue: "-", rightValue: "-" });

    expect(strip("buy", "cash", cashBuying, 1, true)).toMatchObject({ overPct: 100, dangerText: "NXT 미거래 종목", fixLabel: "SOR 변경" });
    expect(strip("buy", "credit", creditBlocked, 1)).toMatchObject({ overPct: 100, dangerText: "신용 불가 종목", dangerTitle: "신용 불가 종목", fixLabel: "현금 전환" });

    expect(strip("sell", "cash", cashBuying, 50)).toMatchObject({ leftLabel: "보유", leftValue: "120주", rightLabel: "매도가능", rightValue: "100주", cashPct: 50, sellMode: true });
    const overSell = strip("sell", "cash", cashBuying, 150);
    expect(overSell).toMatchObject({ dangerText: "매도가능 100주 초과", fixLabel: "가능 수량 맞춤" });
    expect(overSell.overPct).toBeCloseTo(100 / 3);
  });

  test("수량이나 가격이 비어 있으면 게이지에 막힘을 그리지 않는다", () => {
    expect(strip("buy", "cash", cashBuying, 0)).toMatchObject({ dangerText: null, leftLabel: "현금" });
  });
});
