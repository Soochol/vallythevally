import { ExpectedHistoryPanel } from "./ExpectedHistoryPanel";
import type { ExpectedPanelView as PanelViewState } from "./useExpectedPanel";

interface ExpectedPanelOverlayProps {
  readonly view: PanelViewState;
  readonly previousClose: number | null;
  readonly onClose: () => void;
}

export function ExpectedDockedPanel({ view, previousClose, onClose }: ExpectedPanelOverlayProps) {
  if (view.kind !== "docked") return null;
  return (
    <ExpectedHistoryPanel
      mode="docked"
      session={view.session}
      previousClose={previousClose}
      dock={view.dock}
      sparkTestId={view.session.kind === "vi" ? "order-vi-sparkline" : "order-auction-sparkline"}
      showTrapInPanel
      onClose={onClose}
    />
  );
}

export function ExpectedMiniPanelAnchor({
  view,
  previousClose,
  inset,
  onClose,
}: ExpectedPanelOverlayProps & { readonly inset: "order" | "book" }) {
  if (view.kind !== "mini" && view.kind !== "ended_mini") return null;
  return (
    <div className="xh-mini-anchor" data-inset={inset}>
      {view.kind === "mini" ? (
        <ExpectedHistoryPanel
          mode="mini"
          session={view.session}
          previousClose={previousClose}
          onClose={onClose}
        />
      ) : (
        <ExpectedHistoryPanel
          mode="mini"
          session={view.ended.session}
          previousClose={view.ended.previousClose}
          ended
          outcomePrice={view.ended.outcomePrice}
          onClose={onClose}
        />
      )}
    </div>
  );
}
