import type { OrderSide } from "../../api/generated/OrderSide";
import type { OrderType } from "../../api/generated/OrderType";
import { tickSize, type PriceBounds, type TickRule } from "../../lib/tick";
import { AMOUNT_UNIT_WON } from "../../layout/windows/orderSettings";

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
