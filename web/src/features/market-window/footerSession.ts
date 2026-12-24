import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import {
  afterHoursWindows,
  FIRST_SESSION_SECOND,
  type FeedScheduleSymbol,
  isAfterMarketUnsupported,
  isWeekendKst,
  LAST_SESSION_SECOND,
  secondOfKstDay,
  sessionSchedule,
  type TradingHours,
} from "../../lib/marketSession";
import { tradesAlongsideNxt } from "../book/sessionWindows";

export type FooterSession =
  | "holiday"
  | "beforeOpen"
  | "preMarket"
  | "openingAuction"
  | "regular"
  | "closingAuction"
  | "nxtPause"
  | "afterAuction"
  | "afterMarket"
  | "closed";

export interface FooterSessionName {
  readonly full: string;
  readonly short: string;
}

export const FOOTER_SESSION_NAME: Readonly<Record<FooterSession, FooterSessionName>> = {
  holiday: { full: "휴장", short: "휴장" },
  beforeOpen: { full: "장 시작 전", short: "장전" },
  preMarket: { full: "프리마켓", short: "프리" },
  openingAuction: { full: "장전 동시호가", short: "동시" },
  regular: { full: "정규장", short: "정규장" },
  closingAuction: { full: "장후 동시호가", short: "동시" },
  nxtPause: { full: "쉬는 시간", short: "쉼" },
  afterAuction: { full: "애프터 동시호가", short: "동시" },
  afterMarket: { full: "애프터마켓", short: "애프터" },
  closed: { full: "장 마감", short: "마감" },
};

export interface FooterSessionInput {
  readonly now: UnixSeconds;
  readonly hours: TradingHours;
  readonly closedToday: boolean | undefined;
  readonly venue: Venue;
  readonly symbol: FeedScheduleSymbol | undefined;
}

export function footerSessionOf({ now, hours, closedToday, venue, symbol }: FooterSessionInput): FooterSession {
  if (closedToday ?? isWeekendKst(now)) return "holiday";
  const second = secondOfKstDay(now);
  const schedule = sessionSchedule(hours);
  const nxtOnly = venue === "nxt";
  const withNxt = tradesAlongsideNxt(venue, symbol?.nxtEnabled ?? null);
  if (second >= LAST_SESSION_SECOND) return "closed";
  if (second >= schedule.regularClose) {
    if (withNxt) return second < schedule.nxtAfterAuctionEnd ? "afterAuction" : "afterMarket";
    if (second < afterHoursWindows(hours).postUntil) return "regular";
    return isAfterMarketUnsupported(symbol) ? "closed" : "afterMarket";
  }
  if (second >= schedule.closingAuctionStart) return nxtOnly ? "nxtPause" : "closingAuction";
  if (second >= schedule.regularOpen) return "regular";
  if (withNxt) {
    if (second >= schedule.combinedOpeningAuctionStart) return nxtOnly ? "nxtPause" : "openingAuction";
    return second >= FIRST_SESSION_SECOND ? "preMarket" : "beforeOpen";
  }
  return second >= schedule.openingAuctionStart ? "openingAuction" : "beforeOpen";
}
