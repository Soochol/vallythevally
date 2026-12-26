import type { OrderSide } from "../../api/generated/OrderSide";
import type { OrderType } from "../../api/generated/OrderType";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { BuyingPower } from "./orderRules";
import { REJECT_TEXT } from "./statusText";

export const CREDIT_INELIGIBLE_TEXT = "이 종목은 신용으로 살 수 없습니다";
export const ENTER_QUANTITY_TEXT = "수량을 입력하세요";
export const ENTER_PRICE_TEXT = "가격을 입력하세요";
export const NO_BUYABLE_QUANTITY_TEXT = "살 수 있는 수량이 없습니다";
export const NO_CLOSE_PRICE_TEXT = "종가를 확인하지 못했습니다";

export const FIX_LABEL = {
  route_sor: "SOR 변경",
  funding_cash: "현금 전환",
  funding_cash_margin: "현금+미수로 바꾸기",
} as const;

export const AFTER_HOURS_CLOSE_ENTRY = "after_hours_close";

export type OrderEntryType = OrderType | typeof AFTER_HOURS_CLOSE_ENTRY;

export interface OrderEntry {
  readonly side: OrderSide;
  readonly orderType: OrderEntryType;
  readonly price: number | null;
  readonly quantity: number;
}

export interface OrderQuotes {
  readonly ask1: number | null;
  readonly bid1: number | null;
  readonly upperLimit: number | null;
  readonly referencePrice: number | null;
}

export interface OrderCheckContext {
  readonly buying: BuyingPower | null;
  readonly sellable: number | null;
  readonly nxtNotTraded: boolean;
  readonly quotes?: OrderQuotes;
}

export interface PricedEntry extends OrderEntry {
  readonly orderType: "limit" | typeof AFTER_HOURS_CLOSE_ENTRY;
}

export type OrderFix =
  | { readonly kind: "route_sor" }
  | { readonly kind: "funding_cash" }
  | { readonly kind: "funding_cash_margin" }
  | { readonly kind: "fit_quantity"; readonly quantity: number };

export type OrderBlockKind = "nxt_not_traded" | "credit_ineligible" | "no_price" | "no_close" | "no_quantity" | "over_limit" | "over_sellable";

export interface OrderBlock {
  readonly kind: OrderBlockKind;
  readonly label: string;
  readonly text: string;
  readonly fix: OrderFix | null;
}

export interface OrderCheck {
  readonly evaluationPrice: number;
  readonly requiredAmount: number;
  readonly maxQuantity: number | null;
  readonly margin: number;
  readonly block: OrderBlock | null;
}

export type CheckPricedOrder = (entry: PricedEntry) => OrderCheck;

const NO_QUOTES: OrderQuotes = { ask1: null, bid1: null, upperLimit: null, referencePrice: null };

const positive = (value: number | null): number | null => (value !== null && value > 0 ? value : null);

export function fillPrice(side: OrderSide, orderType: OrderEntryType, price: number | null, quotes: OrderQuotes = NO_QUOTES): number {
  if (orderType === "limit" || orderType === "stop_limit" || orderType === AFTER_HOURS_CLOSE_ENTRY) return positive(price) ?? 0;
  return positive(side === "buy" ? quotes.ask1 : quotes.bid1) ?? positive(quotes.referencePrice) ?? 0;
}

export function evaluationPrice(side: OrderSide, orderType: OrderEntryType, price: number | null, quotes: OrderQuotes = NO_QUOTES): number {
  const reserved = orderType === "market" && side === "buy" ? positive(quotes.upperLimit) : null;
  return reserved ?? fillPrice(side, orderType, price, quotes);
}

export const sellableQuantity = (holding: TradingHolding | null, sellOrdered: number): number =>
  holding === null ? 0 : Math.max(0, Math.min(holding.sellableQuantity, holding.quantity - sellOrdered));

const LIMIT_NAME: Readonly<Record<BuyingPower["funding"], string>> = { cash: "현금 한도", cash_margin: "현금+미수 한도", credit: "신용 한도" };

export const overLimitText = (buying: BuyingPower): string =>
  `${LIMIT_NAME[buying.funding]} ${buying.amount.toLocaleString("ko-KR")}원을 넘습니다`;

const creditIneligible = (buying: BuyingPower): boolean => buying.funding === "credit" && !buying.creditEligible;

function maxBuyQuantity(buying: BuyingPower | null, price: number): number | null {
  if (buying === null || !(price > 0)) return null;
  if (creditIneligible(buying)) return 0;
  return Math.floor(buying.amount / price);
}

