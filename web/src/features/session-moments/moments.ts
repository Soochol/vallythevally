import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { formatPercent } from "../../lib/format";
import type { MarketSession } from "../../lib/marketSession";
import type { FlashStrength } from "../../lib/motion";

export const COUNTDOWN_SECONDS = 10;
export const OPEN_NOTE_MS = 1500;
export const AUCTION_NOTE_MS = 3000;
export const CLOSE_SETTLE_MS = 3000;

export const OPEN_NOTE = "정규장 시작";
export const AUCTION_NOTE = "동시호가 · 예상체결가로 보입니다";

const REGULAR_OPEN_SECOND = 9 * 3600;
const KST_OFFSET_SECONDS = 9 * 3600;
const DAY_SECONDS = 86_400;

export type SessionMoment = "regular-open" | "auction" | "regular-close";

export function regularOpenCountdown(nowSec: UnixSeconds, session: MarketSession): number | null {
  if (session !== "장전 동시호가") return null;
  const second = (((Math.floor(nowSec) + KST_OFFSET_SECONDS) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
  const remaining = REGULAR_OPEN_SECOND - second;
  return remaining >= 1 && remaining <= COUNTDOWN_SECONDS ? remaining : null;
}

export function momentOnEnter(previous: MarketSession, next: MarketSession): SessionMoment | null {
  if (next === "정규장" && previous === "장전 동시호가") return "regular-open";
  if (next === "장전 동시호가" && previous === "장전") return "auction";
  if (next === "장 마감 동시호가" && previous === "정규장") return "auction";
  if (next === "NXT 애프터" && previous === "장 마감 동시호가") return "regular-close";
  return null;
}

export function flashStrengthOf(session: MarketSession): FlashStrength {
  if (session === "장 마감") return "off";
  if (session === "NXT 애프터") return "soft";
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
