import { expect, test } from "vitest";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingCreditOrderable } from "../../api/generated/TradingCreditOrderable";
import type { TradingFunds } from "../../api/generated/TradingFunds";
import { assetView, buyableName, cashMarginLimit, type CreditFundsState, depositView, FUNDING_LABEL, fundsBasis, fundsView, loanView, marginLocked } from "./funds";

const orderable: TradingOrderable = {
  accountRef: "synthetic-account", code: "005930", side: "buy", price: 70_000, amount: 3_000_000, quantity: 42,
  cashAmount: 1_000_000, cashQuantity: 14, marginAmount: 3_000_000, marginQuantity: 42, deposit: 1_200_000, unpaid: 0, stockRate: 30, accountRate: 40, appliedRate: 30,
};

const creditData: TradingCreditOrderable = {
  accountRef: "synthetic-account", code: "005930", price: 70_000, eligible: true, amount: 5_000_000, quantity: 71, depositRate: 45, reason: null,
};

const readyCredit: CreditFundsState = { kind: "ready", data: creditData };

test("자금 화면 자료는 현금·현금+미수·신용 세 카드를 이 순서로 만들고 미수 없는 금액을 미수 가능일 때만 보인다", () => {
  expect(fundsView(orderable, readyCredit)).toEqual({
    basis: "70,000원 기준",
    cards: [
      { key: "cash", funding: "cash", name: "현금", tag: "미수 없음", amount: "1,000,000원", disabled: false },
      { key: "cash_margin", funding: "cash_margin", name: "현금+미수", tag: "미수 가능 · 계좌 40%", amount: "3,000,000원", disabled: false },
      { key: "credit", funding: "credit", name: "신용", tag: "보증금 45%", amount: "5,000,000원", disabled: false },
    ],
    noMarginAmount: "1,000,000원",
    creditFailureReason: null,
    unpaid: null,
  });
});

test("현금+미수 카드는 미수를 쓸 수 있는지와 막은 쪽을 적고 어떤 상황에서도 비활성이 아니며 막히면 금액이 현금 한도와 같다", () => {
  const kis: TradingOrderable = { ...orderable, stockRate: null, accountRate: null, appliedRate: null };
  const cases: readonly (readonly [string, TradingOrderable, string, string, string | null])[] = [
    ["계좌 100%", { ...orderable, accountRate: 100, appliedRate: 100 }, "미수 불가 · 계좌 100%", "1,000,000원", null],
    ["이 종목 100%", { ...orderable, stockRate: 100, appliedRate: 100 }, "이 종목 미수 불가", "1,000,000원", null],
    ["한도 확인 불가", { ...orderable, appliedRate: null, marginAmount: null, marginQuantity: null }, "미수 확인 불가", "1,000,000원", null],
    ["한투 미수 한도가 더 큼", kis, "미수 가능", "3,000,000원", "1,000,000원"],
    ["한투 미수 한도가 현금 이하", { ...kis, marginAmount: kis.cashAmount, marginQuantity: kis.cashQuantity }, "미수 확인 불가", "1,000,000원", null],
  ];
  for (const [name, input, tag, amount, noMarginAmount] of cases) {
    const view = fundsView(input, readyCredit);
    expect([name, view.cards[0].tag, view.cards[0].amount, view.cards[1].tag, view.cards[1].amount, view.cards[1].disabled, view.noMarginAmount]).toEqual([name, "미수 없음", "1,000,000원", tag, amount, false, noMarginAmount]);
  }
});

test("미수 한도는 계좌 증거금률이 100%이거나 종목 적용률이 100%이거나 한도를 모르면 현금 한도로 돌아간다", () => {
  const available = cashMarginLimit(orderable);
  expect(available).toEqual({ amount: 3_000_000, quantity: 42, marginAvailable: true });
  const cashLimit = { amount: 1_000_000, quantity: 14, marginAvailable: false };
  expect(cashMarginLimit({ ...orderable, accountRate: 100 })).toEqual(cashLimit);
  expect(cashMarginLimit({ ...orderable, appliedRate: 100 })).toEqual(cashLimit);
  expect(cashMarginLimit({ ...orderable, marginAmount: null })).toEqual(cashLimit);
  expect(cashMarginLimit({ ...orderable, marginQuantity: null })).toEqual(cashLimit);
  expect(cashMarginLimit({ ...orderable, accountRate: null, appliedRate: null })).toEqual(available);
  expect(cashMarginLimit({ ...orderable, accountRate: null, appliedRate: null, marginAmount: 1_000_000 })).toEqual(cashLimit);
});

