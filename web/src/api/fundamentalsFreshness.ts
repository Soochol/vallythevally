import type { UnixSeconds } from "./generated/UnixSeconds";
import { PRICE_LIMIT_REFRESHES_KST } from "./serverClock";
import { DAY_SECONDS, KST_OFFSET_SECONDS, kstIsoDate } from "../lib/kst";

export interface FundamentalsFreshness {
  readonly epoch: string;
  readonly limitsUsable: boolean;
}

export function fundamentalsFreshness(nowSeconds: UnixSeconds, receivedForEpoch: boolean): FundamentalsFreshness {
  const secondOfDay = (((nowSeconds + KST_OFFSET_SECONDS) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
  const refreshes = PRICE_LIMIT_REFRESHES_KST.filter((at) => secondOfDay >= at).length;
  return { epoch: `${kstIsoDate(nowSeconds)}/${refreshes}`, limitsUsable: refreshes > 0 && receivedForEpoch };
}
