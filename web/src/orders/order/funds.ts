import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingCreditOrderable } from "../../api/generated/TradingCreditOrderable";
import type { TradingFunds } from "../../api/generated/TradingFunds";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import { formatPrice, formatShares, formatWon } from "../../lib/format";

export const FUNDING_LABEL: Readonly<Record<OrderFunding, string>> = { cash: "현금", credit: "신용" };

export const marginLocked = (accountRate: number | null): boolean => accountRate !== null && accountRate >= 100;

export const cashIncludesMargin = (orderable: Pick<TradingOrderable, "marginAmount" | "marginQuantity" | "accountRate">): boolean =>
  orderable.marginAmount !== null && orderable.marginQuantity !== null && !marginLocked(orderable.accountRate);

export const buyableName = (funding: OrderFunding | null): string =>
  funding === null ? "매수 가능" : `매수 가능 · ${FUNDING_LABEL[funding]}`;

export const fundsBasis = (orderable: TradingOrderable): string => `${formatPrice(orderable.price, false)}원 기준`;

export type FundsAmountScale = "l" | "m" | "b" | "s";

export type CreditFundsState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly data: TradingCreditOrderable }
  | { readonly kind: "unavailable"; readonly reason: string };

export interface FundsCard {
  readonly key: "cash" | "credit";
  readonly funding: OrderFunding;
  readonly name: string;
  readonly tag: string;
  readonly amount: string;
  readonly quantity: string | null;
  readonly zero: boolean;
  readonly disabled: boolean;
}

export interface FundsRates {
  readonly applied: string;
  readonly detail: string;
}

export interface FundsView {
  readonly basis: string;
  readonly cards: readonly [FundsCard, FundsCard];
  readonly amountScale: FundsAmountScale;
  readonly noMarginAmount: string | null;
  readonly creditUnavailableReason: string | null;
  readonly unpaid: string | null;
  readonly rates: FundsRates | null;
}

const bareRate = (rate: number | null): string => (rate === null ? "-" : String(rate));

const appliedRateText = (rate: number | null): string => (rate === null ? "-" : `${rate}%`);

const amountScaleFor = (longest: number): FundsAmountScale =>
  longest >= 17 ? "s" : longest >= 15 ? "b" : longest >= 12 ? "m" : "l";

function creditCard(credit: CreditFundsState): FundsCard {
  switch (credit.kind) {
    case "loading":
      return { key: "credit", funding: "credit", name: "신용", tag: "확인 중", amount: "-", quantity: null, zero: false, disabled: true };
    case "unavailable":
      return { key: "credit", funding: "credit", name: "신용", tag: "사용 불가", amount: "-", quantity: null, zero: false, disabled: true };
    case "ready": {
      const { data } = credit;
      if (!data.eligible) {
        return { key: "credit", funding: "credit", name: "신용", tag: "불가 종목", amount: formatWon(0), quantity: formatShares(0), zero: true, disabled: false };
      }
      return {
        key: "credit",
        funding: "credit",
        name: "신용",
        tag: data.depositRate !== null ? `보증금 ${data.depositRate}%` : "융자",
        amount: formatWon(data.amount),
        quantity: formatShares(data.quantity),
        zero: data.quantity === 0,
        disabled: false,
      };
    }
  }
}

function fundsRates(orderable: TradingOrderable): FundsRates | null {
  if (orderable.stockRate === null && orderable.accountRate === null && orderable.appliedRate === null) return null;
  return {
    applied: appliedRateText(orderable.appliedRate),
    detail: `종목 ${bareRate(orderable.stockRate)} · 계좌 ${bareRate(orderable.accountRate)}`,
  };
}

export function fundsView(orderable: TradingOrderable, credit: CreditFundsState): FundsView {
  const includesMargin = cashIncludesMargin(orderable);
  const cash: FundsCard = {
    key: "cash",
    funding: "cash",
    name: "현금",
    tag: includesMargin ? "미수 포함" : "미수 없음",
    amount: formatWon(orderable.amount),
    quantity: formatShares(orderable.quantity),
    zero: orderable.quantity === 0,
    disabled: false,
  };
  const creditView = creditCard(credit);
  const longest = Math.max(cash.amount.length, creditView.amount.length);
  return {
    basis: fundsBasis(orderable),
    cards: [cash, creditView],
    amountScale: amountScaleFor(longest),
    noMarginAmount: includesMargin ? formatWon(orderable.cashAmount) : null,
    creditUnavailableReason: credit.kind === "unavailable" ? credit.reason : null,
    unpaid: orderable.unpaid > 0 ? formatWon(orderable.unpaid) : null,
    rates: fundsRates(orderable),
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
