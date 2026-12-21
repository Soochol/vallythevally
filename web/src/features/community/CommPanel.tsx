import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { markInboxRead } from "../../api/community";
import { useSymbolInfo } from "../../api/queries";
import { useMediaQuery } from "../../lib/media";
import { useAccountStore } from "../../stores/account";
import { useCommPanelStore } from "../../stores/commPanel";
import { useCell } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { CloseIcon, ExternalLinkIcon, PenIcon, PinIcon } from "../../ui/icons";
import { BoardSheetTab } from "../board/BoardSheetTab";
import { Segmented } from "../ui/Segmented";
import { shouldHandleCommunityEscape } from "./communityEscape";
import { NewsTab } from "./NewsTab";
import { NicknameDialog, useResolvedNickname } from "./NicknameDialog";
import {
  clampSheetDragWidth,
  nearestSheetPreset,
  RAIL_RESERVE_PX,
  resolveSheetWidthPx,
  SHEET_MIN_DRAG_WIDTH,
  SHEET_PUSH_QUERY,
  type SheetDisplayMode,
  sheetPaneLayoutFor,
  type SheetWidthPreset,
  type SideSheetTab,
  stepSheetPreset,
} from "./sheetLayout";
import { SymbolNotesTab } from "./SymbolNotesTab";
import "./community.css";

const SHEET_TITLES: Readonly<Record<SideSheetTab, string>> = {
  symbol: "이 종목",
  news: "소식",
  board: "게시판",
};

const WIDTH_PRESET_OPTIONS = [
  { value: "narrow", label: "좁게" },
  { value: "half", label: "절반" },
  { value: "wide", label: "넓게" },
] as const satisfies readonly { readonly value: SheetWidthPreset; readonly label: string }[];

export interface CommPanelProps {
  readonly layer: "workspace" | "page";
  readonly containerRef?: RefObject<HTMLElement | null>;
}