function buyMargin(buying: BuyingPower | null, price: number, required: number): number {
  if (buying === null || !(price > 0) || buying.funding === "credit") return 0;
  return Math.max(0, Math.min(required, buying.amount) - buying.cashAmount);
}

function overLimitBlock(buying: BuyingPower, maxQuantity: number, required: number): OrderBlock {
  const cashMarginFits = buying.funding === "cash" && buying.marginAmount !== null && required <= buying.marginAmount;
  return {
    kind: "over_limit",
    label: buying.funding === "credit" ? "신용 한도 초과" : "주문 가능 한도 초과",
    text: `${overLimitText(buying)} · ${maxQuantity > 0 ? `최대 ${maxQuantity.toLocaleString("ko-KR")}` : NO_BUYABLE_QUANTITY_TEXT}`,
    fix: cashMarginFits ? { kind: "funding_cash_margin" } : maxQuantity > 0 ? { kind: "fit_quantity", quantity: maxQuantity } : null,
  };
}

const NO_CLOSE_BLOCK: OrderBlock = { kind: "no_close", label: NO_CLOSE_PRICE_TEXT, text: NO_CLOSE_PRICE_TEXT, fix: null };

export const afterHoursPriceBlock = (price: number | null): OrderBlock | null => (positive(price) === null ? NO_CLOSE_BLOCK : null);

function blockOf(entry: OrderEntry, context: OrderCheckContext, price: number, maxQuantity: number | null, required: number): OrderBlock | null {
  const { buying, sellable } = context;
  const buy = entry.side === "buy";
  if (context.nxtNotTraded && entry.orderType !== AFTER_HOURS_CLOSE_ENTRY && entry.orderType !== "stop_limit") return { kind: "nxt_not_traded", label: "NXT 미거래 종목", text: REJECT_TEXT.nxt_unavailable, fix: { kind: "route_sor" } };
  if (buy && buying !== null && creditIneligible(buying)) {
    return { kind: "credit_ineligible", label: "신용 불가 종목", text: buying.creditUnavailableReason ?? CREDIT_INELIGIBLE_TEXT, fix: { kind: "funding_cash" } };
  }
  if ((entry.orderType === "limit" || entry.orderType === "stop_limit") && positive(entry.price) === null) return { kind: "no_price", label: ENTER_PRICE_TEXT, text: ENTER_PRICE_TEXT, fix: null };
  if (entry.orderType === AFTER_HOURS_CLOSE_ENTRY) {
    const noClose = afterHoursPriceBlock(entry.price);
    if (noClose !== null) return noClose;
  }
  if (!(entry.quantity > 0)) return { kind: "no_quantity", label: ENTER_QUANTITY_TEXT, text: ENTER_QUANTITY_TEXT, fix: null };
  if (buy) {
    if (buying === null || !(price > 0) || required <= buying.amount) return null;
    return overLimitBlock(buying, maxQuantity ?? 0, required);
  }
  if (sellable === null || entry.quantity <= sellable) return null;
  return {
    kind: "over_sellable",
    label: "매도가능 수량 초과",
    text: `매도 가능 수량(${sellable.toLocaleString("ko-KR")})을 넘습니다`,
    fix: sellable > 0 ? { kind: "fit_quantity", quantity: sellable } : null,
  };
}

export function checkOrder(entry: OrderEntry, context: OrderCheckContext): OrderCheck {
  const buy = entry.side === "buy";
  const price = evaluationPrice(entry.side, entry.orderType, entry.price, context.quotes);
  const quantity = Math.max(0, entry.quantity);
  const requiredAmount = buy ? price * quantity : 0;
  const maxQuantity = buy ? maxBuyQuantity(context.buying, price) : context.sellable;
  const margin = buy ? buyMargin(context.buying, price, requiredAmount) : 0;
  return {
    evaluationPrice: price,
    requiredAmount,
    maxQuantity,
    margin,
    block: blockOf(entry, context, price, maxQuantity, requiredAmount),
  };
}

export const isEntryBlock = (block: OrderBlock | null): boolean => block !== null && (block.kind === "no_price" || block.kind === "no_close" || block.kind === "no_quantity");

export type PreviewTone = "over" | "margin";

export function previewTone(check: OrderCheck): PreviewTone | null {
  if (check.block !== null && !isEntryBlock(check.block)) return "over";
  return check.margin > 0 ? "margin" : null;
}
