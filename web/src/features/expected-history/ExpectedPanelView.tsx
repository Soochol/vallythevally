import { DockedExpectedPanel, EndedExpectedPanel, FloatingExpectedPanel } from "./ExpectedHistoryPanel";
import type { ExpectedPanelView as PanelViewState } from "./useExpectedPanel";

interface ExpectedPanelOverlayProps {
  readonly view: PanelViewState;
  readonly previousClose: number | null;
}

export function ExpectedDockedPanel({ view, previousClose }: ExpectedPanelOverlayProps) {
  if (view.kind !== "docked") return null;
  return <DockedExpectedPanel session={view.session} previousClose={previousClose} dock={view.dock} />;
}

export function ExpectedMiniPanelAnchor({
  view,
  previousClose,
  inset,
  onClose,
}: ExpectedPanelOverlayProps & { readonly inset: "order" | "book"; readonly onClose: () => void }) {
  if (view.kind !== "mini" && view.kind !== "ended_mini") return null;
  return (
    <div className="xh-mini-anchor" data-inset={inset}>
      {view.kind === "mini" ? (
        <FloatingExpectedPanel session={view.session} previousClose={previousClose} onClose={onClose} />
      ) : (
        <EndedExpectedPanel
          session={view.ended.session}
          previousClose={view.ended.previousClose}
          outcomePrice={view.ended.outcomePrice}
          onClose={onClose}
        />
      )}
    </div>
  );
}
