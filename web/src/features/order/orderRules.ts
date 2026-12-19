import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import { formatPrice } from "../../lib/format";
import { SIDE_LABEL } from "../../lib/orderSide";
import { cashMarginLimit, type CreditFundsState } from "../../orders/order/funds";
import { CREDIT_INELIGIBLE_TEXT, overLimitText } from "./orderCheck";
import type { PendingState, PendingWrite } from "./pendingWrites";

export const HIGH_VALUE_WON = 100_000_000;

export const orderAmount = (price: number, quantity: number): number => price * quantity;

export const needsHighValueConfirm = (price: number, quantity: number): boolean => orderAmount(price, quantity) >= HIGH_VALUE_WON;

export const orderSideLabel = (side: OrderSide, credit = false): string => (credit ? `신용 ${SIDE_LABEL[side]}` : SIDE_LABEL[side]);

export const orderCountOf = (groups: readonly { readonly orders: readonly unknown[] }[]): number => groups.reduce((sum, group) => sum + group.orders.length, 0);

export interface PriceGroup {
  readonly side: OrderSide;
  readonly price: number;
  readonly quantity: number;
  readonly orders: readonly TradingOpenOrder[];
  readonly pending?: PendingState;
  readonly failed?: true;
}

export const groupKey = (side: OrderSide, price: number): string => `${side}:${price}`;

export const isAfterHoursOrder = (order: TradingOpenOrder): boolean => order.afterHours !== undefined;

export const openOrderPriceText = (order: TradingOpenOrder, won = "원"): string =>
  isAfterHoursOrder(order) ? "종가" : `${formatPrice(order.price, false)}${won}`;

export interface OrderSet {
  readonly orders: readonly TradingOpenOrder[];
  readonly writes: readonly PendingWrite[];
}

export interface AfterHoursSplit {
  readonly regular: OrderSet;
  readonly afterHours: OrderSet;
}

export function splitAfterHours(orders: readonly TradingOpenOrder[], writes: readonly PendingWrite[]): AfterHoursSplit {
  const afterHoursNos = new Set([
    ...orders.filter(isAfterHoursOrder).map((order) => order.orderNo),
    ...writes.flatMap((write) => (write.kind === "placed" && isAfterHoursOrder(write.order) ? [write.order.orderNo] : [])),
  ]);
  const isAfterHoursWrite = (write: PendingWrite): boolean => {
    switch (write.kind) {
      case "sending":
        return write.afterHours !== undefined;
      case "placed":
        return isAfterHoursOrder(write.order);
      case "canceling":
      case "modifying":
      case "failed":
      case "gone":
        return afterHoursNos.has(write.orderNo);
      case "canceling-price":
        return false;
    }
  };
  return {
    regular: { orders: orders.filter((order) => !isAfterHoursOrder(order)), writes: writes.filter((write) => !isAfterHoursWrite(write)) },
    afterHours: { orders: orders.filter(isAfterHoursOrder), writes: writes.filter(isAfterHoursWrite) },
  };
}

export interface PriceKey {
  readonly side: OrderSide;
  readonly price: number;
}

export type CancelPlan =
  | { readonly kind: "empty" }
  | { readonly kind: "ready"; readonly targets: readonly PriceGroup[]; readonly orderCount: number; readonly sendingQuantity: number };

export function planCancel(groups: ReadonlyMap<string, PriceGroup>, writes: readonly PendingWrite[], code: string, keys: readonly PriceKey[]): CancelPlan {
  const targets = keys.flatMap((key) => {
    const group = groups.get(groupKey(key.side, key.price));
    return group !== undefined && (group.orders.length > 0 || group.pending === "sending") ? [group] : [];
  });
  if (targets.length === 0) return { kind: "empty" };
  const sending = writes.flatMap((write) => (write.kind === "sending" && write.code === code && targets.some((at) => at.side === write.side && at.price === write.price) ? [write] : []));
  return { kind: "ready", targets, orderCount: orderCountOf(targets) + sending.length, sendingQuantity: sending.reduce((sum, write) => sum + write.quantity, 0) };
}

