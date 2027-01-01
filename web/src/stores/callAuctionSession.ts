import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { ExpectedPoint } from "../api/generated/ExpectedPoint";
import type { FeedExpected } from "../api/generated/FeedExpected";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { Venue } from "../api/generated/Venue";
import { secondOfDay } from "../feed/tradeTape";
import {
  DAY_SECS,
  EMPTY_EXPECTED_POINTS,
  KST_OFFSET_SECS,
  kstDayOf,
} from "./expectedHistory";
import { expectedHistoryStore } from "./realtime";
import { serverNow, useMarketSessionSeconds, useServerClock, useServerSeconds } from "../api/serverClock";
import { callAuctionAt, type CallAuctionWindow, notBeforeKrxClose } from "../lib/callAuction";
import { useTradingCalendar } from "./tradingCalendar";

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
  const calendar = useTradingCalendar();
  const boundarySec = useMarketSessionSeconds(enabled, false);
  const krxClosedAt = useKrxCloseFilledAt(code, kstDayOf(boundarySec), enabled);
  const market = { venue, nxtEnabled, krxClosedAt, calendar };
  const inAuction = enabled && callAuctionAt(notBeforeKrxClose(boundarySec, krxClosedAt), market) !== null;
  const fastSec = useServerSeconds(inAuction);
  const nowSec = inAuction ? fastSec : boundarySec;
  const auction = enabled ? callAuctionAt(notBeforeKrxClose(nowSec, krxClosedAt), market) : null;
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
