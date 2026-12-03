import { type RefObject, useCallback, useEffect, useState } from "react";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { CallAuctionViewState } from "../../stores/callAuctionSession";
import type { ViViewState } from "../../stores/viSession";
import type { LadderRow } from "../market-window/ladder";
import { useSessionCollapseMemory } from "./collapseMemory";
import type { DockPlacement } from "./emptyRowDock";
import { type ActiveExpectedSession, resolveActiveExpectedSession } from "./model";
import { useEmptyRowDock } from "./useEmptyRowDock";
import {
  type EndedSessionSnapshot,
  type ExpectedLatchState,
  useExpectedSessionLatch,
} from "./useExpectedSessionLatch";

export interface ExpectedHeaderPanelControl {
  readonly expanded: boolean;
  readonly docked: boolean;
  readonly usesMiniCard: boolean;
  readonly hideTrapBadge: boolean;
  readonly onToggle: () => void;
}

export interface ExpectedEndedControl {
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onFoldToChip: () => void;
}

export type ExpectedPanelView =
  | { readonly kind: "hidden" }
  | { readonly kind: "docked"; readonly session: ActiveExpectedSession; readonly dock: DockPlacement }
  | { readonly kind: "mini"; readonly session: ActiveExpectedSession }
  | { readonly kind: "collapsed"; readonly session: ActiveExpectedSession; readonly dockAvailable: boolean }
  | { readonly kind: "ended_mini"; readonly ended: EndedSessionSnapshot };

export interface ExpectedPanelResult {
  readonly session: ActiveExpectedSession | null;
  readonly latch: ExpectedLatchState;
  readonly view: ExpectedPanelView;
  readonly headerControl: ExpectedHeaderPanelControl;
  readonly endedControl: ExpectedEndedControl;
  readonly onClosePanel: () => void;
}

export function useExpectedPanel({
  windowId,
  scopeKey,
  viState,
  auctionState,
  containerRef,
  rows,
  rowHeightPx,
  headSelector,
  enabled,
  lastPrice,
  lastPriceAt,
  previousClose,
}: {
  readonly windowId: string;
  readonly scopeKey: string;
  readonly viState: ViViewState;
  readonly auctionState: CallAuctionViewState;
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly rows: readonly LadderRow[];
  readonly rowHeightPx: number;
  readonly headSelector?: string;
  readonly enabled: boolean;
  readonly lastPrice: number | null;
  readonly lastPriceAt?: UnixSeconds | null;
  readonly previousClose: number | null;
}): ExpectedPanelResult {
  const activeSession = enabled ? resolveActiveExpectedSession(viState, auctionState) : null;
  const sessionKey = activeSession?.sessionKey ?? null;
  const releasedVi =
    viState.kind === "inactive" && viState.reason === "released" && viState.market !== undefined
      ? {
          market: viState.market,
          triggeredAt: viState.triggeredAt ?? null,
          releasedAt: viState.releasedAt ?? null,
        }
      : null;

  const { state: latch, foldToChip } = useExpectedSessionLatch({
    activeSession,
    scopeKey,
    enabled,
    lastPrice,
    lastPriceAt,
    previousClose,
    suppressViEnd: viState.kind === "inactive" && viState.reason === "cleared",
    releasedVi,
  });

  const dock = useEmptyRowDock({
    containerRef,
    rows,
    rowHeightPx,
    headSelector,
    enabled: activeSession !== null,
  });

  const { collapsed: isCollapsed, setCollapsed, toggleCollapsed } = useSessionCollapseMemory(
    windowId,
    sessionKey,
  );
  const [miniOpenKey, setMiniOpenKey] = useState<string | null>(null);
  const [endedMiniKey, setEndedMiniKey] = useState<string | null>(null);

  const endedKey =
    latch.phase === "ended_hold" || latch.phase === "ended_chip"
      ? `${scopeKey}:${latch.ended.session.sessionKey}:${latch.ended.endedAtMs}`
      : null;

  useEffect(() => {
    if (miniOpenKey !== null && miniOpenKey !== sessionKey) setMiniOpenKey(null);
  }, [sessionKey, miniOpenKey]);

  useEffect(() => {
    if (endedMiniKey !== null && endedMiniKey !== endedKey) setEndedMiniKey(null);
  }, [endedKey, endedMiniKey]);

  const dockAvailable = dock !== null;
  const isMiniOpen = sessionKey !== null && miniOpenKey === sessionKey;
  const isEndedMiniOpen = endedKey !== null && endedMiniKey === endedKey;

  const onToggle = useCallback(() => {
    if (sessionKey === null) return;
    if (dockAvailable) {
      toggleCollapsed();
      setMiniOpenKey(null);
    } else {
      setMiniOpenKey((prev) => (prev === sessionKey ? null : sessionKey));
    }
  }, [sessionKey, dockAvailable, toggleCollapsed]);

  const onToggleEnded = useCallback(() => {
    if (endedKey === null) return;
    setEndedMiniKey((prev) => (prev === endedKey ? null : endedKey));
  }, [endedKey]);

  const onFoldToChip = useCallback(() => {
    setEndedMiniKey(null);
    foldToChip();
  }, [foldToChip]);

  const onClosePanel = useCallback(() => {
    if (activeSession !== null) {
      if (dockAvailable) setCollapsed(true);
      else setMiniOpenKey(null);
      return;
    }
    setEndedMiniKey(null);
  }, [activeSession, dockAvailable, setCollapsed]);

  let view: ExpectedPanelView;
  if (activeSession !== null) {
    if (dock !== null && !isCollapsed) {
      view = { kind: "docked", session: activeSession, dock };
    } else if (dock === null && isMiniOpen) {
      view = { kind: "mini", session: activeSession };
    } else {
      view = { kind: "collapsed", session: activeSession, dockAvailable };
    }
  } else if ((latch.phase === "ended_hold" || latch.phase === "ended_chip") && isEndedMiniOpen) {
    view = { kind: "ended_mini", ended: latch.ended };
  } else {
    view = { kind: "hidden" };
  }

  const expanded = view.kind === "docked" || view.kind === "mini";
  const docked = view.kind === "docked";

  return {
    session: activeSession,
    latch,
    view,
    headerControl: {
      expanded,
      docked,
      usesMiniCard: dock === null,
      hideTrapBadge: docked,
      onToggle,
    },
    endedControl: {
      expanded: isEndedMiniOpen,
      onToggle: onToggleEnded,
      onFoldToChip,
    },
    onClosePanel,
  };
}
