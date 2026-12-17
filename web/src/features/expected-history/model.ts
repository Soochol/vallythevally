import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { ViDirection } from "../../api/generated/ViDirection";
import type { CallAuctionKind, CallAuctionViewState } from "../../stores/callAuctionSession";
import { DAY_SECS, KST_OFFSET_SECS, kstDayOf } from "../../stores/expectedHistory";
import { formatCountdown, VI_DURATION_SEC, type ViExpectedPoint, type ViTrapAlert, type ViViewState } from "../../stores/viSession";

export type ExpectedSessionTone = "up" | "down" | "warning";

export type ExpectedSparkDirection = ViDirection | "auction" | null;

export interface ActiveViSession {
  readonly kind: "vi";
  readonly sessionKey: string;
  readonly market: "krx" | "nxt";
  readonly direction: ViDirection | null;
  readonly tone: ExpectedSessionTone;
  readonly badgeFull: string;
  readonly badgeMarket: string;
  readonly badgeShort: string;
  readonly fullLabel: string;
  readonly triggerPrice: number | null;
  readonly startedAt: UnixSeconds | null;
  readonly elapsedSec: number;
  readonly remainingSec: number;
  readonly durationSec: number;
  readonly expectedSeries: readonly ViExpectedPoint[];
  readonly trapAlert: ViTrapAlert | null;
  readonly coverageFrom?: UnixSeconds | null;
  readonly outcomeLabel: string;
}

export interface ActiveAuctionSession {
  readonly kind: "auction";
  readonly sessionKey: string;
  readonly auctionKind: CallAuctionKind;
  readonly market: "krx" | "nxt";
  readonly tone: "warning";
  readonly badgeFull: string;
  readonly badgeShort: string;
  readonly fullLabel: string;
  readonly startSecond: number;
  readonly endSecond: number;
  readonly endAt?: UnixSeconds;
  readonly remainingSec: number;
  readonly durationSec: number;
  readonly expectedSeries: readonly ViExpectedPoint[];
  readonly coverageFrom?: UnixSeconds | null;
  readonly outcomeLabel: string;
}

export type ActiveExpectedSession = ActiveViSession | ActiveAuctionSession;

export interface LatestExpectedSummary {
  readonly latest: ViExpectedPoint | null;
  readonly reference: number | null;
  readonly rate: number | null;
  readonly sparkDirection: ExpectedSparkDirection;
}

export function viDirectionBadgeLabel(direction: ViDirection | null): string {
  if (direction === "up") return "상승 VI";
  if (direction === "down") return "하락 VI";
  return "VI 발동";
}

export function viDirectionTinyLabel(direction: ViDirection | null): string {
  if (direction === "up") return "VI▲";
  if (direction === "down") return "VI▼";
  return "VI";
}

export function expectedMarketLabel(market: "krx" | "nxt"): string {
  return market === "nxt" ? "NXT" : "KRX";
}

export function trapAlertLabel(direction: ViDirection | null, alert: ViTrapAlert): string {
  if (alert.reason === "volume_shrink") return "잔량급감";
  if (direction === "down") return "막판급반등";
  return "막판급락";
}

export function auctionOutcomeLabel(kind: CallAuctionKind): string {
  if (kind === "opening") return "시가";
  if (kind === "closing") return "종가";
  return "체결";
}

export function resolveActiveExpectedSession(
  viState: ViViewState,
  auctionState: CallAuctionViewState,
): ActiveExpectedSession | null {
  if (viState.kind === "active") {
    const { trigger, elapsedSec, remainingSec, expectedSeries, trapAlert, sessionKey } = viState;
    const badgeFull = viDirectionBadgeLabel(trigger.direction);
    const badgeMarket = expectedMarketLabel(trigger.market);
    const tone: ExpectedSessionTone =
      trigger.direction === "up" ? "up" : trigger.direction === "down" ? "down" : "warning";
    return {
      kind: "vi",
      sessionKey: `vi:${sessionKey}`,
      market: trigger.market,
      direction: trigger.direction,
      tone,
      badgeFull,
      badgeMarket,
      badgeShort: viDirectionTinyLabel(trigger.direction),
      fullLabel: `${badgeFull} · ${badgeMarket}`,
      triggerPrice: trigger.triggerPrice,
      startedAt: trigger.triggeredAt,
      elapsedSec,
      remainingSec,
      durationSec: VI_DURATION_SEC,
      expectedSeries,
      trapAlert,
      coverageFrom: viState.coverageFrom ?? null,
      outcomeLabel: "해제가",
    };
  }
  if (auctionState.kind === "active") {
    const { auction, remainingSec, expectedSeries, sessionKey } = auctionState;
    return {
      kind: "auction",
      sessionKey: `auction:${sessionKey}`,
      auctionKind: auction.kind,
      market: auction.market,
      tone: "warning",
      badgeFull: auction.shortLabel,
      badgeShort: auction.tinyLabel,
      fullLabel: auction.fullLabel,
      startSecond: auction.startSecond,
      endSecond: auction.endSecond,
      endAt: auctionState.endAt,
      remainingSec,
      durationSec: Math.max(1, auction.endSecond - auction.startSecond),
      expectedSeries,
      coverageFrom: auctionState.coverageFrom ?? null,
      outcomeLabel: auctionOutcomeLabel(auction.kind),
    };
  }
  return null;
}

