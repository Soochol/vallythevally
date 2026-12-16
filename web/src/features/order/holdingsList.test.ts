import { describe, expect, test } from "vitest";
import type { Quote } from "../../api/generated/Quote";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { WatchQuote } from "../../stores/quoteBook";
import {
  counterpartQuantities,
  holdingRowTitle,
  nextHoldingsSort,
  oppositeFunding,
  reconcileOrderedCodes,
  resolveHolding,
  sortedHoldingCodes,
  sortResolvedHoldings,
  summarizeHoldings,
  summarizeOtherFunding,
  type ResolvedHolding,
} from "./holdingsList";
import { percentText, percentTone } from "./holdingSummary";

const EMPTY_WATCH: WatchQuote = { quote: undefined, limited: false, stale: false };

const makeQuote = (symbol: string, price: number, changeRate: number, source: Quote["source"] = "realtime"): Quote => ({
  symbol,
  price,
  change: 0,
  changeRate,
  volume: 1000,
  t: 1_794_186_000,
  source,
  venue: "combined",
});

const makeHolding = (patch: Partial<TradingHolding> & Pick<TradingHolding, "code" | "name">): TradingHolding => ({
  quantity: 10,
  sellableQuantity: 10,
  averagePrice: 10_000,
  currentPrice: 10_000,
  evaluationProfit: 0,
  profitRateCenti: 0,
  ...patch,
});

const makeBalance = (holdings: TradingHolding[], creditHoldings: TradingHolding[] = []): TradingBalance => ({
  accountRef: "kiwoom:12345678",
  holdings,
  creditHoldings,
  totalPurchase: 999_999,
  totalEvaluation: 888_888,
  totalProfit: -111_111,
  estimatedAsset: null,
});

