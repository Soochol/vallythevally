import type { BarsPage } from "../../api/generated/BarsPage";
import type { MarketOrigin } from "../../api/generated/contract/MarketOrigin";
import type { KstDate } from "../../api/generated/KstDate";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import { formatKstClock } from "../../chart/time";
import { waitPhrase } from "../status/upstreamOutage";

export interface SavedInfo {
  closedThrough: KstDate | null;
  asOf: UnixSeconds | null;
  coverageFrom: UnixSeconds | null;
  venueBasis: Venue | null;
}

export interface ChartSource {
  origin: MarketOrigin;
  saved: SavedInfo | null;
  nextCheckAt: UnixSeconds | null;
}

const STALENESS: Readonly<Record<MarketOrigin, number>> = { kiwoom: 0, kis: 1, saved: 2 };

const KST_WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;

const isMarketOrigin = (value: string): value is MarketOrigin => value === "kiwoom" || value === "kis" || value === "saved";

export function originOf(page: BarsPage): MarketOrigin {
  const source: string | null | undefined = page.source;
  if (source === undefined || source === null) return "kiwoom";
  return isMarketOrigin(source) ? source : "saved";
}

export function stalestOrigin(origins: Iterable<MarketOrigin>): MarketOrigin {
  let stalest: MarketOrigin = "kiwoom";
  for (const origin of origins) if (STALENESS[origin] > STALENESS[stalest]) stalest = origin;
  return stalest;
}

export function savedInfoOf(page: BarsPage): SavedInfo {
  return {
    closedThrough: page.closedThrough ?? null,
    asOf: page.asOf ?? null,
    coverageFrom: page.coverageFrom ?? null,
    venueBasis: page.venueBasis ?? null,
  };
}

export function withoutCurrent(page: BarsPage): BarsPage {
  return page.current === null ? page : { ...page, current: null };
}

function closedLabel(date: KstDate): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const weekday = KST_WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]!;
  return `${String(month).padStart(2, "0")}/${String(day).padStart(2, "0")}(${weekday}) 마감`;
}

export function savedBadgeText(saved: SavedInfo | null): string {
  const parts = ["저장 자료"];
  if (saved?.closedThrough) parts.push(closedLabel(saved.closedThrough));
  if (saved?.venueBasis === "krx") parts.push("KRX 기준");
  return parts.join(" · ");
}

export function savedDetailLines(source: ChartSource, now: UnixSeconds): string[] {
  const lines = ["수집 서버에 저장해 둔 자료입니다. 실시간이 아닙니다.", "오늘 진행 중인 봉은 없습니다."];
  const saved = source.saved;
  if (saved?.asOf !== null && saved?.asOf !== undefined) lines.push(`저장 시각 ${formatKstClock(saved.asOf)}`);
  if (saved?.coverageFrom !== null && saved?.coverageFrom !== undefined) lines.push("저장된 범위보다 이전 봉은 시세가 복구된 뒤에 받습니다.");
  const wait = waitPhrase(source.nextCheckAt, now);
  lines.push(wait ? `다음 확인 ${wait}` : "시세가 복구되면 자동으로 새로 받습니다.");
  return lines;
}

export const RECOVERY_WAITS_SECONDS: readonly number[] = [30, 60, 120, 300];
export const RECOVERY_JITTER = 0.2;
export const RECOVERY_SIGNAL_JITTER_SECONDS = 20;

export function probeDelaySeconds(attempt: number, random: () => number): number {
  const base = RECOVERY_WAITS_SECONDS[Math.min(attempt, RECOVERY_WAITS_SECONDS.length - 1)]!;
  return base * (1 + RECOVERY_JITTER * (2 * random() - 1));
}

export function signalDelaySeconds(random: () => number): number {
  return RECOVERY_SIGNAL_JITTER_SECONDS * random();
}
