import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { OrderType } from "../../api/generated/OrderType";
import { tickSize, type PriceBounds, type TickRule } from "../../lib/tick";
import { AMOUNT_UNIT_WON } from "../../layout/windows/orderSettings";
import { formatWon } from "../market-window/format";
import { FUNDING_LABEL } from "../../orders/order/funds";
import { type BuyingPower, fitsCashMargin } from "./orderRules";

export const NORMAL_RATIO_PRESETS = [
  { percent: 10, label: "10%" },
  { percent: 25, label: "25%" },
  { percent: 50, label: "50%" },
  { percent: 100, label: "전량" },
] as const;

export type NormalPresetMode = "ratio" | "amount";

export interface PriceChip {
  readonly key: string;
  readonly label: string;
  readonly price: number;
}

export function buildPriceChips({
  side,
  ask1,
  bid1,
  lastPrice,
  holdingAvg,
}: {
  readonly side: OrderSide;
  readonly ask1: number | null;
  readonly bid1: number | null;
  readonly lastPrice: number | null;
  readonly holdingAvg: number | null;
}): PriceChip[] {
  const chips: PriceChip[] = [];
  if (side === "sell") {
    if (bid1 !== null && bid1 > 0) chips.push({ key: "bid1", label: "매수1", price: bid1 });
    if (lastPrice !== null && lastPrice > 0) chips.push({ key: "last", label: "현재가", price: lastPrice });
    if (ask1 !== null && ask1 > 0) chips.push({ key: "ask1", label: "매도1", price: ask1 });
    if (holdingAvg !== null && holdingAvg > 0) chips.push({ key: "avg", label: "평단", price: holdingAvg });
    return chips;
  }
  if (ask1 !== null && ask1 > 0) chips.push({ key: "ask1", label: "매도1", price: ask1 });
  if (lastPrice !== null && lastPrice > 0) chips.push({ key: "last", label: "현재가", price: lastPrice });
  if (bid1 !== null && bid1 > 0) chips.push({ key: "bid1", label: "매수1", price: bid1 });
  return chips;
}

export interface ExecutionHint {
  readonly text: string;
  readonly tone: "up" | "down" | "warn" | "flat";
}

export function describeExecutionHint({
  side,
  orderType,
  price,
  lastPrice,
  ask1,
  bid1,
}: {
  readonly side: OrderSide;
  readonly orderType: OrderType;
  readonly price: number;
  readonly lastPrice: number | null;
  readonly ask1: number | null;
  readonly bid1: number | null;
}): ExecutionHint {
  if (orderType === "market") return { text: "즉시 체결 · 가격 변동 주의", tone: "warn" };
  if (orderType === "best_limit") return { text: "상대 1호가 지정가", tone: "warn" };
  if (!(price > 0) || lastPrice === null || !(lastPrice > 0)) return { text: "", tone: "flat" };
  const diffPct = ((price - lastPrice) / lastPrice) * 100;
  const immediate = side === "buy"
    ? (ask1 !== null && ask1 > 0 ? price >= ask1 : price >= lastPrice)
    : (bid1 !== null && bid1 > 0 ? price <= bid1 : price <= lastPrice);
  const sign = diffPct > 0 ? "+" : "";
  const tone = diffPct > 0 ? "up" : diffPct < 0 ? "down" : "flat";
  return {
    text: `${immediate ? "즉시 체결 예상" : "호가 대기"} · ${sign}${diffPct.toFixed(2)}%`,
    tone,
  };
}

export function roundPriceToTick(price: number, bounds: PriceBounds, rule: TickRule = "stock"): number {
  const safe = Math.max(1, Math.floor(price));
  const tick = tickSize(safe, rule);
  const rounded = Math.round(safe / tick) * tick;
  return Math.max(bounds.lower ?? 1, Math.min(bounds.upper ?? Number.MAX_SAFE_INTEGER, rounded));
}

