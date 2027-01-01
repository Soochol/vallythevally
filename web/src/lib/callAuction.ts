import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { Venue } from "../api/generated/Venue";
import type { ViMarket } from "../api/generated/ViMarket";
import type { ViState } from "../api/generated/ViState";
import { kstDay } from "./kst";
import { secondOfKstDay, sessionSchedule, tradingHoursForTime } from "./marketSession";
import { isTradingNow, type TradingCalendar } from "./tradingCalendar";

export type CallAuctionKind = "opening" | "closing" | "nxt_after";

export interface CallAuctionWindow {
  readonly kind: CallAuctionKind;
  readonly market: ViMarket;
  readonly tinyLabel: string;
  readonly shortLabel: string;
  readonly fullLabel: string;
  readonly startSecond: number;
  readonly endSecond: number;
}

export interface AuctionMarket {
  readonly venue: Venue;
  readonly nxtEnabled: boolean;
  readonly krxClosedAt: UnixSeconds | null;
  readonly calendar: TradingCalendar;
}

type AuctionNames = Omit<CallAuctionWindow, "startSecond" | "endSecond">;

const AUCTION_NAMES: Readonly<Record<CallAuctionKind, AuctionNames>> = {
  opening: { kind: "opening", market: "krx", tinyLabel: "장전", shortLabel: "장전동시", fullLabel: "장전 동시호가 · KRX" },
  closing: { kind: "closing", market: "krx", tinyLabel: "장후", shortLabel: "장후동시", fullLabel: "장후 동시호가 · KRX" },
  nxt_after: { kind: "nxt_after", market: "nxt", tinyLabel: "애프터", shortLabel: "애프터동시", fullLabel: "애프터 동시호가 · NXT" },
};

export const callAuctionMarket = (kind: CallAuctionKind): ViMarket => AUCTION_NAMES[kind].market;

export function krxClosedBy(at: UnixSeconds, krxClosedAt: UnixSeconds | null, calendar: TradingCalendar): boolean {
  if (krxClosedAt === null || krxClosedAt > at || kstDay(krxClosedAt) !== kstDay(at)) return false;
  return secondOfKstDay(krxClosedAt) >= sessionSchedule(tradingHoursForTime(krxClosedAt, calendar.tradingHours)).regularClose;
}

export const notBeforeKrxClose = (now: UnixSeconds, krxClosedAt: UnixSeconds | null): UnixSeconds => Math.max(now, krxClosedAt ?? now);

export function callAuctionAt(at: UnixSeconds, { venue, nxtEnabled, krxClosedAt, calendar }: AuctionMarket): CallAuctionWindow | null {
  if (!isTradingNow(at, calendar)) return null;
  const second = secondOfKstDay(at);
  const schedule = sessionSchedule(tradingHoursForTime(at, calendar.tradingHours));
  if (venue !== "nxt") {
    const openingStart = venue === "combined" ? schedule.combinedOpeningAuctionStart : schedule.openingAuctionStart;
    if (second >= openingStart && second < schedule.regularOpen) return { ...AUCTION_NAMES.opening, startSecond: openingStart, endSecond: schedule.regularOpen };
    const closingEnd = krxClosedBy(at, krxClosedAt, calendar) ? schedule.regularClose : schedule.closingAuctionMaxEnd;
    if (second >= schedule.closingAuctionStart && second < closingEnd) {
      return { ...AUCTION_NAMES.closing, startSecond: schedule.closingAuctionStart, endSecond: schedule.regularClose };
    }
  }
  if (venue !== "krx" && nxtEnabled && second >= schedule.regularClose && second < schedule.nxtAfterAuctionEnd) {
    return { ...AUCTION_NAMES.nxt_after, startSecond: schedule.regularClose, endSecond: schedule.nxtAfterAuctionEnd };
  }
  return null;
}

export const isKrxAuctionInCombined = (at: UnixSeconds, krxClosedAt: UnixSeconds | null, calendar: TradingCalendar): boolean =>
  callAuctionAt(at, { venue: "combined", nxtEnabled: false, krxClosedAt, calendar }) !== null;

const viEventTime = (vi: ViState): number => vi.releasedAt ?? vi.triggeredAt ?? -1;

export function viForExpected(krxVi: ViState | null, nxtVi: ViState | null, times: readonly UnixSeconds[], { venue, krxClosedAt, calendar }: Omit<AuctionMarket, "nxtEnabled">): ViState | null {
  if (venue === "nxt") return nxtVi;
  if (venue === "krx" || krxVi?.active) return krxVi;
  if (times.some((at) => isKrxAuctionInCombined(at, krxClosedAt, calendar))) return krxVi;
  if (nxtVi?.active) return nxtVi;
  if (krxVi !== null && nxtVi !== null && viEventTime(nxtVi) > viEventTime(krxVi)) return nxtVi;
  return krxVi ?? nxtVi;
}
