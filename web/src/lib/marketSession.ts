import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { isMarketOpen } from "../chart/time";
import { DAY_SECONDS, KST_OFFSET_SECONDS } from "./kst";

export type MarketSession = "closed" | "preMarket" | "openingAuction" | "regular" | "closingAuction" | "nxtAfter";

export const SESSION_LABEL: Readonly<Record<MarketSession, string>> = {
  closed: "장 마감",
  preMarket: "장전",
  openingAuction: "장전 동시호가",
  regular: "정규장",
  closingAuction: "장후 동시호가",
  nxtAfter: "NXT 애프터",
};

const clockSec = (hour: number, minute: number): number => hour * 3600 + minute * 60;

export const REGULAR_OPEN_SECOND = clockSec(9, 0);

const SESSION_STARTS: readonly (readonly [number, MarketSession])[] = [
  [clockSec(8, 0), "preMarket"],
  [clockSec(8, 50), "openingAuction"],
  [REGULAR_OPEN_SECOND, "regular"],
  [clockSec(15, 20), "closingAuction"],
  [clockSec(15, 30), "nxtAfter"],
];

export function secondOfKstDay(unixSeconds: UnixSeconds): number {
  return (((Math.floor(unixSeconds) + KST_OFFSET_SECONDS) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
}

export function marketSession(unixSeconds: UnixSeconds): MarketSession {
  if (!isMarketOpen(unixSeconds)) return "closed";
  const second = secondOfKstDay(unixSeconds);
  let current: MarketSession = "preMarket";
  for (const [start, session] of SESSION_STARTS) {
    if (second >= start) current = session;
  }
  return current;
}