test("신용 상태별 카드 모양을 확인 중·사용 불가 원인·불가 종목·융자(보증금률 없음)로 만든다", () => {
  const loading = fundsView(orderable, { kind: "loading" });
  expect(loading.cards[2]).toEqual({ key: "credit", funding: "credit", name: "신용", tag: "확인 중", amount: "-", disabled: true });
  expect(loading.creditFailureReason).toBeNull();

  for (const [cause, tag, shownReason] of [
    ["unsupported_account", "미지원 계좌", null],
    ["not_credit_account", "신용계좌 아님", null],
    ["query_failed", "조회 실패", "사유"],
  ] as const) {
    const unavailable = fundsView(orderable, { kind: "unavailable", cause, reason: "사유" });
    expect(unavailable.cards[2]).toEqual({ key: "credit", funding: "credit", name: "신용", tag, amount: "-", disabled: true });
    expect(unavailable.creditFailureReason).toBe(shownReason);
  }

  const ineligible = fundsView(orderable, { kind: "ready", data: { ...creditData, eligible: false, amount: 0, quantity: 0, reason: "신용 불가 종목" } });
  expect(ineligible.cards[2]).toEqual({ key: "credit", funding: "credit", name: "신용", tag: "불가 종목", amount: "0원", disabled: false });
  expect(ineligible.creditFailureReason).toBeNull();

  const noDepositRate = fundsView(orderable, { kind: "ready", data: { ...creditData, depositRate: null } });
  expect(noDepositRate.cards[2]).toMatchObject({ tag: "융자", amount: "5,000,000원", disabled: false });
});

test("미수금은 0보다 클 때만 보인다", () => {
  expect(fundsView({ ...orderable, unpaid: 0 }, readyCredit).unpaid).toBeNull();
  expect(fundsView({ ...orderable, unpaid: 120_000 }, readyCredit).unpaid).toBe("120,000원");
});

test("주문 구분 이름은 현금·현금+미수·신용이다", () => {
  expect(FUNDING_LABEL).toEqual({ cash: "현금", cash_margin: "현금+미수", credit: "신용" });
});

test("기준 가격 문구와 매수 가능 칸 이름을 만든다", () => {
  expect(fundsBasis(orderable)).toBe("70,000원 기준");
  expect(buyableName("cash")).toBe("매수 가능 · 현금");
  expect(buyableName("cash_margin")).toBe("매수 가능 · 현금+미수");
  expect(buyableName("credit")).toBe("매수 가능 · 신용");
  expect(buyableName(null)).toBe("매수 가능");
});

test("계좌 증거금률이 100%면 미수 잠금으로 보고 모르면 잠그지 않는다", () => {
  expect(marginLocked(100)).toBe(true);
  expect(marginLocked(40)).toBe(false);
  expect(marginLocked(null)).toBe(false);
});

const funds: TradingFunds = { accountRef: "synthetic-account", deposit: 3_000_000, nextDayDeposit: 3_000_000, settledDeposit: 1_250_000, withdrawable: 1_000_000, loan: 0, collateralRate: 0 };

test("예수금은 오늘·D+1·D+2와 앞날 대비 증감을 만들고 모자라지 않으면 경고가 없다", () => {
  expect(depositView(1, funds)).toEqual({
    days: [
      { key: "today", label: "오늘", amount: "3,000,000원", change: null, short: false },
      { key: "next", label: "D+1 예상", amount: "3,000,000원", change: "변동 없음", short: false },
      { key: "settled", label: "D+2 예상", amount: "1,250,000원", change: "-1,750,000원", short: false },
    ],
    shortage: null,
  });
  expect(depositView(null, { ...funds, nextDayDeposit: 3_500_000 }).days[1].change).toBe("+500,000원");
});

test("예상 예수금이 음수면 먼저 모자라는 날의 금액으로 경고한다", () => {
  const settled = depositView(null, { ...funds, settledDeposit: -1_240_000 });
  expect(settled.days.map((day) => day.short)).toEqual([false, false, true]);
  expect(settled.shortage).toContain("D+2에 1,240,000원이 모자랍니다");
  expect(depositView(null, { ...funds, nextDayDeposit: -10_000, settledDeposit: -20_000 }).shortage).toContain("D+1에 10,000원이 모자랍니다");
});

test("자금을 받기 전에는 이미 아는 예수금만 보이고 모르면 비운다", () => {
  expect(depositView(500_000, null).days.map((day) => day.amount)).toEqual(["500,000원", null, null]);
  expect(depositView(null, null).days.map((day) => day.amount)).toEqual([null, null, null]);
});

test("계좌 전체는 손익 방향과 수익률을 만들고 매입이 없으면 수익률을, 모르면 추정 자산을 비운다", () => {
  const balance: TradingBalance = { accountRef: "synthetic-account", holdings: [], creditHoldings: [], totalPurchase: 1_000_000, totalEvaluation: 900_000, totalProfit: -100_000, estimatedAsset: 3_900_000 };
  expect(assetView(balance)).toEqual({ asset: "3,900,000원", evaluation: "900,000원", profit: "-100,000원", profitRate: "-10.00%", tone: "down" });
  expect(assetView({ ...balance, totalPurchase: 0, totalEvaluation: 0, totalProfit: 0, estimatedAsset: null })).toEqual({ asset: null, evaluation: "0원", profit: "0원", profitRate: null, tone: undefined });
});

test("신용은 융자금이 있을 때만 보이고 담보비율은 알 때만 붙인다", () => {
  expect(loanView(null)).toBeNull();
  expect(loanView(funds)).toBeNull();
  expect(loanView({ ...funds, loan: null })).toBeNull();
  expect(loanView({ ...funds, loan: 10_000_000, collateralRate: 168.42 })).toEqual({ loan: "10,000,000원", collateralRate: "168.42%" });
  expect(loanView({ ...funds, loan: 10_000_000, collateralRate: null })).toEqual({ loan: "10,000,000원", collateralRate: null });
});
