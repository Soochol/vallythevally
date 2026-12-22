import { type FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type BoardFeed, fetchPosts, type PostItem } from "../../api/community";
import { useSymbolInfos } from "../../api/queries";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useCommPanelStore } from "../../stores/commPanel";
import { CloseIcon, PenIcon, SearchIcon } from "../../ui/icons";
import { usePageLayerEscape } from "../community/communityEscape";
import { NicknameDialog, useResolvedNickname } from "../community/NicknameDialog";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { PageFrame } from "../pages/PageFrame";
import { Segmented } from "../ui/Segmented";
import { BOARD_FEED_OPTIONS, BoardMiniItem, BoardRowItem, mergePinnedNotices } from "./BoardPostRow";
import { PhoneBoardListView } from "./PhoneBoardListView";
import { PhonePostDetailView } from "./PhonePostDetailView";
import { PostDetailView } from "./PostDetailView";
import { PostEditorDialog } from "./PostEditorDialog";
import "./board.css";

const PAGE_LIMIT = 24;

export interface BoardFilterState {
  readonly feed: BoardFeed;
  readonly cat: "notice" | null;
  readonly symbol: string | null;
  readonly q: string | null;
}

export function parseBoardQuery(params: URLSearchParams): BoardFilterState {
  const rawFeed = params.get("feed");
  const feed: BoardFeed = rawFeed === "latest" ? "latest" : "popular";
  const rawCat = params.get("cat")?.trim() ?? "";
  const rawSymbol = params.get("symbol")?.trim().toUpperCase() ?? "";
  const rawQ = params.get("q")?.trim() ?? "";
  return {
    feed,
    cat: rawCat === "notice" ? "notice" : null,
    symbol: /^[0-9A-Za-z]{6}$/.test(rawSymbol) ? rawSymbol : null,
    q: rawQ !== "" ? rawQ : null,
  };
}

export function buildBoardSearchParams(filter: BoardFilterState): URLSearchParams {
  const next = new URLSearchParams();
  if (filter.feed !== "popular") next.set("feed", filter.feed);
  if (filter.cat) next.set("cat", filter.cat);
  if (filter.symbol) next.set("symbol", filter.symbol);
  if (filter.q) next.set("q", filter.q);
  return next;
}

export function extractBoardPostId(pathname: string, paramId?: string): string | null {
  if (paramId && paramId.trim() !== "") return paramId;
  const match = /^\/board\/([^/]+)\/?$/.exec(pathname);
  return match ? decodeURIComponent(match[1]!) : null;
}

interface DesktopBoardViewProps {
  readonly postId: string | null;
  readonly filter: BoardFilterState;
  readonly search: string;
  readonly searchDraft: string;
  readonly notices: readonly PostItem[];
  readonly posts: readonly PostItem[];
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly hasMore: boolean;
  readonly signedIn: boolean;
  readonly modalOpen: boolean;
  readonly onSearchDraftChange: (value: string) => void;
  readonly onSearchSubmit: (event: FormEvent<HTMLFormElement>) => void;
  readonly onUpdateFilter: (patch: Partial<BoardFilterState>) => void;
  readonly onRetry: () => void;
  readonly onLoadMore: () => void;
  readonly onOpenComposer: () => void;
  readonly onClosePost: () => void;
}

