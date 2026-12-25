import { type RefObject, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { type BoardFeed, markInboxRead } from "../../api/community";
import { useMediaQuery } from "../../lib/media";
import { useAccountStore } from "../../stores/account";
import { useCommPanelStore } from "../../stores/commPanel";
import { CloseIcon, ExternalLinkIcon, PenIcon } from "../../ui/icons";
import { BOARD_FEED_OPTIONS } from "../board/BoardPostRow";
import { BoardSheetTab } from "../board/BoardSheetTab";
import { type PageId, pathOfPage } from "../page-rail/pages";
import { RequestsSheetTab } from "../requests/RequestsSheetTab";
import { Segmented } from "../ui/Segmented";
import { shouldHandleCommunityEscape, usePageLayerEscape } from "./communityEscape";
import { NewsTab } from "./NewsTab";
import { SheetResizeHandle } from "./SheetResizeHandle";
import { PriceAlertsTab } from "../price-alerts/PriceAlertsTab";
import { NicknameDialog, useResolvedNickname } from "./NicknameDialog";
import {
  nearestSheetPreset,
  resolveSheetWidthPx,
  SHEET_PUSH_QUERY,
  type SheetDisplayMode,
  sheetPaneLayoutFor,
  type SheetWidthPreset,
  type SideSheetTab,
  stepSheetPreset,
} from "./sheetLayout";
import { useAvailableSheetWidth } from "./useAvailableSheetWidth";
import "./community.css";

const SHEET_TITLES: Readonly<Record<SideSheetTab, string>> = {
  alerts: "가격 알림",
  news: "소식",
  board: "게시판",
  requests: "요청사항",
};

const WIDTH_PRESET_OPTIONS = [
  { value: "narrow", label: "좁게" },
  { value: "half", label: "절반" },
  { value: "wide", label: "넓게" },
] as const satisfies readonly { readonly value: SheetWidthPreset; readonly label: string }[];

export interface CommPanelProps {
  readonly page: PageId;
  readonly containerRef?: RefObject<HTMLElement | null>;
}

function usePanelEscape(open: boolean, layer: "workspace" | "page", close: () => void): void {
  useEffect(() => {
    if (!open || layer !== "workspace") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shouldHandleCommunityEscape(event)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close, layer, open]);

  usePageLayerEscape(open && layer === "page", close);
}

interface RailSideSheetProps {
  readonly page: PageId;
  readonly tab: SideSheetTab;
  readonly containerRef?: RefObject<HTMLElement | null>;
  readonly close: () => void;
}

function RailSideSheet({ page, tab, containerRef, close }: RailSideSheetProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const nickname = useResolvedNickname();

  const preset = useCommPanelStore((s) => s.sheetWidths[tab]);
  const sheetDragWidth = useCommPanelStore((s) => s.sheetDragWidth);
  const selectedNewsId = useCommPanelStore((s) => s.selectedNewsId);
  const selectedBoardPostId = useCommPanelStore((s) => s.selectedBoardPostId);
  const setSheetDragWidth = useCommPanelStore((s) => s.setSheetDragWidth);
  const setSheetWidth = useCommPanelStore((s) => s.setSheetWidth);
  const setSelectedNewsId = useCommPanelStore((s) => s.setSelectedNewsId);
  const openBoardPost = useCommPanelStore((s) => s.openBoardPost);
  const selectBoardPost = useCommPanelStore((s) => s.selectBoardPost);
  const openRequest = useCommPanelStore((s) => s.openRequest);
  const composeRequest = useCommPanelStore((s) => s.composeRequest);
  const composingRequest = useCommPanelStore((s) => s.selectedRequestId === null);
  const setUnreadNews = useCommPanelStore((s) => s.setUnreadNews);

  const isPush = useMediaQuery(SHEET_PUSH_QUERY);
  const availableWidth = useAvailableSheetWidth({ containerRef });

  const [newsHasUnread, setNewsHasUnread] = useState(false);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [boardFeed, setBoardFeed] = useState<BoardFeed>("popular");
  const [boardEditorOpen, setBoardEditorOpen] = useState(false);
  const [nickDialogOpen, setNickDialogOpen] = useState(false);

  useEffect(() => {
    setSheetDragWidth(null);
    return () => setSheetDragWidth(null);
  }, [setSheetDragWidth, tab]);

  const resolvedWidth = resolveSheetWidthPx(preset, availableWidth);
  const displayedWidth = sheetDragWidth ?? resolvedWidth;
  const layout = sheetPaneLayoutFor(preset, resolvedWidth);
  const mode: SheetDisplayMode = isPush ? "push" : "overlay";
  const maxWidth = resolveSheetWidthPx("wide", availableWidth);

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
      <SheetResizeHandle
        key={tab}
        width={resolvedWidth}
        shownWidth={displayedWidth}
        maxWidth={maxWidth}
        availableWidth={availableWidth}
        onDrag={setSheetDragWidth}
        onRelease={(width) => setSheetWidth(tab, nearestSheetPreset(width, availableWidth))}
        onStep={(direction) => setSheetWidth(tab, stepSheetPreset(preset, direction))}
        onReset={() => setSheetWidth(tab, preset === "narrow" ? "half" : "narrow")}
      />

      <div className="comm-panel-inner">
        <header className="comm-sheet-header">
          <div className="comm-sheet-title-group">
            <h3 className="comm-sheet-title">{SHEET_TITLES[tab]}</h3>
            {tab === "board" && (
              <Segmented
                label="게시판 정렬"
                variant="plain"
                size="xs"
                options={BOARD_FEED_OPTIONS}
                value={boardFeed}
                onChange={(next) => setBoardFeed(next)}
              />
            )}
          </div>

          <div className="comm-sheet-actions">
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
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={!signedIn}
                onClick={handleOpenBoardEditor}
              >
                <PenIcon size={13} />
                <span>글쓰기</span>
              </button>
            )}

            {tab === "requests" && signedIn && (layout === "single" || !composingRequest) && (
              <button type="button" className="btn-ghost btn-sm" onClick={composeRequest}>
                <PenIcon size={13} />
                <span>새 요청</span>
              </button>
            )}

            {tab !== "news" && tab !== "alerts" && (
              <button
                type="button"
                className="icon-btn"
                aria-label={`${SHEET_TITLES[tab]} 페이지로`}
                title={`${SHEET_TITLES[tab]} 페이지로`}
                onClick={() => {
                  close();
                  void navigate(pathOfPage(tab));
                }}
              >
                <ExternalLinkIcon size={14} />
              </button>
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
          {tab === "news" && (
            <NewsTab
              expandedId={selectedNewsId}
              onExpand={setSelectedNewsId}
              onOpenBoardPost={(postId) => {
                if (page === "board") void navigate(`/board/${encodeURIComponent(postId)}`);
                else openBoardPost(postId);
              }}
              onOpenRequest={(requestId) => {
                if (page === "requests") void navigate(`/requests/${encodeURIComponent(requestId)}`);
                else openRequest(requestId);
              }}
              onUnreadChange={setNewsHasUnread}
            />
          )}
          {tab === "board" && (
            <BoardSheetTab
              layout={layout}
              feed={boardFeed}
              selectedPostId={selectedBoardPostId}
              onSelectPost={selectBoardPost}
              editorOpen={boardEditorOpen}
              onCloseEditor={() => setBoardEditorOpen(false)}
              onOpenEditor={handleOpenBoardEditor}
            />
          )}
          {tab === "alerts" && <PriceAlertsTab />}
          {tab === "requests" && <RequestsSheetTab layout={layout} />}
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

export function CommPanel({ page, containerRef }: CommPanelProps) {
  const open = useCommPanelStore((s) => s.open);
  const tab = useCommPanelStore((s) => s.tab);
  const close = useCommPanelStore((s) => s.close);

  usePanelEscape(open, page === "workspace" ? "workspace" : "page", close);

  if (!open) return null;
  return <RailSideSheet page={page} tab={tab} containerRef={containerRef} close={close} />;
}