export function groupOpenOrders(orders: readonly TradingOpenOrder[], code: string): ReadonlyMap<string, PriceGroup> {
  const byKey = new Map<string, TradingOpenOrder[]>();
  for (const order of orders) {
    if (order.code !== code || !(order.openQuantity > 0)) continue;
    const key = groupKey(order.side, order.price);
    byKey.set(key, [...(byKey.get(key) ?? []), order]);
  }
  return new Map([...byKey].map(([key, group]) => {
    const sorted = [...group].sort((a, b) => a.orderNo.localeCompare(b.orderNo));
    const [first] = sorted;
    return [key, { side: first!.side, price: first!.price, quantity: sorted.reduce((sum, order) => sum + order.openQuantity, 0), orders: sorted }];
  }));
}

const PENDING_RANK: Readonly<Record<PendingState, number>> = { sending: 3, canceling: 2, modifying: 1 };

const strongest = (a: PendingState | undefined, b: PendingState): PendingState => (a === undefined || PENDING_RANK[b] > PENDING_RANK[a] ? b : a);

export function groupWithPending(orders: readonly TradingOpenOrder[], writes: readonly PendingWrite[], code: string): ReadonlyMap<string, PriceGroup> {
  const mine = writes.filter((write) => write.code === code);
  const gone = new Set(mine.flatMap((write) => write.kind === "gone" ? [write.orderNo] : []));
  const listed = new Set(orders.map((order) => order.orderNo));
  const visible = [
    ...orders.filter((order) => !gone.has(order.orderNo)),
    ...mine.flatMap((write) => write.kind === "placed" && !listed.has(write.order.orderNo) && !gone.has(write.order.orderNo) ? [write.order] : []),
  ];
  const groups = new Map(groupOpenOrders(visible, code));
  const mark = (key: string, state: PendingState) => {
    const group = groups.get(key);
    if (group) groups.set(key, { ...group, pending: strongest(group.pending, state) });
  };
  const keyOfOrder = (orderNo: string): string | null => {
    const order = visible.find((candidate) => candidate.orderNo === orderNo);
    return order ? groupKey(order.side, order.price) : null;
  };
  for (const write of mine) {
    if (write.kind === "canceling" || write.kind === "modifying") {
      const key = keyOfOrder(write.orderNo);
      if (key !== null) mark(key, write.kind);
    } else if (write.kind === "canceling-price") mark(groupKey(write.side, write.price), "canceling");
  }
  const sendingOnly = new Map<string, PriceGroup>();
  for (const write of mine) {
    if (write.kind !== "sending") continue;
    const key = groupKey(write.side, write.price);
    if (groups.has(key)) continue;
    const sent = sendingOnly.get(key);
    sendingOnly.set(key, { side: write.side, price: write.price, quantity: (sent?.quantity ?? 0) + write.quantity, orders: [], pending: "sending" });
  }
  for (const [key, group] of sendingOnly) groups.set(key, group);
  for (const write of mine) {
    if (write.kind !== "failed") continue;
    const key = keyOfOrder(write.orderNo);
    const group = key === null ? undefined : groups.get(key);
    if (key !== null && group) groups.set(key, { ...group, failed: true });
  }
  return groups;
}

export interface SideTotal {
  readonly quantity: number;
  readonly count: number;
}

export function sideTotal(groups: ReadonlyMap<string, PriceGroup>, side: OrderSide): SideTotal {
  let quantity = 0;
  let count = 0;
  for (const group of groups.values()) if (group.side === side && group.pending !== "sending") {
    quantity += group.quantity;
    count += group.orders.length;
  }
  return { quantity, count };
}

