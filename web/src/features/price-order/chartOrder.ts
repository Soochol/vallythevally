import type { OrderSide } from "../../api/generated/OrderSide";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { OrderEntries, OrderEntry } from "../../layout/windows/orderEntries";
import { AMOUNT_UNIT_WON } from "../../layout/windows/orderSettings";
import { formatShares, formatWon } from "../../lib/format";
import { SIDE_LABEL } from "../../lib/orderSide";
import type { Rect } from "../../ui/position";
import { type BuyRatioPercent, isAfterHoursOrder, isStopOrder, orderQuantityForPrice, type PriceGroup, quantityForAmount, typedQuantity } from "../order/orderRules";
import type { PendingState } from "../order/pendingWrites";
import { DEFAULT_SLACK_TENTHS, limitPriceOf, type ReachBlockInput, type ReachOrder, reachBlock, reachOrder, reachWord, requiredReach } from "../order/priceReach";

export const DEFAULT_CHART_QUANTITY = 10;

export interface PriceRequest {
  readonly seq: number;
  readonly price: number;
  readonly anchor: Rect;
}

export function startingQuantity(entries: OrderEntries, code: string, keepLastEntry: boolean): number {
  if (!keepLastEntry) return DEFAULT_CHART_QUANTITY;
  const latest = Object.entries(entries)
    .filter(([key]) => key.endsWith(`|${code}`))
    .reduce<OrderEntry | null>((best, [, entry]) => (best === null || entry.usedAt > best.usedAt ? entry : best), null);
  return latest?.quantity ?? DEFAULT_CHART_QUANTITY;
}

export interface PriceDraft {
  readonly seq: number;
  readonly price: number;
  readonly input: string;
  readonly amountMan: number | null;
  readonly buyRatio: BuyRatioPercent | null;
  readonly slackTenths: number;
}

export const openDraft = (request: PriceRequest, quantity: number): PriceDraft => ({
  seq: request.seq,
  price: request.price,
  input: String(quantity),
  amountMan: null,
  buyRatio: null,
  slackTenths: DEFAULT_SLACK_TENTHS,
});

export const draftInput = ({ input, amountMan, price }: PriceDraft): string =>
  amountMan === null ? input : String(quantityForAmount(amountMan * AMOUNT_UNIT_WON, price) ?? 0);

export const draftQuantity = (draft: PriceDraft): number => typedQuantity(draftInput(draft));

export interface SideView {
  readonly side: OrderSide;
  readonly label: string;
  readonly detail: string;
  readonly reach: ReachOrder | null;
  readonly blocked: boolean;
}

export type SideInput = ReachBlockInput & { readonly buyRatio: BuyRatioPercent | null };

export function sideView({ buyRatio, ...input }: SideInput): SideView {
  const { side, last } = input;
  const reach = last === null ? null : reachOrder({ ...input, last });
  const price = reach === null ? input.price : limitPriceOf(reach.order);
  const quantity = orderQuantityForPrice(side, price, input.quantity, input.check.buying, buyRatio);
  const block = reachBlock({ ...input, quantity });
  const until = reach?.order.kind === "stop_limit" ? "까지" : "";
  return {
    side,
    label: reach?.verb ?? SIDE_LABEL[side],
    detail: block ?? `${formatShares(quantity)} · ${formatWon(quantity * price)}${until}`,
    reach,
    blocked: block !== null,
  };
}

export interface ChartOrderLine {
  readonly order: TradingOpenOrder;
  readonly price: number;
  readonly label: string;
  readonly pending?: PendingState;
}

export const isChartOrder = (order: TradingOpenOrder, code: string): boolean => order.code === code && !isAfterHoursOrder(order);

const lineLabel = (order: TradingOpenOrder): string =>
  `${reachWord(requiredReach(isStopOrder(order) ? "stop_limit" : "limit", order.side))} ${SIDE_LABEL[order.side]} ${formatShares(order.openQuantity)}`;

export const chartOrderLines = (...books: readonly ReadonlyMap<string, PriceGroup>[]): ChartOrderLine[] =>
  books
    .flatMap((book) => [...book.values()].flatMap((group) => group.orders.map((order) => ({ order, price: group.price, label: lineLabel(order), pending: group.pending }))))
    .sort((a, b) => a.order.orderNo.localeCompare(b.order.orderNo));