describe("holdingsList", () => {
  test("oppositeFunding과 percentTone·percentText는 경계값을 일관되게 처리한다", () => {
    expect(oppositeFunding("cash")).toBe("credit");
    expect(oppositeFunding("credit")).toBe("cash");
    expect(percentText(null)).toBe("-");
    expect(percentTone(null)).toBeUndefined();
    expect(percentText(0.004)).toBe("0.00%");
    expect(percentTone(0.004)).toBeUndefined();
    expect(percentTone(-0.004)).toBeUndefined();
    expect(percentTone(0.01)).toBe("up");
    expect(percentTone(-0.01)).toBe("down");
  });

  test("counterpartQuantities는 반대 구분의 양수 수량만 모은다", () => {
    const balance = makeBalance(
      [makeHolding({ code: "005930", name: "삼성전자", quantity: 120 })],
      [
        makeHolding({ code: "005930", name: "삼성전자", quantity: 30 }),
        makeHolding({ code: "000660", name: "SK하이닉스", quantity: 0 }),
      ],
    );
    expect([...counterpartQuantities(balance, "cash")]).toEqual([["005930", 30]]);
    expect([...counterpartQuantities(balance, "credit")]).toEqual([["005930", 120]]);
    expect(counterpartQuantities(null, "cash").size).toBe(0);
  });

  test("resolveHolding은 활성 종목이면 activeHolding을 우선하고 실시간 시세로 등락률과 금액을 계산한다", () => {
    const base = makeHolding({ code: "005930", name: "삼성전자", quantity: 120, averagePrice: 70_040, currentPrice: 70_000, evaluationProfit: -4_800, profitRateCenti: -57 });
    const active = makeHolding({ code: "005930", name: "삼성전자", quantity: 120, averagePrice: 70_040, currentPrice: 71_000, evaluationProfit: 115_200, profitRateCenti: 137 });
    const watch: WatchQuote = { quote: makeQuote("005930", 70_500, 1.42), limited: false, stale: false };

    const resolved = resolveHolding({ holding: base, activeHolding: active, watch, counterpartQuantity: 30 });
    expect(resolved).toEqual({
      holding: active,
      changeRate: 1.42,
      purchaseAmount: 8_404_800,
      evaluationAmount: 8_520_000,
      counterpartQuantity: 30,
    });
  });

  test("resolveHolding은 비활성 종목에 실시간 시세를 반영하고 limited·stale·expected는 잔고 값과 null 등락률로 폴백한다", () => {
    const hynix = makeHolding({ code: "000660", name: "SK하이닉스", quantity: 10, averagePrice: 180_000, currentPrice: 180_000, evaluationProfit: 0, profitRateCenti: 0 });
    const live = resolveHolding({
      holding: hynix,
      activeHolding: null,
      watch: { quote: makeQuote("000660", 185_000, 2.78), limited: false, stale: false },
      counterpartQuantity: null,
    });
    expect(live.holding.currentPrice).toBe(185_000);
    expect(live.changeRate).toBe(2.78);
    expect(live.holding.evaluationProfit).toBe(50_000);
    expect(live.holding.profitRateCenti).toBe(278);
    expect(live.evaluationAmount).toBe(1_850_000);

    for (const fallbackWatch of [
      { quote: makeQuote("000660", 190_000, 5.5), limited: true, stale: false },
      { quote: makeQuote("000660", 190_000, 5.5), limited: false, stale: true },
      { quote: makeQuote("000660", 190_000, 5.5, "expected"), limited: false, stale: false },
      EMPTY_WATCH,
    ] as const) {
      const resolved = resolveHolding({ holding: hynix, activeHolding: null, watch: fallbackWatch, counterpartQuantity: null });
      expect(resolved.holding.currentPrice).toBe(180_000);
      expect(resolved.changeRate).toBeNull();
      expect(resolved.holding.evaluationProfit).toBe(0);
      expect(resolved.holding.profitRateCenti).toBe(0);
    }
  });

  test("summarizeHoldings는 행 합계로 총 손익·매입·평가·수익률을 계산하고 매입 0이면 수익률이 null이다", () => {
    const a = resolveHolding({
      holding: makeHolding({ code: "005930", name: "삼성전자", quantity: 100, averagePrice: 70_000, currentPrice: 72_000, evaluationProfit: 200_000, profitRateCenti: 286 }),
      activeHolding: null,
      watch: EMPTY_WATCH,
      counterpartQuantity: null,
    });
    const b = resolveHolding({
      holding: makeHolding({ code: "000660", name: "SK하이닉스", quantity: 10, averagePrice: 200_000, currentPrice: 190_000, evaluationProfit: -100_000, profitRateCenti: -500 }),
      activeHolding: null,
      watch: EMPTY_WATCH,
      counterpartQuantity: null,
    });

    const totals = summarizeHoldings([a, b]);
    expect(totals.totalProfit).toBe(100_000);
    expect(totals.totalPurchase).toBe(9_000_000);
    expect(totals.totalEvaluation).toBe(9_100_000);
    expect(totals.totalReturnPct).toBeCloseTo((100_000 / 9_000_000) * 100, 6);

    const zeroCost = resolveHolding({
      holding: makeHolding({ code: "035420", name: "NAVER", quantity: 1, averagePrice: 0, currentPrice: 200_000, evaluationProfit: 200_000, profitRateCenti: null }),
      activeHolding: null,
      watch: EMPTY_WATCH,
      counterpartQuantity: null,
    });
    expect(summarizeHoldings([zeroCost]).totalReturnPct).toBeNull();
    expect(summarizeHoldings([])).toEqual({ totalProfit: 0, totalPurchase: 0, totalEvaluation: 0, totalReturnPct: null });
  });

  test("summarizeOtherFunding은 반대 구분의 양수 보유 종목 수와 평가손익 합계를 돌려주고 없으면 null이다", () => {
    const balance = makeBalance(
      [makeHolding({ code: "005930", name: "삼성전자", evaluationProfit: 10_000 })],
      [
        makeHolding({ code: "035420", name: "NAVER", evaluationProfit: -30_000 }),
        makeHolding({ code: "000660", name: "SK하이닉스", evaluationProfit: -21_000 }),
        makeHolding({ code: "005380", name: "현대차", quantity: 0, evaluationProfit: 9_000 }),
      ],
    );
    expect(summarizeOtherFunding(balance, "cash")).toEqual({ funding: "credit", count: 2, totalProfit: -51_000 });
    expect(summarizeOtherFunding(balance, "credit")).toEqual({ funding: "cash", count: 1, totalProfit: 10_000 });
    expect(summarizeOtherFunding(makeBalance([makeHolding({ code: "005930", name: "삼성전자" })], []), "cash")).toBeNull();
    expect(summarizeOtherFunding(makeBalance([], [makeHolding({ code: "005380", name: "현대차", quantity: 0 })]), "cash")).toBeNull();
    expect(summarizeOtherFunding(null, "cash")).toBeNull();
  });

  test("nextHoldingsSort는 같은 열을 다시 누르면 기본 평가금액 정렬로 돌아간다", () => {
    expect(nextHoldingsSort("evaluation", "changeRate")).toBe("changeRate");
    expect(nextHoldingsSort("changeRate", "changeRate")).toBe("evaluation");
    expect(nextHoldingsSort("changeRate", "profit")).toBe("profit");
    expect(nextHoldingsSort("profit", "profit")).toBe("evaluation");
    expect(nextHoldingsSort("profit", "changeRate")).toBe("changeRate");
  });

  test("sortResolvedHoldings는 세 기준과 동률 기준, null 등락률 뒤배치를 따른다", () => {
    const rows: readonly ResolvedHolding[] = [
      resolveHolding({
        holding: makeHolding({ code: "005930", name: "삼성전자", quantity: 10, averagePrice: 10_000, currentPrice: 10_000, evaluationProfit: 50_000 }),
        activeHolding: null,
        watch: { quote: makeQuote("005930", 10_000, -1.5), limited: false, stale: false },
        counterpartQuantity: null,
      }),
      resolveHolding({
        holding: makeHolding({ code: "000660", name: "SK하이닉스", quantity: 20, averagePrice: 10_000, currentPrice: 10_000, evaluationProfit: 50_000 }),
        activeHolding: null,
        watch: EMPTY_WATCH,
        counterpartQuantity: null,
      }),
      resolveHolding({
        holding: makeHolding({ code: "035420", name: "NAVER", quantity: 5, averagePrice: 10_000, currentPrice: 10_000, evaluationProfit: 80_000 }),
        activeHolding: null,
        watch: { quote: makeQuote("035420", 10_000, 3.2), limited: false, stale: false },
        counterpartQuantity: null,
      }),
      resolveHolding({
        holding: makeHolding({ code: "000100", name: "유한양행", quantity: 10, averagePrice: 10_000, currentPrice: 10_000, evaluationProfit: -10_000 }),
        activeHolding: null,
        watch: { quote: makeQuote("000100", 10_000, -1.5), limited: false, stale: false },
        counterpartQuantity: null,
      }),
    ];

    expect(sortedHoldingCodes(rows, "evaluation")).toEqual(["000660", "000100", "005930", "035420"]);
    expect(sortResolvedHoldings(rows, "changeRate").map((r) => r.holding.code)).toEqual(["035420", "000100", "005930", "000660"]);
    expect(sortResolvedHoldings(rows, "profit").map((r) => r.holding.code)).toEqual(["035420", "000660", "005930", "000100"]);
    expect(rows.map((r) => r.holding.code)).toEqual(["005930", "000660", "035420", "000100"]);
  });

  test("reconcileOrderedCodes는 기존 순서를 유지하고 빠진 종목은 제거하며 새 종목은 현재 정렬로 뒤에 붙인다", () => {
    const a = resolveHolding({ holding: makeHolding({ code: "005930", name: "삼성전자", quantity: 1, currentPrice: 10_000, evaluationProfit: 100 }), activeHolding: null, watch: EMPTY_WATCH, counterpartQuantity: null });
    const b = resolveHolding({ holding: makeHolding({ code: "000660", name: "SK하이닉스", quantity: 10, currentPrice: 10_000, evaluationProfit: 900 }), activeHolding: null, watch: EMPTY_WATCH, counterpartQuantity: null });
    const c = resolveHolding({ holding: makeHolding({ code: "035420", name: "NAVER", quantity: 5, currentPrice: 10_000, evaluationProfit: 500 }), activeHolding: null, watch: EMPTY_WATCH, counterpartQuantity: null });
    const d = resolveHolding({ holding: makeHolding({ code: "000100", name: "유한양행", quantity: 2, currentPrice: 10_000, evaluationProfit: 700 }), activeHolding: null, watch: EMPTY_WATCH, counterpartQuantity: null });

    const frozen = ["005930", "000660"];
    expect(reconcileOrderedCodes(frozen, [a, b], "evaluation")).toBe(frozen);
    expect(reconcileOrderedCodes(frozen, [a, c, d], "profit")).toEqual(["005930", "000100", "035420"]);
  });

  test("holdingRowTitle은 평단가와 상대 구분 수량을 함께 구성한다", () => {
    const base = makeHolding({ code: "005930", name: "삼성전자", quantity: 120, averagePrice: 70_040, currentPrice: 70_000 });
    const single = resolveHolding({ holding: base, activeHolding: null, watch: EMPTY_WATCH, counterpartQuantity: null });
    const dualCash = resolveHolding({ holding: base, activeHolding: null, watch: EMPTY_WATCH, counterpartQuantity: 30 });
    const dualCredit = resolveHolding({ holding: { ...base, quantity: 30 }, activeHolding: null, watch: EMPTY_WATCH, counterpartQuantity: 120 });

    expect(holdingRowTitle(single, "cash")).toBe("삼성전자 · 120주 · 평단 70,040원");
    expect(holdingRowTitle(dualCash, "cash")).toBe("삼성전자 · 120주 · 평단 70,040원 · 신용 30주");
    expect(holdingRowTitle(dualCredit, "credit")).toBe("삼성전자 · 30주 · 평단 70,040원 · 현금 120주");
  });
});