function usePanelEscape(open: boolean, layer: "workspace" | "page", close: () => void): void {
  useEffect(() => {
    if (!open) return;
    if (layer === "workspace") {
      const onKeyDown = (event: KeyboardEvent) => {
        if (!shouldHandleCommunityEscape(event)) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      };
      window.addEventListener("keydown", onKeyDown);
      return () => window.removeEventListener("keydown", onKeyDown);
    }

    const root = document.getElementById("root");
    const shell = document.querySelector<HTMLElement>(".app-shell");
    const onInsideShell = (event: KeyboardEvent) => {
      if (!shouldHandleCommunityEscape(event)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    const onOutsideRoot = (event: KeyboardEvent) => {
      if (root !== null && event.target instanceof Node && root.contains(event.target)) return;
      if (!shouldHandleCommunityEscape(event)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    shell?.addEventListener("keydown", onInsideShell);
    window.addEventListener("keydown", onOutsideRoot, true);
    return () => {
      shell?.removeEventListener("keydown", onInsideShell);
      window.removeEventListener("keydown", onOutsideRoot, true);
    };
  }, [close, layer, open]);
}

function useAvailableSheetWidth(containerRef?: RefObject<HTMLElement | null>): number {
  const [availableWidth, setAvailableWidth] = useState<number>(() => {
    const measured = containerRef?.current?.clientWidth;
    if (measured && measured > 0) return measured - 8;
    const viewport = typeof window === "undefined" ? 1440 : window.innerWidth;
    return viewport - RAIL_RESERVE_PX;
  });

  useEffect(() => {
    const target = containerRef?.current ?? null;
    if (target !== null) {
      const update = () => {
        const w = target.clientWidth;
        if (w > 0) setAvailableWidth(w - 8);
      };
      update();
      if (typeof ResizeObserver !== "undefined") {
        const observer = new ResizeObserver(update);
        observer.observe(target);
        return () => observer.disconnect();
      }
    }
    const onResize = () => setAvailableWidth(window.innerWidth - RAIL_RESERVE_PX);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [containerRef]);

  return Math.max(320, availableWidth);
}

interface RailSideSheetProps {
  readonly tab: SideSheetTab;
  readonly containerRef?: RefObject<HTMLElement | null>;
  readonly close: () => void;
}

function RailSideSheet({ tab, containerRef, close }: RailSideSheetProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const nickname = useResolvedNickname();

  const preset = useCommPanelStore((s) => s.sheetWidths[tab]);
  const selectedNewsId = useCommPanelStore((s) => s.selectedNewsId);
  const selectedBoardPostId = useCommPanelStore((s) => s.selectedBoardPostId);
  const pinnedSymbol = useCommPanelStore((s) => s.pinnedSymbol);
  const setSheetWidth = useCommPanelStore((s) => s.setSheetWidth);
  const selectNewsItem = useCommPanelStore((s) => s.selectNewsItem);
  const openBoardPost = useCommPanelStore((s) => s.openBoardPost);
  const selectBoardPost = useCommPanelStore((s) => s.selectBoardPost);
  const setPinnedSymbol = useCommPanelStore((s) => s.setPinnedSymbol);
  const setUnreadNews = useCommPanelStore((s) => s.setUnreadNews);

  const activeCell = useSelectionStore((s) => s.activeCell);
  const activeSymbol = useCell(activeCell)?.symbol ?? null;
  const effectiveSymbol = pinnedSymbol ?? activeSymbol;
  const symbolInfo = useSymbolInfo(tab === "symbol" ? effectiveSymbol : null).data;

  const isPush = useMediaQuery(SHEET_PUSH_QUERY);
  const availableWidth = useAvailableSheetWidth(containerRef);

  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [newsHasUnread, setNewsHasUnread] = useState(false);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [boardEditorOpen, setBoardEditorOpen] = useState(false);
  const [nickDialogOpen, setNickDialogOpen] = useState(false);

  const sheetDragging = useRef<{ startX: number; startWidth: number; latestWidth: number } | null>(null);

  useEffect(() => {
    setDragWidth(null);
    sheetDragging.current = null;
  }, [tab]);

  const resolvedWidth = resolveSheetWidthPx(preset, availableWidth);
  const displayedWidth = dragWidth ?? resolvedWidth;
  const layout = sheetPaneLayoutFor(preset, resolvedWidth);
  const mode: SheetDisplayMode = isPush ? "push" : "overlay";
  const maxWidth = resolveSheetWidthPx("wide", availableWidth);

  const onSheetResizeDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    sheetDragging.current = { startX: event.clientX, startWidth: resolvedWidth, latestWidth: resolvedWidth };
    setDragWidth(resolvedWidth);
  };

  const onSheetResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (sheetDragging.current === null) return;
    const delta = sheetDragging.current.startX - event.clientX;
    const next = clampSheetDragWidth(sheetDragging.current.startWidth + delta, availableWidth);
    sheetDragging.current.latestWidth = next;
    setDragWidth(next);
  };

  const onSheetResizeUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (sheetDragging.current === null) return;
    const finalWidth = sheetDragging.current.latestWidth;
    sheetDragging.current = null;
    setDragWidth(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setSheetWidth(tab, nearestSheetPreset(finalWidth, availableWidth));
  };

  const onSheetResizeDoubleClick = () => {
    setSheetWidth(tab, preset === "narrow" ? "half" : "narrow");
  };

  const onSheetResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setSheetWidth(tab, stepSheetPreset(preset, "wider"));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setSheetWidth(tab, stepSheetPreset(preset, "narrower"));
    }
  };

  const handleMarkAllNewsRead = async () => {
    if (!signedIn || !newsHasUnread || markingAllRead) return;
    setMarkingAllRead(true);
    try {
      await markInboxRead({ all: true });
      setUnreadNews(0);
      setNewsHasUnread(false);
      void queryClient.invalidateQueries({ queryKey: ["community", "inbox"] });
    } catch {
      return;
    } finally {
      setMarkingAllRead(false);
    }
  };

  const handleOpenBoardEditor = () => {
    if (!signedIn) return;
    if (nickname === null) {
      setNickDialogOpen(true);
      return;
    }
    setBoardEditorOpen(true);
  };

  const isPinned = pinnedSymbol !== null;

  return (
    <aside
      className="comm-sheet phone:hidden"
      style={{ width: displayedWidth }}
      aria-label={`${SHEET_TITLES[tab]} 판`}
      data-testid="comm-panel"
      data-panel-kind={tab}
      data-sheet-preset={preset}
      data-sheet-layout={layout}
      data-sheet-mode={mode}
    >
      <div
        className="comm-panel-resize"
        data-testid="comm-panel-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="판 폭 조절"
        aria-valuenow={displayedWidth}
        aria-valuemin={SHEET_MIN_DRAG_WIDTH}
        aria-valuemax={maxWidth}
        tabIndex={0}
        onPointerDown={onSheetResizeDown}
        onPointerMove={onSheetResizeMove}
        onPointerUp={onSheetResizeUp}
        onPointerCancel={onSheetResizeUp}
        onDoubleClick={onSheetResizeDoubleClick}
        onKeyDown={onSheetResizeKeyDown}
      />

      <div className="comm-panel-inner">
        <header className="comm-sheet-header">
          <div className="comm-sheet-title-group">
            <h3 className="comm-sheet-title">{SHEET_TITLES[tab]}</h3>
            {tab === "symbol" && effectiveSymbol && (
              <div className="comm-symbol-identity">
                <strong className="comm-symbol-name">{symbolInfo?.name ?? effectiveSymbol}</strong>
                <span className="comm-symbol-code num">{effectiveSymbol}</span>
              </div>
            )}
          </div>

          <div className="comm-sheet-actions">
            {tab === "symbol" && effectiveSymbol && (
              <button
                type="button"
                className="btn-ghost btn-sm"
                aria-pressed={isPinned}
                onClick={() => setPinnedSymbol(isPinned ? null : effectiveSymbol)}
              >
                <PinIcon size={13} filled={isPinned} />
                <span>{isPinned ? "고정 해제" : "종목 고정"}</span>
              </button>
            )}

            {tab === "news" && (
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={!signedIn || !newsHasUnread || markingAllRead}
                onClick={() => void handleMarkAllNewsRead()}
              >
                모두 읽음
              </button>
            )}

            {tab === "board" && (
              <>
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={!signedIn}
                  onClick={handleOpenBoardEditor}
                >
                  <PenIcon size={13} />
                  <span>글쓰기</span>
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="게시판 페이지로"
                  title="게시판 페이지로"
                  onClick={() => {
                    close();
                    navigate("/board");
                  }}
                >
                  <ExternalLinkIcon size={14} />
                </button>
              </>
            )}

            <Segmented
              label="판 폭"
              variant="plain"
              size="xs"
              options={WIDTH_PRESET_OPTIONS}
              value={preset}
              onChange={(next) => setSheetWidth(tab, next)}
            />

            <button
              type="button"
              className="icon-btn"
              aria-label="판 닫기"
              title="닫기 (Esc)"
              onClick={close}
            >
              <CloseIcon size={14} />
            </button>
          </div>
        </header>

        <div className="comm-sheet-body">
          {tab === "symbol" && <SymbolNotesTab layout={layout} />}
          {tab === "news" && (
            <NewsTab
              layout={layout}
              selectedId={selectedNewsId}
              onSelectId={selectNewsItem}
              onOpenBoardPost={openBoardPost}
              onUnreadChange={setNewsHasUnread}
            />
          )}
          {tab === "board" && (
            <BoardSheetTab
              layout={layout}
              selectedPostId={selectedBoardPostId}
              onSelectPost={selectBoardPost}
              editorOpen={boardEditorOpen}
              onCloseEditor={() => setBoardEditorOpen(false)}
              onOpenEditor={handleOpenBoardEditor}
            />
          )}
        </div>
      </div>

      <NicknameDialog
        open={nickDialogOpen}
        onClose={() => setNickDialogOpen(false)}
        onSaved={() => {
          setNickDialogOpen(false);
          setBoardEditorOpen(true);
        }}
      />
    </aside>
  );
}

export function CommPanel({ layer, containerRef }: CommPanelProps) {
  const open = useCommPanelStore((s) => s.open);
  const tab = useCommPanelStore((s) => s.tab);
  const close = useCommPanelStore((s) => s.close);

  const visible = open && !(layer === "page" && tab === "symbol");
  usePanelEscape(visible, layer, close);

  if (!visible) return null;
  return <RailSideSheet tab={tab} containerRef={containerRef} close={close} />;
}
