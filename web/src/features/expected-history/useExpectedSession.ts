import { useMemo } from "react";
import type { FeedExpected } from "../../api/generated/FeedExpected";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import type { ViState } from "../../api/generated/ViState";
import { type CallAuctionViewState, useCallAuctionSession } from "../../stores/callAuctionSession";
import { useViSession, type ViViewState } from "../../stores/viSession";

export type ActiveExpectedSession = Extract<ViViewState, { kind: "active" }> | Extract<CallAuctionViewState, { kind: "active" }>;

export interface ExpectedSessionInput {
  readonly code: SymbolCode;
  readonly venue: Venue;
  readonly nxtEnabled: boolean;
  readonly venueVi: ViState | null;
  readonly expected: FeedExpected | null;
  readonly frameTime: UnixSeconds | null;
  readonly tracking: boolean;
  readonly shown: boolean;
}

export interface ExpectedSession {
  readonly viState: ViViewState;
  readonly auctionState: CallAuctionViewState;
  readonly active: ActiveExpectedSession | null;
}

export function useExpectedSession({ code, venue, nxtEnabled, venueVi, expected, frameTime, tracking, shown }: ExpectedSessionInput): ExpectedSession {
  const viState = useViSession(code, venueVi, expected, tracking, shown, frameTime);
  const auctionState = useCallAuctionSession(code, venue, nxtEnabled, expected, tracking && shown && viState.kind === "inactive", frameTime);
  return useMemo(
    () => ({ viState, auctionState, active: viState.kind === "active" ? viState : auctionState.kind === "active" ? auctionState : null }),
    [viState, auctionState],
  );
}
