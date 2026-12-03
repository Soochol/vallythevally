import { type RefObject, useCallback, useEffect, useState } from "react";
import type { CallAuctionViewState } from "../../stores/callAuctionSession";
import type { ViViewState } from "../../stores/viSession";
import type { LadderRow } from "../market-window/ladder";
import type { DockPlacement } from "./emptyRowDock";
import { type ActiveExpectedSession, resolveActiveExpectedSession } from "./model";
import { useEmptyRowDock } from "./useEmptyRowDock";

export interface ExpectedHeaderPanelControl {
  readonly expanded: boolean;
  readonly docked: boolean;
  readonly usesMiniCard: boolean;
  readonly onToggle: () => void;
}

export type ExpectedPanelView =
  | { readonly kind: "hidden" }
  | { readonly kind: "docked"; readonly session: ActiveExpectedSession; readonly dock: DockPlacement }
  | { readonly kind: "mini"; readonly session: ActiveExpectedSession }
  | { readonly kind: "collapsed"; readonly session: ActiveExpectedSession; readonly dockAvailable: boolean };

export interface ExpectedPanelResult {
  readonly session: ActiveExpectedSession | null;
  readonly view: ExpectedPanelView;
  readonly headerControl: ExpectedHeaderPanelControl;
  readonly onClosePanel: () => void;
}

export function useExpectedPanel({
  viState,
  auctionState,
  containerRef,
  rows,
  rowHeightPx,
  headSelector,
  enabled,
}: {
  readonly viState: ViViewState;
  readonly auctionState: CallAuctionViewState;
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly rows: readonly LadderRow[];
  readonly rowHeightPx: number;
  readonly headSelector?: string;
  readonly enabled: boolean;
}): ExpectedPanelResult {
  const session = enabled ? resolveActiveExpectedSession(viState, auctionState) : null;
  const sessionKey = session?.sessionKey ?? null;
  const dock = useEmptyRowDock({
    containerRef,
    rows,
    rowHeightPx,
    headSelector,
    enabled: session !== null,
  });

  const [collapsedKey, setCollapsedKey] = useState<string | null>(null);
  const [miniOpenKey, setMiniOpenKey] = useState<string | null>(null);

  useEffect(() => {
    if (collapsedKey !== null && collapsedKey !== sessionKey) setCollapsedKey(null);
    if (miniOpenKey !== null && miniOpenKey !== sessionKey) setMiniOpenKey(null);
  }, [sessionKey, collapsedKey, miniOpenKey]);

  const dockAvailable = dock !== null;
  const isCollapsed = sessionKey !== null && collapsedKey === sessionKey;
  const isMiniOpen = sessionKey !== null && miniOpenKey === sessionKey;

  const onToggle = useCallback(() => {
    if (sessionKey === null) return;
    if (dockAvailable) {
      setCollapsedKey((prev) => (prev === sessionKey ? null : sessionKey));
      setMiniOpenKey(null);
    } else {
      setMiniOpenKey((prev) => (prev === sessionKey ? null : sessionKey));
    }
  }, [sessionKey, dockAvailable]);

  const onClosePanel = useCallback(() => {
    if (sessionKey === null) return;
    if (dockAvailable) {
      setCollapsedKey(sessionKey);
    } else {
      setMiniOpenKey(null);
    }
  }, [sessionKey, dockAvailable]);

  let view: ExpectedPanelView;
  if (session === null) {
    view = { kind: "hidden" };
  } else if (dock !== null && !isCollapsed) {
    view = { kind: "docked", session, dock };
  } else if (dock === null && isMiniOpen) {
    view = { kind: "mini", session };
  } else {
    view = { kind: "collapsed", session, dockAvailable };
  }

  const expanded = view.kind === "docked" || view.kind === "mini";

  return {
    session,
    view,
    headerControl: {
      expanded,
      docked: view.kind === "docked",
      usesMiniCard: dock === null,
      onToggle,
    },
    onClosePanel,
  };
}