function DesktopBoardView({
  postId,
  filter,
  search,
  searchDraft,
  notices,
  posts,
  isPending,
  isError,
  hasMore,
  signedIn,
  modalOpen,
  onSearchDraftChange,
  onSearchSubmit,
  onUpdateFilter,
  onRetry,
  onLoadMore,
  onOpenComposer,
  onClosePost,
}: DesktopBoardViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const splitListRef = useRef<HTMLDivElement>(null);
  const readPaneRef = useRef<HTMLDivElement>(null);
  const savedScrollTopRef = useRef(0);
  const prevPostIdRef = useRef<string | null>(postId);
  const centeredSplitRef = useRef(false);

  const combinedItems = useMemo(
    () => mergePinnedNotices(notices, posts, filter.cat !== "notice"),
    [notices, posts, filter.cat],
  );

  const visibleSymbolCodes = useMemo(() => {
    if (postId !== null) return [];
    const seen = new Set<string>();
    for (const item of combinedItems) {
      for (const code of item.symbols.slice(0, 2)) {
        seen.add(code);
      }
    }
    return [...seen];
  }, [postId, combinedItems]);

  const symbolInfos = useSymbolInfos(visibleSymbolCodes, { enabled: postId === null });
  const symbolNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const info of symbolInfos) {
      if (info.code && info.name) map.set(info.code, info.name);
    }
    return map;
  }, [symbolInfos]);

  useLayoutEffect(() => {
    const prev = prevPostIdRef.current;
    prevPostIdRef.current = postId;
    const stage = rootRef.current?.closest<HTMLElement>(".page-stage");
    if (!stage) return;
    if (prev === null && postId !== null) {
      stage.scrollTop = 0;
    } else if (prev !== null && postId === null) {
      stage.scrollTop = savedScrollTopRef.current;
    }
  }, [postId]);

  useEffect(() => {
    if (postId === null) return;
    if (readPaneRef.current) readPaneRef.current.scrollTop = 0;
  }, [postId]);

  useEffect(() => {
    if (postId === null) {
      centeredSplitRef.current = false;
      return;
    }
    if (centeredSplitRef.current) return;
    const box = splitListRef.current;
    const cur = box?.querySelector<HTMLElement>('[data-selected="true"]');
    if (box && cur) {
      const boxRect = box.getBoundingClientRect();
      const curRect = cur.getBoundingClientRect();
      box.scrollTop += curRect.top - boxRect.top - box.clientHeight / 2 + curRect.height / 2;
      centeredSplitRef.current = true;
    }
  }, [postId, combinedItems.length]);

  const canHandleEscape = useCallback(
    () => !useCommPanelStore.getState().open && !modalOpen,
    [modalOpen],
  );
  usePageLayerEscape(postId !== null, onClosePost, canHandleEscape);

  const handleRowSelect = () => {
    const stage = rootRef.current?.closest<HTMLElement>(".page-stage");
    if (stage) savedScrollTopRef.current = stage.scrollTop;
  };

  const headerActions = (
    <button
      type="button"
      className="btn-primary btn-sm"
      disabled={!signedIn}
      onClick={onOpenComposer}
    >
      <PenIcon size={14} />
      <span>글쓰기</span>
    </button>
  );

  const emptyState = posts.length === 0 ? (
    <EmptyState
      title="조건에 맞는 글이 없습니다"
      action={signedIn ? "첫 글 쓰기" : undefined}
      onAction={signedIn ? onOpenComposer : undefined}
    />
  ) : null;

  const moreButton = hasMore ? (
    <div className="board-more">
      <button type="button" className="btn" onClick={onLoadMore}>
        더 보기
      </button>
    </div>
  ) : null;

  return (
    <PageFrame title="게시판" actions={headerActions}>
      <div
        ref={rootRef}
        className="board-page"
        data-split={postId !== null ? "true" : undefined}
      >
        <div className="board-controls">
          <Segmented
            label="게시판 정렬"
            variant="plain"
            size="sm"
            options={BOARD_FEED_OPTIONS}
            value={filter.feed}
            onChange={(next) => onUpdateFilter({ feed: next })}
          />

          <form className="board-search-form" onSubmit={onSearchSubmit}>
            <div className="board-search-wrap">
              <SearchIcon size={14} />
              <input
                type="text"
                className="board-search-input"
                value={searchDraft}
                aria-label="게시판 검색"
                placeholder="제목, 내용 검색"
                onChange={(event) => onSearchDraftChange(event.target.value)}
              />
              {searchDraft !== "" && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="검색어 지우기"
                  onClick={() => {
                    onSearchDraftChange("");
                    onUpdateFilter({ q: null });
                  }}
                >
                  <CloseIcon size={12} />
                </button>
              )}
            </div>
          </form>
        </div>

        {(filter.cat === "notice" || filter.symbol !== null || filter.q !== null) && (
          <div className="board-active-filters">
            {filter.cat === "notice" && (
              <span className="board-active-filter">
                <span>공지</span>
                <button
                  type="button"
                  className="board-filter-clear"
                  aria-label="공지 필터 해제"
                  onClick={() => onUpdateFilter({ cat: null })}
                >
                  <CloseIcon size={12} />
                </button>
              </span>
            )}
            {filter.symbol !== null && (
              <span className="board-active-filter">
                <span>종목 {filter.symbol}</span>
                <button
                  type="button"
                  className="board-filter-clear"
                  aria-label="종목 필터 해제"
                  onClick={() => onUpdateFilter({ symbol: null })}
                >
                  <CloseIcon size={12} />
                </button>
              </span>
            )}
            {filter.q !== null && (
              <span className="board-active-filter">
                <span>검색: {filter.q}</span>
                <button
                  type="button"
                  className="board-filter-clear"
                  aria-label="검색 필터 해제"
                  onClick={() => {
                    onSearchDraftChange("");
                    onUpdateFilter({ q: null });
                  }}
                >
                  <CloseIcon size={12} />
                </button>
              </span>
            )}
          </div>
        )}

        {postId !== null ? (
          <div className="bl-split page-split" data-testid="board-split">
            <div ref={splitListRef} className="bl-list" data-testid="board-list">
              {isPending ? (
                <Skeleton label="게시글을 불러오는 중" shape="row" rows={8} />
              ) : isError ? (
                <ErrorState message="게시글을 불러오지 못했습니다" retry={onRetry} />
              ) : (
                <>
                  {combinedItems.map((item) => (
                    <BoardMiniItem
                      key={item.id}
                      post={item}
                      to={`/board/${encodeURIComponent(item.id)}${search}`}
                      selected={item.id === postId}
                    />
                  ))}
                  {emptyState}
                  {moreButton}
                </>
              )}
            </div>
            <div ref={readPaneRef} className="bl-read" data-testid="board-read-pane">
              <PostDetailView
                key={postId}
                postId={postId}
                showBack={false}
                onBack={onClosePost}
                onClose={onClosePost}
              />
            </div>
          </div>
        ) : isPending ? (
          <Skeleton label="게시글을 불러오는 중" shape="row" rows={8} />
        ) : isError ? (
          <ErrorState message="게시글을 불러오지 못했습니다" retry={onRetry} />
        ) : (
          <>
            <div className="bl-list" data-testid="board-list">
              {combinedItems.map((item) => (
                <BoardRowItem
                  key={item.id}
                  post={item}
                  to={`/board/${encodeURIComponent(item.id)}${search}`}
                  symbolNames={symbolNames}
                  onSelect={handleRowSelect}
                />
              ))}
              {emptyState}
            </div>
            {moreButton}
          </>
        )}
      </div>
    </PageFrame>
  );
}