export type DragSource =
  | { readonly kind: "chip"; readonly group: PriceGroup }
  | { readonly kind: "order"; readonly order: TradingOpenOrder }
  | { readonly kind: "total"; readonly side: OrderSide; readonly groups: readonly PriceGroup[] };

export type DragTarget =
  | { readonly kind: "cell"; readonly side: OrderSide; readonly price: number; readonly rowKey?: string }
  | { readonly kind: "ladder" }
  | { readonly kind: "origin" }
  | { readonly kind: "outside" };

export function sameDragTarget(a: DragTarget, b: DragTarget): boolean {
  if (a.kind !== "cell" || b.kind !== "cell") return a.kind === b.kind;
  return a.side === b.side && a.price === b.price && a.rowKey === b.rowKey;
}

export type DragOutcome =
  | { readonly kind: "modify"; readonly price: number }
  | { readonly kind: "cancel" }
  | { readonly kind: "unsupported" }
  | { readonly kind: "abort" };

export interface DragJudgement {
  readonly source: DragSource;
  readonly target: DragTarget;
  readonly escaped: boolean;
  readonly canModify: boolean;
}

export const dragSide = (source: DragSource): OrderSide =>
  source.kind === "chip" ? source.group.side : source.kind === "order" ? source.order.side : source.side;

export const dragQuantity = (source: DragSource): number =>
  source.kind === "chip" ? source.group.quantity : source.kind === "order" ? source.order.openQuantity : source.groups.reduce((sum, group) => sum + group.quantity, 0);

export const dragOrderCount = (source: DragSource): number =>
  source.kind === "chip" ? source.group.orders.length : source.kind === "order" ? 1 : source.groups.reduce((sum, group) => sum + group.orders.length, 0);

export const movingGroups = (groups: readonly PriceGroup[], to: number): readonly PriceGroup[] => groups.filter((group) => group.price !== to && group.orders.length > 0);

export type AmendAllPlan =
  | { readonly kind: "empty" }
  | { readonly kind: "ready"; readonly orders: readonly TradingOpenOrder[] };

export function planAmendAll(groups: ReadonlyMap<string, PriceGroup>, writes: readonly PendingWrite[], code: string, side: OrderSide, to: number, only?: ReadonlySet<string>): AmendAllPlan {
  const mine = writes.filter((write) => write.code === code);
  const busy = new Set(mine.flatMap((write) => write.kind === "canceling" || write.kind === "modifying" ? [write.orderNo] : []));
  const canceledPrices = new Set(mine.flatMap((write) => write.kind === "canceling-price" && write.side === side ? [write.price] : []));
  const orders = [...groups.values()]
    .filter((group) => group.side === side && group.price !== to && !canceledPrices.has(group.price))
    .sort((a, b) => b.price - a.price)
    .flatMap((group) => group.orders)
    .filter((order) => !busy.has(order.orderNo) && (only === undefined || only.has(order.orderNo)));
  return orders.length > 0 ? { kind: "ready", orders } : { kind: "empty" };
}

export function judgeDrag({ source, target, escaped, canModify }: DragJudgement): DragOutcome {
  if (escaped) return { kind: "abort" };
  if (target.kind === "outside") return { kind: "cancel" };
  if (source.kind === "total") {
    const moves = target.kind === "cell" && target.side === source.side && movingGroups(source.groups, target.price).length > 0;
    if (!moves) return { kind: "abort" };
    return canModify ? { kind: "modify", price: target.price } : { kind: "unsupported" };
  }
  const { side, price } = source.kind === "chip" ? source.group : source.order;
  if (target.kind === "cell" && target.side === side && target.price !== price) {
    return canModify ? { kind: "modify", price: target.price } : { kind: "unsupported" };
  }
  return { kind: "abort" };
}

export const previewText = (side: OrderSide, quantity: number): string => `${SIDE_LABEL[side]} ${quantity}`;

export function typedQuantity(input: string): number {
  const typed = Number(input);
  return Number.isFinite(typed) && typed > 0 ? Math.floor(typed) : 0;
}

