import type { UnixSeconds } from "./generated/UnixSeconds";
import { PRICE_LIMIT_REFRESHES_KST } from "./serverClock";
import { kstIsoDate } from "../lib/kst";
import { secondOfKstDay } from "../lib/marketSession";

const refreshesPassed = (now: UnixSeconds): number => PRICE_LIMIT_REFRESHES_KST.filter((at) => secondOfKstDay(now) >= at).length;

export const fundamentalsEpoch = (now: UnixSeconds): string => `${kstIsoDate(now)}/${refreshesPassed(now)}`;

export const limitsUsable = (now: UnixSeconds, receivedForEpoch: boolean): boolean => receivedForEpoch && refreshesPassed(now) > 0;
