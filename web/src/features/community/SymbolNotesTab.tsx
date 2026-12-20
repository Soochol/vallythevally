import { useEffect } from "react";
import { useSymbolInfo } from "../../api/queries";
import { useCommPanelStore } from "../../stores/commPanel";
import { useCell } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { PinIcon } from "../../ui/icons";
import { EmptyState } from "../overlay/State";
import { liveClient } from "./liveClient";
import { SymbolNotesSection } from "./SymbolNotesSection";

export function SymbolNotesTab() {
  const activeCell = useSelectionStore((s) => s.activeCell);
  const activeSymbol = useCell(activeCell)?.symbol ?? null;
  const pinnedSymbol = useCommPanelStore((s) => s.pinnedSymbol);
  const setPinnedSymbol = useCommPanelStore((s) => s.setPinnedSymbol);

  const effectiveSymbol = pinnedSymbol ?? activeSymbol;
  const info = useSymbolInfo(effectiveSymbol).data;

  useEffect(() => {
    liveClient.setFocusSymbol(effectiveSymbol);
    return () => {
      liveClient.setFocusSymbol(null);
    };
  }, [effectiveSymbol]);

  if (!effectiveSymbol) {
    return (
      <div className="comm-tab-body">
        <EmptyState title="선택된 종목이 없습니다">
          차트에서 종목을 고르면 이 종목 글을 바로 볼 수 있습니다.
        </EmptyState>
      </div>
    );
  }

  const isPinned = pinnedSymbol !== null;

  return (
    <div className="comm-tab-body">
      <div className="comm-symbol-header">
        <div className="comm-symbol-identity">
          <strong className="comm-symbol-name">{info?.name ?? effectiveSymbol}</strong>
          <span className="comm-symbol-code num">{effectiveSymbol}</span>
        </div>
        <button
          type="button"
          className="btn-ghost btn-sm"
          aria-pressed={isPinned}
          onClick={() => setPinnedSymbol(isPinned ? null : effectiveSymbol)}
        >
          <PinIcon size={13} filled={isPinned} />
          <span>{isPinned ? "고정 해제" : "종목 고정"}</span>
        </button>
      </div>
      <SymbolNotesSection key={effectiveSymbol} symbol={effectiveSymbol} />
    </div>
  );
}