export function latestExpectedOf(
  session: ActiveExpectedSession,
  previousClose: number | null,
): LatestExpectedSummary {
  const latest = session.expectedSeries[session.expectedSeries.length - 1] ?? null;
  const reference = session.kind === "vi" ? (previousClose ?? session.triggerPrice) : previousClose;
  const rate =
    latest !== null && reference !== null && reference > 0
      ? ((latest.price - reference) / reference) * 100
      : null;
  const sparkDirection: ExpectedSparkDirection =
    session.kind === "vi"
      ? session.direction
      : rate === null || rate === 0
        ? "auction"
        : rate > 0
          ? "up"
          : "down";
  return { latest, reference, rate, sparkDirection };
}

export function spokenCountdown(remainingSec: number): string {
  const clamped = Math.max(0, Math.floor(remainingSec));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return minutes > 0 ? `${minutes}분 ${seconds}초` : `${seconds}초`;
}

export interface ExpectedTimerDisplay {
  readonly fullText: string;
  readonly shortText: string;
  readonly spoken: string;
  readonly late: boolean;
  readonly overtime: boolean;
}

export function resolveViTimer(elapsedSec: number, remainingSec: number): ExpectedTimerDisplay {
  const overtimeSec = Math.floor(elapsedSec - VI_DURATION_SEC);
  if (overtimeSec > 0) {
    return {
      fullText: `해제 대기 +${overtimeSec}초`,
      shortText: `+${overtimeSec}초`,
      spoken: `해제 대기 ${overtimeSec}초 경과`,
      late: true,
      overtime: true,
    };
  }
  const clock = formatCountdown(remainingSec);
  return {
    fullText: clock,
    shortText: clock,
    spoken: `남은 시간 ${spokenCountdown(remainingSec)}`,
    late: remainingSec <= 15,
    overtime: false,
  };
}

export function resolveExpectedTimer(session: ActiveExpectedSession): ExpectedTimerDisplay {
  if (session.kind === "vi") {
    return resolveViTimer(session.elapsedSec, session.remainingSec);
  }
  const clock = formatCountdown(session.remainingSec);
  return {
    fullText: clock,
    shortText: clock,
    spoken: `남은 시간 ${spokenCountdown(session.remainingSec)}`,
    late: session.remainingSec <= 15,
    overtime: false,
  };
}

export function kstClockParts(unixSeconds: UnixSeconds): { readonly h: number; readonly m: number; readonly s: number } {
  const secOfDay = (((Math.floor(unixSeconds) + KST_OFFSET_SECS) % DAY_SECS) + DAY_SECS) % DAY_SECS;
  return {
    h: Math.floor(secOfDay / 3600),
    m: Math.floor(secOfDay / 60) % 60,
    s: secOfDay % 60,
  };
}

export function formatKstHm(unixSeconds: UnixSeconds): string {
  const { h, m } = kstClockParts(unixSeconds);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function formatKstHms(unixSeconds: UnixSeconds): string {
  const { h, m, s } = kstClockParts(unixSeconds);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatClockSecondHm(secondOfDay: number): string {
  const clamped = ((Math.floor(secondOfDay) % DAY_SECS) + DAY_SECS) % DAY_SECS;
  const h = Math.floor(clamped / 3600);
  const m = Math.floor(clamped / 60) % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

const VI_DEFAULT_DOMAIN_SEC = 150;

export function expectedDomainEnd(session: ActiveExpectedSession): number {
  const startUnix = sessionStartUnix(session);
  const maxOffset = Math.max(0, ...session.expectedSeries.map((point, index) => (startUnix !== null ? Math.max(0, point.t - startUnix) : index)));
  return session.kind === "vi" ? Math.max(VI_DEFAULT_DOMAIN_SEC, session.elapsedSec, maxOffset) : Math.max(session.durationSec, maxOffset);
}

export function expectedAxisLabels(session: ActiveExpectedSession): { readonly start: string; readonly end: string } {
  if (session.kind === "auction") return { start: formatClockSecondHm(session.startSecond), end: formatClockSecondHm(session.endSecond) };
  const startUnix = sessionStartUnix(session);
  return startUnix === null ? { start: "", end: "" } : { start: formatKstHm(startUnix), end: formatKstHm(startUnix + expectedDomainEnd(session)) };
}

export function sessionStartUnix(session: ActiveExpectedSession): UnixSeconds | null {
  if (session.kind === "vi") {
    return session.startedAt ?? session.expectedSeries[0]?.t ?? null;
  }
  const firstPoint = session.expectedSeries[0];
  if (firstPoint === undefined) return null;
  const kstDay = kstDayOf(firstPoint.t);
  return kstDay * DAY_SECS - KST_OFFSET_SECS + session.startSecond;
}

const PARTIAL_COVERAGE_GAP_SEC = 15;

export function partialCoverageLabel(session: ActiveExpectedSession): string | null {
  const from = session.coverageFrom;
  if (from === undefined || from === null) return null;
  const startUnix = sessionStartUnix(session);
  if (startUnix === null || from <= startUnix + PARTIAL_COVERAGE_GAP_SEC) return null;
  return `◔ ${formatKstHms(from)}부터`;
}
