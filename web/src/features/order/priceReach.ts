import type { OrderSide } from "../../api/generated/OrderSide";
import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { DEFAULT_TRADING_HOURS, secondOfKstDay, type TradingHours } from "../../lib/marketSession";
import { clampPrice, stepPrice, tickSize, withinBounds, type PriceBounds, type TickRule } from "../../lib/tick";
import { priceKindSupported } from "../../orders/order/orderCapabilities";
import { clockText } from "./afterHoursOrder";
import { checkOrder, type OrderCheckContext } from "./orderCheck";
import { REPLAY_LOCKED_TEXT } from "./statusText";

export type Reach = "above" | "below";

export type ReachKind = "limit" | "stop_limit";

export type ReachPlacement =
  | { readonly kind: "limit"; readonly price: number }
  | { readonly kind: "stop_limit"; readonly trigger: number; readonly limit: number };

export interface ReachOrder {
  readonly reach: Reach;
  readonly verb: string;
  readonly order: ReachPlacement;
}

export const DEFAULT_SLACK_TENTHS = 5;
export const MAX_SLACK_TENTHS = 30;

export const UNKNOWN_LAST_PRICE_TEXT = "현재가를 아직 받지 못했습니다";
const SAME_PRICE_TEXT = "현재가와 같은 가격";
const NO_ORDER_ACCOUNT_TEXT = "주문 계좌 없음";
const OUT_OF_BOUNDS_TEXT = "상·하한가를 벗어난 가격";
const OFF_TICK_TEXT = "호가 단위에 맞지 않는 가격";
const UNSUPPORTED_STOP_LIMIT_TEXT = "지원하지 않는 계좌";
const NO_PREVIOUS_CLOSE_TEXT = "전일 종가 없음";
const PREVIOUS_CLOSE_REACHED_TEXT = "전일 종가 기준 이미 도달";
const OVER_BUYING_TEXT = "주문가능 금액 초과";

const STOP_LEAD_SECONDS = 30 * 60;

export function reachOf(price: number, last: number): Reach | null {
  if (price === last) return null;
  return price > last ? "above" : "below";
}

export const requiredReach = (kind: ReachKind, side: OrderSide): Reach => ((kind === "stop_limit") === (side === "buy") ? "above" : "below");

export const reachWord = (reach: Reach): string => (reach === "above" ? "오르면" : "내리면");

export const stopWord = (side: OrderSide): string => reachWord(requiredReach("stop_limit", side));

export function slackLimit(side: OrderSide, trigger: number, slackTenths: number, rule: TickRule, bounds: PriceBounds): number {
  const thousandths = trigger * (side === "buy" ? 1000 + slackTenths : 1000 - slackTenths);
  const tick = tickSize(thousandths / 1000, rule);
  const steps = thousandths / (tick * 1000);
  return clampPrice((side === "buy" ? Math.ceil(steps) : Math.floor(steps)) * tick, bounds);
}

export function slackTenthsOf(side: OrderSide, trigger: number, limit: number, rule: TickRule, bounds: PriceBounds): number {
  const candidates = [DEFAULT_SLACK_TENTHS, ...Array.from({ length: MAX_SLACK_TENTHS + 1 }, (_, tenths) => tenths)];
  const exact = candidates.find((tenths) => slackLimit(side, trigger, tenths, rule, bounds) === limit);
  if (exact !== undefined) return exact;
  const gap = side === "buy" ? limit - trigger : trigger - limit;
  return Math.max(0, Math.min(MAX_SLACK_TENTHS, Math.round((gap * 1000) / trigger)));
}

export interface ReachOrderInput {
  readonly side: OrderSide;
  readonly price: number;
  readonly last: number;
  readonly slackTenths: number;
  readonly rule: TickRule;
  readonly bounds: PriceBounds;
}

export function reachOrder({ side, price, last, slackTenths, rule, bounds }: ReachOrderInput): ReachOrder | null {
  const reach = reachOf(price, last);
  if (reach === null) return null;
  const order: ReachPlacement =
    reach === requiredReach("stop_limit", side)
      ? { kind: "stop_limit", trigger: price, limit: slackLimit(side, price, slackTenths, rule, bounds) }
      : { kind: "limit", price };
  return { reach, verb: `${reachWord(reach)} ${side === "buy" ? "매수" : "매도"}`, order };
}

export const limitPriceOf = (order: ReachPlacement): number => (order.kind === "stop_limit" ? order.limit : order.price);

