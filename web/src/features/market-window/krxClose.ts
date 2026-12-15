import type { Bar } from "../../api/generated/Bar";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { DAY_SECONDS, KST_OFFSET_SECONDS } from "../../lib/kst";
import { clockSec } from "../../stores/expectedHistory";

export type KrxClose = { readonly kind: "pending" } | { readonly kind: "final"; readonly price: number };

const PENDING: KrxClose = { kind: "pending" };

const REGULAR_OPEN = clockSec(9, 0);
const CLOSE_BAR = clockSec(15, 30);
const LAST_CONTINUOUS_BAR = clockSec(15, 29);
const CLOSE_BAR_READY = clockSec(15, 31);
const NO_CLOSE_TRADE_CONFIRMED = clockSec(15, 35);

export function krxRegularClose(bars: readonly Bar[], kstDay: number, now: UnixSeconds): KrxClose {
  const dayStart = kstDay * DAY_SECONDS - KST_OFFSET_SECONDS;
  if (now < dayStart + CLOSE_BAR_READY) return PENDING;
  const closeBar = bars.find((bar) => bar.t === dayStart + CLOSE_BAR);
  if (closeBar !== undefined) return { kind: "final", price: closeBar.c };
  if (now < dayStart + NO_CLOSE_TRADE_CONFIRMED) return PENDING;
  let last: Bar | null = null;
  for (const bar of bars) {
    if (bar.t >= dayStart + REGULAR_OPEN && bar.t <= dayStart + LAST_CONTINUOUS_BAR && (last === null || bar.t > last.t)) last = bar;
  }
  return last === null ? PENDING : { kind: "final", price: last.c };
}
