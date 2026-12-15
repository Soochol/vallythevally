import type { UnixSeconds } from "./generated/UnixSeconds";
import { FIRST_SESSION_OPEN_KST_SECOND } from "./serverClock";
import { DAY_SECONDS, KST_OFFSET_SECONDS, kstIsoDate } from "../lib/kst";

export interface FundamentalsFreshness {
  readonly epoch: string;
  readonly limitsUsable: boolean;
}

export function fundamentalsFreshness(nowSeconds: UnixSeconds, receivedForEpoch: boolean): FundamentalsFreshness {
  const secondOfDay = (((nowSeconds + KST_OFFSET_SECONDS) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
  const sessionOpened = secondOfDay >= FIRST_SESSION_OPEN_KST_SECOND;
  return { epoch: `${kstIsoDate(nowSeconds)}/${sessionOpened ? "opened" : "pre-open"}`, limitsUsable: sessionOpened && receivedForEpoch };
}