export function parsePositiveDigits(raw: string): number {
  const cleaned = raw.replace(/[^0-9]/g, "");
  if (cleaned === "") return 0;
  const value = Number(cleaned);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function quantityForWon(won: number, price: number | null): number {
  if (!(won > 0) || price === null || !(price > 0)) return 0;
  return Math.floor(won / price);
}

export function amountForPreset(man: number, price: number | null): number {
  return quantityForWon(man * AMOUNT_UNIT_WON, price);
}

export type LimitFixKind = "route_sor" | "funding_cash" | "funding_cash_margin" | "fit_max_buy" | "fit_max_sell";

export interface LimitStripModel {
  readonly blocked: boolean;
  readonly blockedReason: string | null;
  readonly cashPct: number;
  readonly marginPct: number;
  readonly overPct: number;
  readonly sellMode: boolean;
  readonly leftLabel: string;
  readonly leftValue: string;
  readonly rightLabel: string;
  readonly rightValue: string;
  readonly dangerText: string | null;
  readonly dangerTitle: string | null;
  readonly fixLabel: string | null;
  readonly fixKind: LimitFixKind | null;
  readonly fixQuantity: number | null;
}

export function formatManCompact(won: number): string {
  const man = Math.floor(won / AMOUNT_UNIT_WON);
  return man >= 1 ? `${man.toLocaleString("ko-KR")}만` : formatWon(won);
}

export function buildLimitStripModel({
  side,
  funding,
  nxtNotTraded,
  requiredAmount,
  evalPrice,
  quantity,
  buying,
  holdingQuantity,
  sellableQuantity,
}: {
  readonly side: OrderSide;
  readonly funding: OrderFunding;
  readonly nxtNotTraded: boolean;
  readonly requiredAmount: number;
  readonly evalPrice: number;
  readonly quantity: number;
  readonly buying: BuyingPower | null;
  readonly holdingQuantity: number;
  readonly sellableQuantity: number;
}): LimitStripModel {
  const base: LimitStripModel = {
    blocked: false,
    blockedReason: null,
    cashPct: 0,
    marginPct: 0,
    overPct: 0,
    sellMode: side === "sell",
    leftLabel: "",
    leftValue: "",
    rightLabel: "",
    rightValue: "",
    dangerText: null,
    dangerTitle: null,
    fixLabel: null,
    fixKind: null,
    fixQuantity: null,
  };

  if (nxtNotTraded) {
    return {
      ...base,
      blocked: true,
      blockedReason: "NXT 미거래 종목",
      overPct: 100,
      dangerText: "NXT 미거래 종목",
      dangerTitle: "이 종목은 NXT에서 거래되지 않아 주문할 수 없습니다",
      fixLabel: "SOR 변경",
      fixKind: "route_sor",
    };
  }

  if (side === "buy" && funding === "credit" && buying !== null && !buying.creditEligible) {
    return {
      ...base,
      blocked: true,
      blockedReason: "신용 불가 종목",
      overPct: 100,
      dangerText: "신용 불가 종목",
      dangerTitle: buying.creditUnavailableReason ?? "이 종목은 신용으로 살 수 없습니다",
      fixLabel: "현금 전환",
      fixKind: "funding_cash",
    };
  }

  if (side === "buy") {
    if (buying === null) {
      return { ...base, leftLabel: FUNDING_LABEL[funding], leftValue: "-", rightLabel: "한도", rightValue: "-" };
    }
    const maxBuyQty = evalPrice > 0 ? Math.floor(buying.amount / evalPrice) : 0;
    if (funding !== "credit") {
      const totalBar = Math.max(buying.amount, requiredAmount, 1);
      const cashPart = Math.min(requiredAmount, buying.cashAmount);
      const marginPart = Math.max(0, Math.min(requiredAmount, buying.amount) - buying.cashAmount);
      const overPart = Math.max(0, requiredAmount - buying.amount);
      if (overPart > 0) {
        const cashMarginFixes = fitsCashMargin(buying, requiredAmount);
        return {
          ...base,
          blocked: true,
          blockedReason: "주문 가능 한도 초과",
          cashPct: (cashPart / totalBar) * 100,
          marginPct: (marginPart / totalBar) * 100,
          overPct: (overPart / totalBar) * 100,
          dangerText: `한도 초과 · ${formatManCompact(overPart)} 부족`,
          dangerTitle: `한도 초과: ${overPart.toLocaleString("ko-KR")}원 부족`,
          fixLabel: cashMarginFixes ? "현금+미수로 바꾸기" : "최대로 맞추기",
          fixKind: cashMarginFixes ? "funding_cash_margin" : "fit_max_buy",
          fixQuantity: cashMarginFixes ? null : maxBuyQty,
        };
      }
      return {
        ...base,
        cashPct: (cashPart / totalBar) * 100,
        marginPct: (marginPart / totalBar) * 100,
        leftLabel: "현금",
        leftValue: formatManCompact(buying.cashAmount),
        rightLabel: buying.amount > buying.cashAmount ? "미수 포함" : "한도",
        rightValue: formatManCompact(buying.amount),
      };
    }

    const totalBar = Math.max(buying.amount, requiredAmount, 1);
    const used = Math.min(requiredAmount, buying.amount);
    const over = Math.max(0, requiredAmount - buying.amount);
    if (over > 0) {
      return {
        ...base,
        blocked: true,
        blockedReason: "신용 한도 초과",
        cashPct: (used / totalBar) * 100,
        overPct: (over / totalBar) * 100,
        dangerText: `한도 초과 · ${formatManCompact(over)} 부족`,
        dangerTitle: `신용 한도 초과: ${over.toLocaleString("ko-KR")}원 부족`,
        fixLabel: "최대로 맞추기",
        fixKind: "fit_max_buy",
        fixQuantity: maxBuyQty,
      };
    }
    return {
      ...base,
      cashPct: (used / totalBar) * 100,
      leftLabel: "신용",
      leftValue: formatManCompact(requiredAmount),
      rightLabel: "신용 한도",
      rightValue: formatManCompact(buying.amount),
    };
  }

  if (quantity > sellableQuantity) {
    const safeRatio = quantity > 0 ? (Math.max(0, sellableQuantity) / quantity) * 100 : 0;
    return {
      ...base,
      blocked: true,
      blockedReason: "매도가능 수량 초과",
      cashPct: safeRatio,
      overPct: 100 - safeRatio,
      dangerText: `매도가능 ${sellableQuantity.toLocaleString("ko-KR")}주 초과`,
      dangerTitle: `매도가능 수량(${sellableQuantity.toLocaleString("ko-KR")}주)을 초과했습니다`,
      fixLabel: "가능 수량 맞춤",
      fixKind: "fit_max_sell",
      fixQuantity: Math.max(0, sellableQuantity),
    };
  }

  const usedRatio = sellableQuantity > 0 ? Math.min(100, (quantity / sellableQuantity) * 100) : 0;
  return {
    ...base,
    cashPct: usedRatio,
    leftLabel: "보유",
    leftValue: `${holdingQuantity.toLocaleString("ko-KR")}주`,
    rightLabel: "매도가능",
    rightValue: `${sellableQuantity.toLocaleString("ko-KR")}주`,
  };
}
