import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingCreditOrderable } from "../../api/generated/TradingCreditOrderable";
import type { TradingFunds } from "../../api/generated/TradingFunds";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import { formatPrice, formatWon } from "../../lib/format";

export const FUNDING_LABEL: Readonly<Record<OrderFunding, string>> = { cash: "현금", cash_margin: "현금+미수", credit: "신용" };

export const marginLocked = (accountRate: number | null): boolean => accountRate !== null && accountRate >= 100;

export const buyableName = (funding: OrderFunding | null): string =>
  funding === null ? "매수 가능" : `매수 가능 · ${FUNDING_LABEL[funding]}`;

export const fundsBasis = (orderable: TradingOrderable): string => `${formatPrice(orderable.price, false)}원 기준`;


export type CreditUnavailableCause = "unsupported_account" | "not_credit_account" | "query_failed";

export type CreditFundsState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly data: TradingCreditOrderable }
  | { readonly kind: "unavailable"; readonly cause: CreditUnavailableCause; readonly reason: string };

const CREDIT_UNAVAILABLE_TAG: Readonly<Record<CreditUnavailableCause, string>> = {
  unsupported_account: "미지원 계좌",
  not_credit_account: "신용계좌 아님",
  query_failed: "조회 실패",
};

export interface FundsCard {
  readonly key: OrderFunding;
  readonly funding: OrderFunding;
  readonly name: string;
  readonly tag: string;
  readonly amount: string;
  readonly disabled: boolean;
}

export interface FundsView {
  readonly basis: string;
  readonly cards: readonly [FundsCard, FundsCard, FundsCard];
  readonly noMarginAmount: string | null;
  readonly creditFailureReason: string | null;
  readonly unpaid: string | null;
}

type MarginSource = Pick<TradingOrderable, "cashAmount" | "cashQuantity" | "marginAmount" | "marginQuantity" | "accountRate" | "appliedRate">;

type MarginUse =
  | { readonly kind: "available"; readonly accountRate: number | null; readonly amount: number; readonly quantity: number }
  | { readonly kind: "blocked_by_account"; readonly accountRate: number }
  | { readonly kind: "blocked_by_stock" }
  | { readonly kind: "unknown" };

function marginUse(orderable: MarginSource): MarginUse {
  const { accountRate, appliedRate, marginAmount, marginQuantity, cashAmount } = orderable;
  if (accountRate !== null && marginLocked(accountRate)) return { kind: "blocked_by_account", accountRate };
  if (appliedRate !== null && appliedRate >= 100) return { kind: "blocked_by_stock" };
  if (marginAmount === null || marginQuantity === null) return { kind: "unknown" };
  if (accountRate !== null || marginAmount > cashAmount) return { kind: "available", accountRate, amount: marginAmount, quantity: marginQuantity };
  return { kind: "unknown" };
}

export interface CashMarginLimit {
  readonly amount: number;
  readonly quantity: number;
  readonly marginAvailable: boolean;
}

export function cashMarginLimit(orderable: MarginSource): CashMarginLimit {
  const use = marginUse(orderable);
  return use.kind === "available"
    ? { amount: use.amount, quantity: use.quantity, marginAvailable: true }
    : { amount: orderable.cashAmount, quantity: orderable.cashQuantity, marginAvailable: false };
}

function marginTag(use: MarginUse): string {
  switch (use.kind) {
    case "available":
      return use.accountRate === null ? "미수 가능" : `미수 가능 · 계좌 ${use.accountRate}%`;
    case "blocked_by_account":
      return `미수 불가 · 계좌 ${use.accountRate}%`;
    case "blocked_by_stock":
      return "이 종목 미수 불가";
    case "unknown":
      return "미수 확인 불가";
  }
}

function creditCard(credit: CreditFundsState): FundsCard {
  switch (credit.kind) {
    case "loading":
      return { key: "credit", funding: "credit", name: FUNDING_LABEL.credit, tag: "확인 중", amount: "-", disabled: true };
    case "unavailable":
      return { key: "credit", funding: "credit", name: "신용", tag: CREDIT_UNAVAILABLE_TAG[credit.cause], amount: "-", disabled: true };
    case "ready": {
      const { data } = credit;
      if (!data.eligible) {
        return { key: "credit", funding: "credit", name: "신용", tag: "불가 종목", amount: formatWon(0), disabled: false };
      }
      return {
        key: "credit",
        funding: "credit",
        name: "신용",
        tag: data.depositRate !== null ? `보증금 ${data.depositRate}%` : "융자",
        amount: formatWon(data.amount),
        disabled: false,
      };
    }
  }
}

