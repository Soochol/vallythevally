import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { formatPercent } from "../../lib/format";
import { DEFAULT_TRADING_HOURS, type MarketSession, secondOfKstDay, sessionSchedule, type TradingHours } from "../../lib/marketSession";
import type { FlashStrength } from "../../lib/motion";

export const COUNTDOWN_SECONDS = 10;
export const OPEN_NOTE_MS = 1500;
export const AUCTION_NOTE_MS = 3000;
export const CLOSE_SETTLE_MS = 3000;

export const OPEN_NOTE = "정규장 시작";
export const AUCTION_NOTE = "동시호가 · 예상체결가로 보입니다";

export type SessionMoment = "regular-open" | "auction" | "regular-close";

export function regularOpenCountdown(
  nowSec: UnixSeconds,
  session: MarketSession,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): number | null {
  if (session !== "openingAuction") return null;
  const remaining = sessionSchedule(hours).regularOpen - secondOfKstDay(nowSec);
  return remaining >= 1 && remaining <= COUNTDOWN_SECONDS ? remaining : null;
}

export function momentOnEnter(previous: MarketSession, next: MarketSession): SessionMoment | null {
  if (next === "regular" && previous === "openingAuction") return "regular-open";
  if (next === "openingAuction" && previous === "preMarket") return "auction";
  if (next === "closingAuction" && previous === "regular") return "auction";
  if (next === "nxtAfter" && previous === "closingAuction") return "regular-close";
  return null;
}

export function flashStrengthOf(session: MarketSession): FlashStrength {
  if (session === "closed") return "off";
  if (session === "nxtAfter") return "soft";
  return "normal";
}

export interface ClosedRow {
  readonly name: string;
  readonly changeRate: number;
}

export function closeSummary(rows: readonly ClosedRow[]): string | null {
  if (rows.length === 0) return null;
  const rising = rows.filter((row) => row.changeRate > 0);
  const falling = rows.filter((row) => row.changeRate < 0);
  const head = `장 마감 · 관심종목 상승 ${rising.length} · 하락 ${falling.length}`;
  const top = rising.reduce<ClosedRow | null>((best, row) => (best === null || row.changeRate > best.changeRate ? row : best), null);
  return top === null ? head : `${head} · 가장 많이 오른 ${top.name} ${formatPercent(top.changeRate)}`;
}