export type StopLimitGate =
  | { readonly kind: "open"; readonly beforeOpen: boolean }
  | { readonly kind: "closed"; readonly reason: "unsupported" | "hours"; readonly title: string };

export interface StopLimitGateInput {
  readonly now: UnixSeconds;
  readonly closedToday: boolean;
  readonly capabilities: TradingCapabilities;
  readonly hours?: TradingHours;
}

export function stopLimitGate({ now, closedToday, capabilities, hours = DEFAULT_TRADING_HOURS }: StopLimitGateInput): StopLimitGate {
  if (!priceKindSupported(capabilities, "stop_limit")) return { kind: "closed", reason: "unsupported", title: UNSUPPORTED_STOP_LIMIT_TEXT };
  const opensAt = hours.openMinute * 60;
  const from = opensAt - STOP_LEAD_SECONDS;
  const until = hours.closeMinute * 60;
  const second = secondOfKstDay(now);
  if (closedToday || second < from || second >= until) return { kind: "closed", reason: "hours", title: `${clockText(from)}~${clockText(until)}에 가능` };
  return { kind: "open", beforeOpen: second < opensAt };
}

export interface StopBlockInput {
  readonly price: number;
  readonly last: number;
  readonly previousClose: number | null;
  readonly gate: StopLimitGate;
}

export function stopBlock({ price, last, previousClose, gate }: StopBlockInput): string | null {
  if (gate.kind === "closed") return gate.title;
  if (!gate.beforeOpen) return null;
  if (previousClose === null) return NO_PREVIOUS_CLOSE_TEXT;
  return reachOf(price, previousClose) === reachOf(price, last) ? null : PREVIOUS_CLOSE_REACHED_TEXT;
}

export interface ReachBlockInput {
  readonly side: OrderSide;
  readonly price: number;
  readonly last: number | null;
  readonly previousClose: number | null;
  readonly slackTenths: number;
  readonly quantity: number;
  readonly rule: TickRule;
  readonly bounds: PriceBounds;
  readonly gate: StopLimitGate;
  readonly replayLocked: boolean;
  readonly hasAccount: boolean;
  readonly sessionBlock: string | null;
  readonly check: OrderCheckContext;
}

export function reachBlock(input: ReachBlockInput): string | null {
  const { side, price, last, previousClose, quantity, rule, bounds, gate, check } = input;
  if (last === null) return UNKNOWN_LAST_PRICE_TEXT;
  const reach = reachOrder({ ...input, last });
  if (reach === null) return SAME_PRICE_TEXT;
  if (input.replayLocked) return REPLAY_LOCKED_TEXT;
  if (!input.hasAccount) return NO_ORDER_ACCOUNT_TEXT;
  if (input.sessionBlock !== null) return input.sessionBlock;
  if (!withinBounds(price, bounds)) return OUT_OF_BOUNDS_TEXT;
  if (price % tickSize(price, rule) !== 0) return OFF_TICK_TEXT;
  const stopped = reach.order.kind === "stop_limit" ? stopBlock({ price, last, previousClose, gate }) : null;
  if (stopped !== null) return stopped;
  const { block } = checkOrder({ side, orderType: reach.order.kind, price: limitPriceOf(reach.order), quantity }, check);
  if (block === null) return null;
  if (block.kind === "over_sellable") return `매도가능 ${(check.sellable ?? 0).toLocaleString("ko-KR")}주`;
  if (block.kind === "over_limit" && check.buying?.funding !== "credit") return OVER_BUYING_TEXT;
  return block.label;
}

export function clampOrderDrag(kind: ReachKind, side: OrderSide, price: number, last: number, rule: TickRule): number {
  return requiredReach(kind, side) === "above" ? Math.max(price, stepPrice(last, 1, rule)) : Math.min(price, stepPrice(last, -1, rule));
}

export interface PriceLabel {
  readonly y: number;
  readonly width: number;
}

const LABEL_BASE_SHIFT = 20;
const LABEL_GAP = 6;
const LABEL_NEAR = 26;

export function labelShifts(labels: readonly PriceLabel[]): number[] {
  const placed: { y: number; end: number }[] = [];
  return labels.map(({ y, width }) => {
    const shift = placed.reduce((at, other) => (Math.abs(other.y - y) < LABEL_NEAR ? Math.max(at, other.end + LABEL_GAP) : at), LABEL_BASE_SHIFT);
    placed.push({ y, end: shift + width });
    return shift;
  });
}
