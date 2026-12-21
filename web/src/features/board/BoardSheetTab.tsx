import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type BoardFeed, fetchPosts } from "../../api/community";
import { useAccountStore } from "../../stores/account";
import type { SheetPaneLayout } from "../community/sheetLayout";
import { SheetSplitPanes } from "../community/SheetSplitPanes";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Segmented } from "../ui/Segmented";
import { BOARD_FEED_OPTIONS, BoardMiniItem, mergePinnedNotices } from "./BoardPostRow";
import { PostDetailView } from "./PostDetailView";
import { PostEditorDialog } from "./PostEditorDialog";
import "./board.css";

const SHEET_LIMIT = 24;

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
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const [feed, setFeed] = useState<BoardFeed>("popular");

  const postsQuery = useQuery({
    queryKey: ["community", "board", "sheet", "analysis", feed],
    queryFn: ({ signal }) =>
      fetchPosts(
        {
          kind: "analysis",
          feed,
          limit: SHEET_LIMIT,
          offset: 0,
        },
        signal,
      ),
    staleTime: 20_000,
  });

  const notices = useMemo(
    () => (postsQuery.data?.notices ?? []).slice(0, 3),
    [postsQuery.data?.notices],
  );
  const posts = postsQuery.data?.posts ?? [];
  const combinedItems = useMemo(() => mergePinnedNotices(notices, posts), [notices, posts]);

  const effectivePostId =
    layout === "split"
      ? (selectedPostId ?? posts[0]?.id ?? notices[0]?.id ?? null)
      : selectedPostId;

  const listPane = (
    <>
      <div className="board-sheet-controls">
        <Segmented
          label="게시판 정렬"
          variant="plain"
          size="xs"
          options={BOARD_FEED_OPTIONS}
          value={feed}
          onChange={(next) => setFeed(next)}
        />
      </div>

      <div className="board-sheet-list">
        {postsQuery.isPending ? (
          <Skeleton label="게시글을 불러오는 중" shape="row" rows={6} />
        ) : postsQuery.isError ? (
          <ErrorState message="게시글을 불러오지 못했습니다" retry={() => void postsQuery.refetch()} />
        ) : (
          <>
            {combinedItems.map((item) => (
              <BoardMiniItem
                key={item.id}
                post={item}
                selected={effectivePostId === item.id}
                onSelect={() => onSelectPost(item.id)}
              />
            ))}
            {posts.length === 0 && (
              <EmptyState
                title="조건에 맞는 글이 없습니다"
                action={signedIn ? "첫 글 쓰기" : undefined}
                onAction={signedIn ? onOpenEditor : undefined}
              />
            )}
          </>
        )}
      </div>
    </>
  );

  const detailPane = effectivePostId !== null ? (
    <PostDetailView
      key={effectivePostId}
      postId={effectivePostId}
      showBack={false}
      onBack={() => onSelectPost(null)}
    />
  ) : (
    <EmptyState title="글을 선택하면 본문이 표시됩니다" />
  );

  return (
    <SheetSplitPanes
      layout={layout}
      list={listPane}
      detail={detailPane}
      detailClassName="board-sheet-detail"
    >
      <PostEditorDialog
        open={editorOpen}
        onClose={onCloseEditor}
        onCreated={(post) => {
          onCloseEditor();
          void queryClient.invalidateQueries({ queryKey: ["community", "board"] });
          void queryClient.invalidateQueries({ queryKey: ["community", "my-level"] });
          void queryClient.invalidateQueries({ queryKey: ["community", "profile"] });
          onSelectPost(post.id);
        }}
      />
    </SheetSplitPanes>
  );
}
