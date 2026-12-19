import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { ExpectedPoint } from "../api/generated/ExpectedPoint";
import type { FeedExpected } from "../api/generated/FeedExpected";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { Venue } from "../api/generated/Venue";
import { secondOfDay } from "../feed/tradeTape";
import {
  activeCallAuction,
  type CallAuctionKind,
  type CallAuctionWindow,
  DAY_SECS,
  EMPTY_EXPECTED_POINTS,
  isKrxCloseFilledOnDay,
  KST_OFFSET_SECS,
  kstDayOf,
} from "./expectedHistory";
import { expectedHistoryStore } from "./realtime";
import { serverNow, useMarketSessionSeconds, useServerClock, useServerSeconds } from "../api/serverClock";
import { useServerCalendarStore } from "../api/serverMode";
import { tradingHoursForTime } from "../lib/marketSession";

export { activeCallAuction, type CallAuctionKind, type CallAuctionWindow };

export type CallAuctionViewState =
  | { readonly kind: "inactive" }
  | {
      readonly kind: "active";
      readonly sessionKey: string;
      readonly auction: CallAuctionWindow;
      readonly remainingSec: number;
      readonly endAt: UnixSeconds;
      readonly expectedSeries: readonly ExpectedPoint[];
      readonly coverageFrom?: UnixSeconds | null;
      readonly awaitingFill?: boolean;
    };

const EMPTY_SUBSCRIBE = () => () => {};

export function useKrxCloseFilledAt(code: SymbolCode, kstDay: number, enabled: boolean): UnixSeconds | null {
  const subscribe = useCallback(
    (listener: () => void) => expectedHistoryStore.subscribe(code, listener),
    [code],
  );
  return useSyncExternalStore(
    enabled ? subscribe : EMPTY_SUBSCRIBE,
    () => (enabled ? expectedHistoryStore.krxCloseFilledAtFor(code, kstDay) : null),
  );
}

export function clearCallAuctionCache(): void {
  expectedHistoryStore.clear();
}

export function useCallAuctionSession(
  code: SymbolCode,
  venue: Venue,
  nxtEnabled: boolean,
  expected: FeedExpected | null,
  enabled: boolean,
  expectedAt: UnixSeconds | null = null,
): CallAuctionViewState {
  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const boundarySec = useMarketSessionSeconds(enabled, false);
  const boundaryHours = tradingHoursForTime(boundarySec, tradingHours);
  const krxClosedAt = useKrxCloseFilledAt(code, kstDayOf(boundarySec), enabled);
  const krxClosed = isKrxCloseFilledOnDay(krxClosedAt, boundarySec, boundaryHours);
  const inAuction = enabled && activeCallAuction(boundarySec, venue, nxtEnabled, krxClosed, boundaryHours) !== null;
  const fastSec = useServerSeconds(inAuction);
  const nowSec = inAuction ? fastSec : boundarySec;
  const nowHours = tradingHoursForTime(nowSec, tradingHours);
  const nowKrxClosed = isKrxCloseFilledOnDay(krxClosedAt, nowSec, nowHours);

  const auction = enabled ? activeCallAuction(nowSec, venue, nxtEnabled, nowKrxClosed, nowHours) : null;
  const kstDay = kstDayOf(nowSec);
  const sessionKey = auction === null ? null : `${code}:${kstDay}:${auction.kind}`;

  const subscribeExpected = useCallback((listener: () => void) => expectedHistoryStore.subscribe(code, listener), [code]);
  const expectedSeries = useSyncExternalStore(
    subscribeExpected,
    () => (auction === null ? EMPTY_EXPECTED_POINTS : expectedHistoryStore.getCallAuction(code, auction.market, kstDay, auction.kind)),
  );

  useEffect(() => {
    expectedHistoryStore.setNxtEnabled(code, nxtEnabled);
  }, [code, nxtEnabled]);

  useEffect(() => {
    if (!enabled || auction === null) return;
    void expectedHistoryStore.hydrate(code, venue);
  }, [enabled, code, venue, sessionKey]);

  useEffect(() => {
    if (auction === null || expected === null) return;
    const stamp = expectedAt ?? Math.floor(serverNow(serverTimeOrigin) / 1000);
    expectedHistoryStore.recordCallAuction(code, auction.kind, expected, stamp);
  }, [code, auction?.kind, expected?.price, expected?.qty, expectedAt, serverTimeOrigin]);

  return useMemo(() => {
    if (auction === null || sessionKey === null) return { kind: "inactive" };
    const second = secondOfDay(nowSec);
    const remainingSec = Math.max(0, auction.endSecond - second);
    const endAt = kstDay * DAY_SECS - KST_OFFSET_SECS + auction.endSecond;
    const awaitingFill = auction.kind === "closing" && second >= auction.endSecond;
    return {
      kind: "active",
      sessionKey,
      auction,
      remainingSec,
      endAt,
      expectedSeries,
      coverageFrom: expectedSeries[0]?.t ?? null,
      awaitingFill,
    };
  }, [auction, sessionKey, kstDay, nowSec, expectedSeries]);
}
