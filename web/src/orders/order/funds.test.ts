import { expect, test } from "vitest";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingCreditOrderable } from "../../api/generated/TradingCreditOrderable";
import type { TradingFunds } from "../../api/generated/TradingFunds";
import { assetView, buyableName, cashIncludesMargin, type CreditFundsState, depositView, fundsBasis, fundsView, loanView, marginLocked } from "./funds";

const orderable: TradingOrderable = {
  accountRef: "synthetic-account", code: "005930", side: "buy", price: 70_000, amount: 3_000_000, quantity: 42,
  cashAmount: 1_000_000, cashQuantity: 14, marginAmount: 3_000_000, marginQuantity: 42, deposit: 1_200_000, unpaid: 0, stockRate: 30, accountRate: 40, appliedRate: 30,
};

const creditData: TradingCreditOrderable = {
  accountRef: "synthetic-account", code: "005930", price: 70_000, eligible: true, amount: 5_000_000, quantity: 71, depositRate: 45, reason: null,
};

const readyCredit: CreditFundsState = { kind: "ready", data: creditData };

test("자금 화면 자료는 현금·신용 두 카드와 미수 없는 금액, 증거금률을 만들고 미수금이 0이면 비운다", () => {
  expect(fundsView(orderable, readyCredit)).toEqual({
    basis: "70,000원 기준",
    cards: [
      { key: "cash", funding: "cash", name: "현금", tag: "미수 포함", amount: "3,000,000원", quantity: "42주", zero: false, disabled: false },
      { key: "credit", funding: "credit", name: "신용", tag: "보증금 45%", amount: "5,000,000원", quantity: "71주", zero: false, disabled: false },
    ],
    amountScale: "l",
    noMarginAmount: "1,000,000원",
    creditUnavailableReason: null,
    unpaid: null,
    rates: { applied: "30%", detail: "종목 30 · 계좌 40" },
  });
});

test("증거금률 100%거나 미수 한도가 없으면 현금 카드는 미수 없음으로 보이고 미수 없는 금액 행을 숨긴다", () => {
  const locked = fundsView({ ...orderable, amount: 1_000_000, quantity: 14, accountRate: 100 }, readyCredit);
  expect(locked.cards[0]).toMatchObject({ tag: "미수 없음", amount: "1,000,000원", quantity: "14주" });
  expect(locked.noMarginAmount).toBeNull();
  expect(cashIncludesMargin({ marginAmount: 3_000_000, marginQuantity: 42, accountRate: 100 })).toBe(false);
  expect(cashIncludesMargin({ marginAmount: null, marginQuantity: 42, accountRate: 40 })).toBe(false);
  expect(cashIncludesMargin({ marginAmount: 3_000_000, marginQuantity: null, accountRate: 40 })).toBe(false);
  expect(cashIncludesMargin({ marginAmount: 3_000_000, marginQuantity: 42, accountRate: null })).toBe(true);
});

test("신용 상태별 카드 모양을 확인 중·사용 불가·불가 종목·융자(보증금률 없음)로 만든다", () => {
  const loading = fundsView(orderable, { kind: "loading" });
  expect(loading.cards[1]).toEqual({ key: "credit", funding: "credit", name: "신용", tag: "확인 중", amount: "-", quantity: null, zero: false, disabled: true });
  expect(loading.creditUnavailableReason).toBeNull();

  const unavailable = fundsView(orderable, { kind: "unavailable", reason: "신용 약정이 없습니다" });
  expect(unavailable.cards[1]).toEqual({ key: "credit", funding: "credit", name: "신용", tag: "사용 불가", amount: "-", quantity: null, zero: false, disabled: true });
  expect(unavailable.creditUnavailableReason).toBe("신용 약정이 없습니다");

  const ineligible = fundsView(orderable, { kind: "ready", data: { ...creditData, eligible: false, amount: 0, quantity: 0, reason: "신용 불가 종목" } });
  expect(ineligible.cards[1]).toEqual({ key: "credit", funding: "credit", name: "신용", tag: "불가 종목", amount: "0원", quantity: "0주", zero: true, disabled: false });
  expect(ineligible.creditUnavailableReason).toBeNull();

  const noDepositRate = fundsView(orderable, { kind: "ready", data: { ...creditData, depositRate: null } });
  expect(noDepositRate.cards[1]).toMatchObject({ tag: "융자", amount: "5,000,000원", quantity: "71주", disabled: false });
});

test("미수금은 0보다 클 때만 보이고 증거금률은 모두 모르면 비우며 일부만 모르면 -로 채운다", () => {
  const hidden = fundsView({ ...orderable, stockRate: null, accountRate: null, appliedRate: null, unpaid: 0 }, readyCredit);
  expect(hidden.rates).toBeNull();
  expect(hidden.unpaid).toBeNull();

  const partial = fundsView({ ...orderable, stockRate: null, accountRate: 40, appliedRate: null, unpaid: 120_000 }, readyCredit);
  expect(partial.rates).toEqual({ applied: "-", detail: "종목 - · 계좌 40" });
  expect(partial.unpaid).toBe("120,000원");
});

test("금액 자릿수가 커질수록 카드 금액 글자 크기 단계를 줄인다", () => {
  const creditOf = (amount: number): CreditFundsState => ({ kind: "ready", data: { ...creditData, amount } });
  expect(fundsView({ ...orderable, amount: 117_462 }, creditOf(124_389)).amountScale).toBe("l");
  expect(fundsView({ ...orderable, amount: 500_000_000 }, creditOf(1_500_000_000)).amountScale).toBe("m");
  expect(fundsView({ ...orderable, amount: 12_345_678_900 }, creditOf(98_765_432_100)).amountScale).toBe("b");
  expect(fundsView({ ...orderable, amount: 1_000_000_000_000 }, creditOf(2_000_000_000_000)).amountScale).toBe("s");
});

test("기준 가격 문구와 매수 가능 칸 이름을 만든다", () => {
  expect(fundsBasis(orderable)).toBe("70,000원 기준");
  expect(buyableName("cash")).toBe("매수 가능 · 현금");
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