export const quantityForAmount = (amount: number, price: number | null): number | null => (price !== null && price > 0 ? Math.floor(amount / price) : null);

export const RATIO_PRESETS = [
  { percent: 25, label: "25%" },
  { percent: 50, label: "50%" },
  { percent: 75, label: "75%" },
  { percent: 100, label: "전량" },
] as const;

export type BuyRatioPercent = (typeof RATIO_PRESETS)[number]["percent"];

const BUY_RATIO_LABEL: Readonly<Record<BuyRatioPercent, string>> = {
  25: "25%",
  50: "50%",
  75: "75%",
  100: "전량",
};

export function buyRatioLabel(percent: BuyRatioPercent): string {
  return BUY_RATIO_LABEL[percent];
}

export function quantityForRatio(baseQuantity: number, percent: number): number {
  const whole = Math.floor(baseQuantity);
  if (!(whole > 0) || !(percent > 0)) return 0;
  return percent >= 100 ? whole : Math.floor((whole * percent) / 100);
}

export interface BuyingPower {
  readonly funding: OrderFunding;
  readonly amount: number;
  readonly marginAmount: number | null;
  readonly cashAmount: number;
  readonly creditEligible: boolean;
  readonly creditUnavailableReason: string | null;
}

export interface CashReserveBasis {
  readonly fetchedSeq: number;
  readonly reserved: number;
}

export interface Capacity {
  readonly sellableQuantity: number | null;
  readonly buying: BuyingPower | null;
  readonly cashBuying?: BuyingPower | null;
  readonly creditBuying?: BuyingPower | null;
  readonly cashReserveBasis?: CashReserveBasis;
}

export function deductOrderable(orderable: TradingOrderable | null, reserved: number): TradingOrderable | null {
  if (orderable === null || !(reserved > 0)) return orderable;
  const hadMargin = cashMarginLimit(orderable).marginAvailable;
  const cashAmount = Math.max(0, orderable.cashAmount - reserved);
  const cashQuantity = orderable.price > 0 ? Math.floor(cashAmount / orderable.price) : 0;
  const marginAmount = orderable.marginAmount === null ? null : hadMargin ? orderable.marginAmount : cashAmount;
  const marginQuantity = orderable.marginQuantity === null ? null : hadMargin ? orderable.marginQuantity : cashQuantity;
  const amount = hadMargin && marginAmount !== null ? marginAmount : cashAmount;
  const quantity = hadMargin && marginQuantity !== null ? marginQuantity : cashQuantity;
  return { ...orderable, amount, quantity, cashAmount, cashQuantity, marginAmount, marginQuantity };
}

export function deductBuyingPower(buying: BuyingPower | null, reserved: number): BuyingPower | null {
  if (buying === null || buying.funding === "credit" || !(reserved > 0)) return buying;
  const cashAmount = Math.max(0, buying.cashAmount - reserved);
  const amount = buying.funding === "cash" || buying.marginAmount === null ? cashAmount : buying.amount;
  return { ...buying, amount, cashAmount };
}

export function buyingForOrder(capacity: Capacity, credit: boolean): BuyingPower | null {
  if (credit) {
    if (capacity.creditBuying !== undefined) return capacity.creditBuying;
    return capacity.buying?.funding === "credit" ? capacity.buying : null;
  }
  if (capacity.cashBuying !== undefined) return capacity.cashBuying;
  return capacity.buying !== null && capacity.buying.funding !== "credit" ? capacity.buying : null;
}