export function fundsView(orderable: TradingOrderable, credit: CreditFundsState): FundsView {
  const use = marginUse(orderable);
  const cash: FundsCard = {
    key: "cash",
    funding: "cash",
    name: FUNDING_LABEL.cash,
    tag: "미수 없음",
    amount: formatWon(orderable.cashAmount),
    disabled: false,
  };
  const cashMargin: FundsCard = {
    key: "cash_margin",
    funding: "cash_margin",
    name: FUNDING_LABEL.cash_margin,
    tag: marginTag(use),
    amount: formatWon(cashMarginLimit(orderable).amount),
    disabled: false,
  };
  const creditView = creditCard(credit);
  return {
    basis: fundsBasis(orderable),
    cards: [cash, cashMargin, creditView],
    noMarginAmount: use.kind === "available" ? formatWon(orderable.cashAmount) : null,
    creditFailureReason: credit.kind === "unavailable" && credit.cause === "query_failed" ? credit.reason : null,
    unpaid: orderable.unpaid > 0 ? formatWon(orderable.unpaid) : null,
  };
}

export interface DepositDay {
  readonly key: "today" | "next" | "settled";
  readonly label: string;
  readonly amount: string | null;
  readonly change: string | null;
  readonly short: boolean;
}

export interface DepositView {
  readonly days: readonly [DepositDay, DepositDay, DepositDay];
  readonly shortage: string | null;
}

const signedWon = (won: number): string => `${won > 0 ? "+" : ""}${formatWon(won)}`;

const changeText = (before: number, after: number): string => (before === after ? "변동 없음" : signedWon(after - before));

const shortageText = (label: string, deposit: number): string =>
  `${label}에 ${formatWon(-deposit)}이 모자랍니다. 결제일까지 입금하지 않으면 반대매매됩니다.`;

export function depositView(knownDeposit: number | null, funds: TradingFunds | null): DepositView {
  const deposit = funds?.deposit ?? knownDeposit;
  const today: DepositDay = { key: "today", label: "오늘", amount: deposit === null ? null : formatWon(deposit), change: null, short: deposit !== null && deposit < 0 };
  if (funds === null) {
    return {
      days: [today, { key: "next", label: "D+1 예상", amount: null, change: null, short: false }, { key: "settled", label: "D+2 예상", amount: null, change: null, short: false }],
      shortage: null,
    };
  }
  const { nextDayDeposit, settledDeposit } = funds;
  return {
    days: [
      today,
      { key: "next", label: "D+1 예상", amount: formatWon(nextDayDeposit), change: changeText(funds.deposit, nextDayDeposit), short: nextDayDeposit < 0 },
      { key: "settled", label: "D+2 예상", amount: formatWon(settledDeposit), change: changeText(nextDayDeposit, settledDeposit), short: settledDeposit < 0 },
    ],
    shortage: nextDayDeposit < 0 ? shortageText("D+1", nextDayDeposit) : settledDeposit < 0 ? shortageText("D+2", settledDeposit) : null,
  };
}

export interface AssetView {
  readonly asset: string | null;
  readonly evaluation: string;
  readonly profit: string;
  readonly profitRate: string | null;
  readonly tone: "up" | "down" | undefined;
}

export function assetView(balance: TradingBalance): AssetView {
  const { estimatedAsset, totalEvaluation, totalProfit, totalPurchase } = balance;
  const rate = totalPurchase > 0 ? (totalProfit / totalPurchase) * 100 : null;
  return {
    asset: estimatedAsset === null ? null : formatWon(estimatedAsset),
    evaluation: formatWon(totalEvaluation),
    profit: signedWon(totalProfit),
    profitRate: rate === null ? null : `${rate > 0 ? "+" : ""}${rate.toFixed(2)}%`,
    tone: totalProfit > 0 ? "up" : totalProfit < 0 ? "down" : undefined,
  };
}

export interface LoanView {
  readonly loan: string;
  readonly collateralRate: string | null;
}

export function loanView(funds: TradingFunds | null): LoanView | null {
  if (funds === null || funds.loan === null || funds.loan === 0) return null;
  return { loan: formatWon(funds.loan), collateralRate: funds.collateralRate === null ? null : `${funds.collateralRate.toFixed(2)}%` };
}
