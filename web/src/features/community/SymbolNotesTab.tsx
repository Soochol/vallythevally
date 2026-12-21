import { useEffect, useState } from "react";
import type { PostItem } from "../../api/community";
import { useCommPanelStore } from "../../stores/commPanel";
import { useCell } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { EmptyState } from "../overlay/State";
import { liveClient } from "./liveClient";
import type { SheetPaneLayout } from "./sheetLayout";
import { SheetSplitPanes } from "./SheetSplitPanes";
import { SymbolNoteDetailPane, SymbolNotesSection } from "./SymbolNotesSection";

export interface SymbolNotesTabProps {
  readonly layout: SheetPaneLayout;
}

function SymbolNotesTabBody({ symbol, layout }: { readonly symbol: string; readonly layout: SheetPaneLayout }) {
  const [selectedPostId, setSelectedPostId] = useState<string | null>(null);
  const [loadedPosts, setLoadedPosts] = useState<readonly PostItem[]>([]);

  const effectivePost =
    layout === "split"
      ? (loadedPosts.find((p) => p.id === selectedPostId) ?? loadedPosts[0] ?? null)
      : null;

  return (
    <SheetSplitPanes
      layout={layout}
      list={
        <SymbolNotesSection
          symbol={symbol}
          selectedPostId={effectivePost?.id ?? null}
          onSelectPost={layout === "split" ? (post) => setSelectedPostId(post.id) : undefined}
          inlineReplies={layout === "single"}
          onPostsLoaded={setLoadedPosts}
        />
      }
      detail={
        <SymbolNoteDetailPane
          post={effectivePost}
          symbol={symbol}
          onDeleted={() => setSelectedPostId(null)}
        />
      }
    />
  );
}

export function SymbolNotesTab({ layout }: SymbolNotesTabProps) {
  const activeCell = useSelectionStore((s) => s.activeCell);
  const activeSymbol = useCell(activeCell)?.symbol ?? null;
  const pinnedSymbol = useCommPanelStore((s) => s.pinnedSymbol);
  const effectiveSymbol = pinnedSymbol ?? activeSymbol;

  useEffect(() => {
    liveClient.setFocusSymbol(effectiveSymbol);
    return () => {
      liveClient.setFocusSymbol(null);
    };
  }, [effectiveSymbol]);

  if (!effectiveSymbol) {
    return (
      <SheetSplitPanes
        layout={layout}
        list={
          <EmptyState title="선택된 종목이 없습니다">
            차트에서 종목을 고르면 이 종목 글을 바로 볼 수 있습니다.
          </EmptyState>
        }
        detail={<EmptyState title="종목 글을 선택하면 본문과 답글이 표시됩니다" />}
      />
    );
  }

  return <SymbolNotesTabBody key={effectiveSymbol} symbol={effectiveSymbol} layout={layout} />;
}