export function buyingPowerOf(
  funding: OrderFunding,
  orderable: TradingOrderable | null,
  credit: CreditFundsState,
): BuyingPower | null {
  if (funding !== "credit") {
    if (orderable === null) return null;
    const limit = cashMarginLimit(orderable);
    return {
      funding,
      amount: funding === "cash" ? orderable.cashAmount : limit.amount,
      marginAmount: limit.marginAvailable ? limit.amount : null,
      cashAmount: orderable.cashAmount,
      creditEligible: true,
      creditUnavailableReason: null,
    };
  }
  switch (credit.kind) {
    case "loading":
      return null;
    case "unavailable":
      return {
        funding: "credit",
        amount: 0,
        marginAmount: null,
        cashAmount: 0,
        creditEligible: false,
        creditUnavailableReason: credit.reason,
      };
    case "ready": {
      const amount = credit.data.eligible ? credit.data.amount : 0;
      return {
        funding: "credit",
        amount,
        marginAmount: null,
        cashAmount: 0,
        creditEligible: credit.data.eligible,
        creditUnavailableReason: credit.data.eligible ? null : (credit.data.reason ?? CREDIT_INELIGIBLE_TEXT),
      };
    }
  }
}

export function buyQuantityForRatio(price: number, amount: number, percent: number): number {
  if (!(price > 0) || !(amount > 0) || !(percent > 0)) return 0;
  const budget = percent >= 100 ? amount : Math.floor((amount * percent) / 100);
  return Math.floor(budget / price);
}

export function orderQuantityForPrice(
  side: OrderSide,
  price: number,
  quantity: number,
  buying: BuyingPower | null,
  buyRatio: BuyRatioPercent | null,
): number {
  if (side === "buy" && buyRatio !== null && buying !== null) return buyQuantityForRatio(price, buying.amount, buyRatio);
  return quantity;
}

export type QuantityDisplay =
  | { readonly kind: "fixed"; readonly text: string }
  | {
      readonly kind: "buyRatio";
      readonly text: string;
      readonly source: "hover" | "reference";
      readonly price: number;
      readonly quantity: number;
    };

export function resolveQuantityDisplay({
  input,
  buyRatio,
  buying,
  referencePrice,
  hoveredPrice,
}: {
  readonly input: string;
  readonly buyRatio: BuyRatioPercent | null;
  readonly buying: BuyingPower | null;
  readonly referencePrice: number | null;
  readonly hoveredPrice: number | null;
}): QuantityDisplay {
  if (buyRatio === null || buying === null) return { kind: "fixed", text: input };
  const fromHover = hoveredPrice !== null && hoveredPrice > 0;
  const price = fromHover ? hoveredPrice : referencePrice;
  if (price === null || !(price > 0)) return { kind: "fixed", text: input };
  const quantity = buyQuantityForRatio(price, buying.amount, buyRatio);
  return {
    kind: "buyRatio",
    text: String(quantity),
    source: fromHover ? "hover" : "reference",
    price,
    quantity,
  };
}

const addedAmountProblem = (added: number, buying: BuyingPower | null): string | null =>
  buying !== null && added > buying.amount ? `정정으로 늘어난 ${added.toLocaleString("ko-KR")}원이 ${overLimitText(buying)}` : null;

export const modifyBuyProblem = (fromPrice: number, toPrice: number, openQuantity: number, buying: BuyingPower | null): string | null =>
  addedAmountProblem(Math.max(0, toPrice - fromPrice) * openQuantity, buying);

export const amendAllBuyProblem = (orders: readonly TradingOpenOrder[], toPrice: number, buying: BuyingPower | null): string | null =>
  addedAmountProblem(orders.reduce((sum, order) => sum + Math.max(0, toPrice - order.price) * order.openQuantity, 0), buying);

export function amendBuyProblem(orders: readonly TradingOpenOrder[], toPrice: number, capacity: Capacity): string | null {
  const cashOrders = orders.filter((order) => !order.credit);
  const creditOrders = orders.filter((order) => order.credit);
  return (
    amendAllBuyProblem(cashOrders, toPrice, buyingForOrder(capacity, false)) ??
    amendAllBuyProblem(creditOrders, toPrice, buyingForOrder(capacity, true))
  );
}
