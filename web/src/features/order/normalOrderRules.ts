import type { OrderFunding } from "../../api/generated/contract/OrderFunding";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { OrderType } from "../../api/generated/OrderType";
import { tickSize, type PriceBounds, type TickRule } from "../../lib/tick";
import { AMOUNT_UNIT_WON } from "../../layout/windows/orderSettings";
import { formatWon } from "../market-window/format";
import { FUNDING_LABEL } from "../../orders/order/funds";
import { FIX_LABEL, isEntryBlock, type OrderBlock, type OrderCheck, type OrderFix, type OrderUsage } from "./orderCheck";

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

export interface LimitStripModel {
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
  readonly fix: OrderFix | null;
}

export function formatManCompact(won: number): string {
  const man = Math.floor(won / AMOUNT_UNIT_WON);
  return man >= 1 ? `${man.toLocaleString("ko-KR")}만` : formatWon(won);
}

const percentOf = (part: number, total: number): number => (part / total) * 100;

function fixLabelOf(fix: OrderFix | null, side: OrderSide): string | null {
  if (fix === null) return null;
  if (fix.kind === "fit_quantity") return side === "buy" ? "최대로 맞추기" : "가능 수량 맞춤";
  return FIX_LABEL[fix.kind];
}

function dangerTextOf(block: OrderBlock, usage: OrderUsage | null): string {
  if (block.kind === "over_limit" && usage !== null) return `한도 초과 · ${formatManCompact(usage.over)} 부족`;
  if (block.kind === "over_sellable" && usage !== null) return `매도가능 ${usage.limit.toLocaleString("ko-KR")}주 초과`;
  return block.label;
}

function idleLabels(check: OrderCheck, side: OrderSide, funding: OrderFunding, holdingQuantity: number) {
  const { usage } = check;
  if (side === "sell") {
    return { leftLabel: "보유", leftValue: `${holdingQuantity.toLocaleString("ko-KR")}주`, rightLabel: "매도가능", rightValue: `${(usage?.limit ?? 0).toLocaleString("ko-KR")}주` };
  }
  if (usage === null) return { leftLabel: FUNDING_LABEL[funding], leftValue: "-", rightLabel: "한도", rightValue: "-" };
  if (funding === "credit") {
    return { leftLabel: "신용", leftValue: formatManCompact(check.requiredAmount), rightLabel: "신용 한도", rightValue: formatManCompact(usage.limit) };
  }
  return {
    leftLabel: "현금",
    leftValue: formatManCompact(usage.cashLimit),
    rightLabel: usage.limit > usage.cashLimit ? "미수 포함" : "한도",
    rightValue: formatManCompact(usage.limit),
  };
}

export function buildLimitStripModel({
  check,
  side,
  funding,
  holdingQuantity,
}: {
  readonly check: OrderCheck;
  readonly side: OrderSide;
  readonly funding: OrderFunding;
  readonly holdingQuantity: number;
}): LimitStripModel {
  const { usage } = check;
  const total = usage === null ? 1 : Math.max(usage.limit, usage.within + usage.margin + usage.over, 1);
  const block = isEntryBlock(check.block) ? null : check.block;
  const wholeBlock = block !== null && (block.kind === "nxt_not_traded" || block.kind === "credit_ineligible");
  const bars = wholeBlock || usage === null
    ? { cashPct: 0, marginPct: 0, overPct: wholeBlock ? 100 : 0 }
    : { cashPct: percentOf(usage.within, total), marginPct: percentOf(usage.margin, total), overPct: percentOf(usage.over, total) };
  const labels = block === null ? idleLabels(check, side, funding, holdingQuantity) : { leftLabel: "", leftValue: "", rightLabel: "", rightValue: "" };
  return {
    ...bars,
    ...labels,
    sellMode: side === "sell",
    dangerText: block === null ? null : dangerTextOf(block, usage),
    dangerTitle: block === null ? null : block.text,
    fixLabel: block === null ? null : fixLabelOf(block.fix, side),
    fix: block === null ? null : block.fix,
  };
}
