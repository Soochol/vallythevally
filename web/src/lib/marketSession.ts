import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { isMarketOpen } from "../chart/time";

export type MarketSession = "장전" | "장전 동시호가" | "정규장" | "장 마감 동시호가" | "NXT 애프터" | "장 마감";

const KST_OFFSET_SECONDS = 9 * 3600;
const DAY_SECONDS = 86_400;

const clockSec = (hour: number, minute: number): number => hour * 3600 + minute * 60;

const SESSION_STARTS: readonly (readonly [number, MarketSession])[] = [
  [clockSec(8, 0), "장전"],
  [clockSec(8, 50), "장전 동시호가"],
  [clockSec(9, 0), "정규장"],
  [clockSec(15, 20), "장 마감 동시호가"],
  [clockSec(15, 30), "NXT 애프터"],
];

export function marketSession(unixSeconds: UnixSeconds): MarketSession {
  if (!isMarketOpen(unixSeconds)) return "장 마감";
  const second = (((Math.floor(unixSeconds) + KST_OFFSET_SECONDS) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
  let current: MarketSession = "장전";
  for (const [start, session] of SESSION_STARTS) {
    if (second >= start) current = session;
  }
  return current;
}