export function BoardPage() {
  const params = useParams<{ id?: string; postId?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const desktop = useMediaQuery(DESKTOP_QUERY);

  const isOp = useIsOperator();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const nickname = useResolvedNickname();

  const postId = extractBoardPostId(location.pathname, params.postId ?? params.id);
  const filter = parseBoardQuery(searchParams);

  const [searchDraft, setSearchDraft] = useState(filter.q ?? "");
  const [extraOffset, setExtraOffset] = useState(0);
  const [loadedMore, setLoadedMore] = useState<readonly PostItem[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [nickDialogOpen, setNickDialogOpen] = useState(false);

  useEffect(() => {
    setSearchDraft(filter.q ?? "");
  }, [filter.q]);

  useEffect(() => {
    setExtraOffset(0);
    setLoadedMore([]);
  }, [filter.feed, filter.cat, filter.symbol, filter.q]);

  const updateFilter = (patch: Partial<BoardFilterState>) => {
    const next: BoardFilterState = { ...filter, ...patch };
    setExtraOffset(0);
    setLoadedMore([]);
    setSearchParams(buildBoardSearchParams(next));
  };

  const postKind = filter.cat === "notice" ? "notice" : "analysis";

  const postsQuery = useQuery({
    queryKey: ["community", "board", postKind, filter.feed, filter.cat, filter.symbol, filter.q],
    queryFn: ({ signal }) =>
      fetchPosts(
        {
          kind: postKind,
          feed: filter.feed,
          cat: filter.cat ?? undefined,
          symbol: filter.symbol ?? undefined,
          q: filter.q ?? undefined,
          limit: PAGE_LIMIT,
          offset: 0,
        },
        signal,
      ),
    enabled: desktop || postId === null,
    staleTime: 20_000,
  });

  const notices = useMemo(
    () => (postsQuery.data?.notices ?? []).slice(0, 3),
    [postsQuery.data?.notices],
  );
  const posts = useMemo(() => {
    const basePosts = postsQuery.data?.posts ?? [];
    const seenIds = new Set(basePosts.map((p) => p.id));
    return [...basePosts, ...loadedMore.filter((p) => !seenIds.has(p.id))];
  }, [postsQuery.data?.posts, loadedMore]);

  const hasMore = (postsQuery.data?.hasMore ?? false) && posts.length < (postsQuery.data?.total ?? 0);

  const handleLoadMore = async () => {
    const nextOffset = extraOffset + PAGE_LIMIT;
    const more = await fetchPosts({
      kind: postKind,
      feed: filter.feed,
      cat: filter.cat ?? undefined,
      symbol: filter.symbol ?? undefined,
      q: filter.q ?? undefined,
      limit: PAGE_LIMIT,
      offset: nextOffset,
    });
    setExtraOffset(nextOffset);
    setLoadedMore((prev) => [...prev, ...more.posts]);
  };

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = searchDraft.trim();
    updateFilter({ q: trimmed === "" ? null : trimmed });
  };

  const handleOpenComposer = () => {
    if (!signedIn) return;
    if (nickname === null) {
      setNickDialogOpen(true);
      return;
    }
    setEditorOpen(true);
  };

  const handleClosePost = useCallback(() => {
    navigate({ pathname: "/board", search: location.search });
  }, [navigate, location.search]);

  const dialogs = (
    <>
      <PostEditorDialog
        open={editorOpen}
        initialSymbol={filter.symbol ?? undefined}
        onClose={() => setEditorOpen(false)}
        onCreated={(post) => {
          setEditorOpen(false);
          void queryClient.invalidateQueries({ queryKey: ["community", "board"] });
          void queryClient.invalidateQueries({ queryKey: ["community", "my-level"] });
          void queryClient.invalidateQueries({ queryKey: ["community", "profile"] });
          navigate(`/board/${encodeURIComponent(post.id)}`);
        }}
      />

      <NicknameDialog
        open={nickDialogOpen}
        onClose={() => setNickDialogOpen(false)}
        onSaved={() => {
          setNickDialogOpen(false);
          setEditorOpen(true);
        }}
      />
    </>
  );

  if (!desktop) {
    if (postId !== null) {
      return (
        <PhonePostDetailView
          key={postId}
          postId={postId}
          onBack={handleClosePost}
        />
      );
    }
    return (
      <>
        <PhoneBoardListView
          activeFeed={filter.feed}
          noticeOnly={filter.cat === "notice"}
          filter={filter}
          search={location.search}
          searchDraft={searchDraft}
          notices={notices}
          posts={posts}
          isPending={postsQuery.isPending}
          isError={postsQuery.isError}
          hasMore={hasMore}
          isOperator={isOp}
          signedIn={signedIn}
          onSearchDraftChange={setSearchDraft}
          onSearchSubmit={handleSearchSubmit}
          onUpdateFilter={updateFilter}
          onRetry={() => void postsQuery.refetch()}
          onLoadMore={() => void handleLoadMore()}
          onOpenComposer={handleOpenComposer}
        />
        {dialogs}
      </>
    );
  }

  return (
    <>
      <DesktopBoardView
        postId={postId}
        filter={filter}
        search={location.search}
        searchDraft={searchDraft}
        notices={notices}
        posts={posts}
        isPending={postsQuery.isPending}
        isError={postsQuery.isError}
        hasMore={hasMore}
        signedIn={signedIn}
        modalOpen={editorOpen || nickDialogOpen}
        onSearchDraftChange={setSearchDraft}
        onSearchSubmit={handleSearchSubmit}
        onUpdateFilter={updateFilter}
        onRetry={() => void postsQuery.refetch()}
        onLoadMore={() => void handleLoadMore()}
        onOpenComposer={handleOpenComposer}
        onClosePost={handleClosePost}
      />
      {dialogs}
    </>
  );
}
