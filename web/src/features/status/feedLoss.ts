import type { FeedCloseReason } from "../../api/generated/contract/FeedCloseReason";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { WhaleAvailability } from "../../api/socket";
import { describeMarketDay } from "../../lib/marketSession";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { useBrowserOffline } from "../session-moments/useConnectionMoments";
import { serverMarketClosedNow, useServerMarketClosed } from "./marketClosed";
import { useServerTime } from "./useServerTime";

export interface FeedLossContext {
  readonly nowSec: UnixSeconds;
  readonly closedToday: boolean | undefined;
  readonly offline: boolean;
}

export function isRealFeedLoss(context: FeedLossContext, reason?: FeedCloseReason | null): boolean {
  return reason === "connection_limit" || context.offline || describeMarketDay(context.nowSec, context.closedToday).openNow;
}

export function isRealFeedLossNow(reason?: FeedCloseReason | null): boolean {
  const nowSec = serverNow(useServerClock.getState().serverTimeOrigin) / 1000;
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  return isRealFeedLoss({ nowSec, closedToday: serverMarketClosedNow(), offline }, reason);
}

function useRealFeedLoss(reason?: FeedCloseReason | null): boolean {
  const nowSec = useServerTime("minute");
  const closedToday = useServerMarketClosed();
  const offline = useBrowserOffline();
  return isRealFeedLoss({ nowSec, closedToday, offline }, reason);
}

export function useFeedConnection(socketOpen: boolean, linkLive: boolean, downReason: FeedCloseReason | null) {
  const real = useRealFeedLoss(downReason);
  const lost = !linkLive && real;
  return { connected: socketOpen && !lost, downReason: lost ? downReason : null };
}

export function useShownWhaleAvailability(availability: WhaleAvailability): WhaleAvailability {
  const real = useRealFeedLoss();
  return availability === "interrupted" && !real ? "ready" : availability;
}
