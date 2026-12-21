import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BOARD_CATEGORIES,
  type BoardFeed,
  fetchPosts,
  formatCommunityTime,
} from "../../api/community";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import type { SheetPaneLayout } from "../community/sheetLayout";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Badge } from "../ui/Badge";
import { Chip } from "../ui/Chip";
import { Segmented } from "../ui/Segmented";
import { BoardPostCard } from "./BoardPostCard";
import { PostDetailView } from "./PostDetailView";
import { PostEditorDialog } from "./PostEditorDialog";
import "./board.css";

const SHEET_LIMIT = 24;

const FEED_OPTIONS = [
  { value: "popular", label: "인기" },
  { value: "picks", label: "운영 추천" },
  { value: "latest", label: "최신" },
] as const;

export interface BoardSheetTabProps {
  readonly layout: SheetPaneLayout;
  readonly selectedPostId: string | null;
  readonly onSelectPost: (postId: string | null) => void;
  readonly editorOpen: boolean;
  readonly onCloseEditor: () => void;
  readonly onOpenEditor: () => void;
}

export function BoardSheetTab({
  layout,
  selectedPostId,
  onSelectPost,
  editorOpen,
  onCloseEditor,
  onOpenEditor,
}: BoardSheetTabProps) {
  const queryClient = useQueryClient();
  const isOp = useIsOperator();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const [feed, setFeed] = useState<BoardFeed>("popular");
  const [cat, setCat] = useState<string | null>(null);

  const postKind = cat === "notice" ? "notice" : "analysis";

  const postsQuery = useQuery({
    queryKey: ["community", "board", "sheet", postKind, feed, cat],
    queryFn: ({ signal }) =>
      fetchPosts(
        {
          kind: postKind,
          feed,
          cat: cat ?? undefined,
          limit: SHEET_LIMIT,
          offset: 0,
        },
        signal,
      ),
    staleTime: 20_000,
  });

  const notices = (postsQuery.data?.notices ?? []).slice(0, 3);
  const posts = postsQuery.data?.posts ?? [];
  const effectivePostId =
    layout === "split"
      ? (selectedPostId ?? posts[0]?.id ?? notices[0]?.id ?? null)
      : selectedPostId;

  return (
    <div className="comm-sheet-panes" data-sheet-layout={layout}>
      <div className="comm-sheet-pane comm-sheet-pane-list" data-sheet-pane="list">
        <div className="board-sheet-controls">
          <Segmented
            label="게시판 정렬"
            variant="plain"
            size="xs"
            options={FEED_OPTIONS}
            value={feed}
            onChange={(next) => setFeed(next)}
          />
          <div className="board-category-chips" role="group" aria-label="분류 필터">
            <Chip size="xs" pressed={cat === null} onPressedChange={() => setCat(null)}>
              전체
            </Chip>
            {BOARD_CATEGORIES.map((item) => (
              <Chip
                key={item.id}
                size="xs"
                pressed={cat === item.id}
                onPressedChange={(pressed) => setCat(pressed ? item.id : null)}
              >
                {item.label}
              </Chip>
            ))}
          </div>
        </div>

        <div className="board-sheet-list">
          {notices.length > 0 && (
            <section className="board-sheet-notices" aria-label="고정 공지">
              {notices.map((notice) => {
                const isSelected = effectivePostId === notice.id;
                return (
                  <button
                    key={notice.id}
                    type="button"
                    className="board-notice-row board-notice-row-btn"
                    data-post-id={notice.id}
                    data-selected={isSelected ? "true" : undefined}
                    aria-current={isSelected ? "true" : undefined}
                    onClick={() => onSelectPost(notice.id)}
                  >
                    <Badge tone="warning">공지</Badge>
                    <span className="board-notice-title">{notice.title || notice.body.slice(0, 60)}</span>
                    <span className="comm-time num">{formatCommunityTime(notice.createdAtMs)}</span>
                  </button>
                );
              })}
            </section>
          )}

          {postsQuery.isPending ? (
            <Skeleton label="게시글을 불러오는 중" shape="card" rows={4} />
          ) : postsQuery.isError ? (
            <ErrorState message="게시글을 불러오지 못했습니다" retry={() => void postsQuery.refetch()} />
          ) : posts.length === 0 ? (
            <EmptyState
              title="조건에 맞는 글이 없습니다"
              action={signedIn ? "첫 글 쓰기" : undefined}
              onAction={signedIn ? onOpenEditor : undefined}
            />
          ) : (
            posts.map((post) => (
              <BoardPostCard
                key={post.id}
                post={post}
                isOperator={isOp}
                compact
                selected={effectivePostId === post.id}
                onSelect={(picked) => onSelectPost(picked.id)}
              />
            ))
          )}
        </div>
      </div>

      {layout === "split" && (
        <div className="comm-sheet-pane comm-sheet-pane-detail board-sheet-detail" data-sheet-pane="detail">
          {effectivePostId !== null ? (
            <PostDetailView
              key={effectivePostId}
              postId={effectivePostId}
              showBack={false}
              onBack={() => onSelectPost(null)}
            />
          ) : (
            <EmptyState title="글을 선택하면 본문이 표시됩니다" />
          )}
        </div>
      )}

      <PostEditorDialog
        open={editorOpen}
        onClose={onCloseEditor}
        onCreated={(post) => {
          onCloseEditor();
          void queryClient.invalidateQueries({ queryKey: ["community", "board"] });
          onSelectPost(post.id);
        }}
      />
    </div>
  );
}
