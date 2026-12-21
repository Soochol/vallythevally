import { useEffect, useState } from "react";
import type { PostItem } from "../../api/community";
import { useSymbolInfo } from "../../api/queries";
import { useCommPanelStore } from "../../stores/commPanel";
import { useCell } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { PinIcon } from "../../ui/icons";
import { EmptyState } from "../overlay/State";
import { liveClient } from "./liveClient";
import type { SheetPaneLayout } from "./sheetLayout";
import { SymbolNoteDetailPane, SymbolNotesSection } from "./SymbolNotesSection";

export interface SymbolNotesTabProps {
  readonly layout?: SheetPaneLayout;
  readonly hideHeader?: boolean;
}

export function SymbolNotesTab({ layout = "single", hideHeader = false }: SymbolNotesTabProps) {
  const activeCell = useSelectionStore((s) => s.activeCell);
  const activeSymbol = useCell(activeCell)?.symbol ?? null;
  const pinnedSymbol = useCommPanelStore((s) => s.pinnedSymbol);
  const setPinnedSymbol = useCommPanelStore((s) => s.setPinnedSymbol);

  const effectiveSymbol = pinnedSymbol ?? activeSymbol;
  const info = useSymbolInfo(effectiveSymbol).data;

  const [selectedPostId, setSelectedPostId] = useState<string | null>(null);
  const [loadedPosts, setLoadedPosts] = useState<readonly PostItem[]>([]);

  useEffect(() => {
    setSelectedPostId(null);
    setLoadedPosts([]);
  }, [effectiveSymbol]);

  useEffect(() => {
    liveClient.setFocusSymbol(effectiveSymbol);
    return () => {
      liveClient.setFocusSymbol(null);
    };
  }, [effectiveSymbol]);

  if (!effectiveSymbol) {
    return (
      <div className="comm-sheet-panes" data-sheet-layout={layout}>
        <div className="comm-sheet-pane comm-sheet-pane-list" data-sheet-pane="list">
          <EmptyState title="선택된 종목이 없습니다">
            차트에서 종목을 고르면 이 종목 글을 바로 볼 수 있습니다.
          </EmptyState>
        </div>
        {layout === "split" && (
          <div className="comm-sheet-pane comm-sheet-pane-detail" data-sheet-pane="detail">
            <EmptyState title="종목 글을 선택하면 본문과 답글이 표시됩니다" />
          </div>
        )}
      </div>
    );
  }

  const isPinned = pinnedSymbol !== null;
  const effectivePost =
    layout === "split"
      ? (loadedPosts.find((p) => p.id === selectedPostId) ?? loadedPosts[0] ?? null)
      : null;

  return (
    <div className="comm-sheet-panes" data-sheet-layout={layout}>
      <div className="comm-sheet-pane comm-sheet-pane-list" data-sheet-pane="list">
        {!hideHeader && (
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
        )}
        <SymbolNotesSection
          key={effectiveSymbol}
          symbol={effectiveSymbol}
          selectedPostId={effectivePost?.id ?? null}
          onSelectPost={layout === "split" ? (post) => setSelectedPostId(post.id) : undefined}
          inlineReplies={layout === "single"}
          onPostsLoaded={setLoadedPosts}
        />
      </div>

      {layout === "split" && (
        <div className="comm-sheet-pane comm-sheet-pane-detail" data-sheet-pane="detail">
          <SymbolNoteDetailPane
            post={effectivePost}
            symbol={effectiveSymbol}
            onDeleted={() => setSelectedPostId(null)}
          />
        </div>
      )}
    </div>
  );
}
