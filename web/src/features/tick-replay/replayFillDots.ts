import type { OrderSide } from "../../api/generated/OrderSide";
import { FILL_CLOCK_NOTE, type FillClock, type ReplayFill } from "../../journal/replayFills";
import { formatReplayClock } from "../../replay/replayModel";
import type { SecondRange } from "./replayTimeline";

export type FillDotSides = OrderSide | "both";

export interface FillDot {
  readonly second: number;
  readonly sides: FillDotSides;
  readonly label: string;
}

export const MAX_DOT_HIT_PX = 14;
export const MIN_DOT_HIT_PX = 1;

const SIDE_LABEL: Readonly<Record<OrderSide, string>> = { buy: "매수", sell: "매도" };

export function fillDots(fills: readonly ReplayFill[], range: SecondRange, clock: FillClock): readonly FillDot[] {
  const bySecond = new Map<number, ReplayFill[]>();
  for (const fill of fills) {
    if (fill.secondOfDay < range.startSec || fill.secondOfDay >= range.endSec) continue;
    const second = Math.floor(fill.secondOfDay);
    const group = bySecond.get(second);
    if (group === undefined) bySecond.set(second, [fill]);
    else group.push(fill);
  }
  const note = FILL_CLOCK_NOTE[clock];
  return [...bySecond.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([second, group]) => {
      const entries = new Map<string, { side: OrderSide; price: number; quantity: number }>();
      for (const fill of group) {
        const key = `${fill.side}:${fill.price}`;
        const entry = entries.get(key);
        if (entry === undefined) entries.set(key, { side: fill.side, price: fill.price, quantity: fill.quantity });
        else entry.quantity += fill.quantity;
      }
      const parts = [...entries.values()].map(
        (entry) => `${SIDE_LABEL[entry.side]} ${entry.quantity.toLocaleString("ko-KR")} · ${entry.price.toLocaleString("ko-KR")}원`,
      );
      const hasBuy = group.some((fill) => fill.side === "buy");
      const hasSell = group.some((fill) => fill.side === "sell");
      const sides: FillDotSides = hasBuy && hasSell ? "both" : hasBuy ? "buy" : "sell";
      const label = `${formatReplayClock(second, false)} ${parts.join(", ")}${note === null ? "" : ` · ${note}`}`;
      return { second, sides, label };
    });
}

export function dotHitWidths(positions: readonly number[], maxWidth = MAX_DOT_HIT_PX, minWidth = MIN_DOT_HIT_PX): number[] {
  return positions.map((position, index) => {
    const before = index > 0 ? position - positions[index - 1]! : Infinity;
    const after = index < positions.length - 1 ? positions[index + 1]! - position : Infinity;
    return Math.max(minWidth, Math.min(maxWidth, before, after));
  });
}
