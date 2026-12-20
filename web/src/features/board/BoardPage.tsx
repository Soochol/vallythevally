import { type FormEvent, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BOARD_CATEGORIES,
  type BoardFeed,
  categoryLabelOf,
  fetchPosts,
  formatCommunityTime,
  type PostItem,
} from "../../api/community";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { CloseIcon, PenIcon, SearchIcon } from "../../ui/icons";
import { ImportantNoticeBanner } from "../community/ImportantNoticeBanner";
import { NicknameDialog, useResolvedNickname } from "../community/NicknameDialog";
import { SymbolChip } from "../community/SymbolChip";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { PageFrame } from "../pages/PageFrame";
import { Badge } from "../ui/Badge";
import { Chip } from "../ui/Chip";
import { Segmented } from "../ui/Segmented";
import { PostDetailView } from "./PostDetailView";
import { PostEditorDialog } from "./PostEditorDialog";
import "./board.css";

const PAGE_LIMIT = 24;

export interface BoardFilterState {
  readonly feed: BoardFeed;
  readonly cat: string | null;
  readonly symbol: string | null;
  readonly q: string | null;
}

const FEED_OPTIONS = [
  { value: "popular", label: "인기" },
  { value: "picks", label: "운영 추천" },
  { value: "latest", label: "최신" },
] as const;

export function parseBoardQuery(params: URLSearchParams): BoardFilterState {
  const rawFeed = params.get("feed");
  const feed: BoardFeed = rawFeed === "picks" || rawFeed === "latest" || rawFeed === "popular" ? rawFeed : "popular";
  const rawCat = params.get("cat")?.trim() ?? "";
  const rawSymbol = params.get("symbol")?.trim().toUpperCase() ?? "";
  const rawQ = params.get("q")?.trim() ?? "";
  return {
    feed,
    cat: rawCat !== "" ? rawCat : null,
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

interface BoardCardProps {
  readonly post: PostItem;
  readonly isOperator: boolean;
  readonly search: string;
}

function BoardCard({ post, isOperator, search }: BoardCardProps) {
  const [expandedFolded, setExpandedFolded] = useState(false);
  const showFoldedPlaceholder = post.folded && !(isOperator && expandedFolded);
  const detailPath = `/board/${encodeURIComponent(post.id)}${search}`;
  const thumb = post.images[0] ?? null;

  return (
    <article className="board-card">
      <div className="board-card-top">
        {post.category && <Badge tone="neutral">{categoryLabelOf(post.category)}</Badge>}
        {post.editorPick && <Badge tone="accent">운영 추천</Badge>}
        {post.folded && <Badge tone="warning">신고 접힘</Badge>}
      </div>

      {showFoldedPlaceholder ? (
        <div className="board-card-folded">
          <p className="comm-folded-notice">신고 접수로 임시 접힌 글입니다</p>
          {isOperator && (
            <button
              type="button"
              className="btn-ghost btn-sm"
              onClick={() => setExpandedFolded(true)}
            >
              내용 펼치기
            </button>
          )}
        </div>
      ) : (
        <>
          <Link to={detailPath} className="board-card-title-link">
            <h3 className="board-card-title">{post.title || post.body.slice(0, 50)}</h3>
          </Link>
          {thumb !== null ? (
            <Link to={detailPath} className="board-card-thumb-link">
              <img src={thumb.url} alt="" className="board-card-thumb" loading="lazy" />
            </Link>
          ) : (
            <p className="board-card-excerpt">{post.body}</p>
          )}
        </>
      )}

      {post.symbols.length > 0 && (
        <div className="board-card-symbols">
          {post.symbols.slice(0, 3).map((code) => (
            <SymbolChip key={code} code={code} />
          ))}
        </div>
      )}

      <div className="board-card-meta">
        <span className="comm-author">{post.authorName}</span>
        {post.authorIsOperator && <span className="comm-op-badge">운영</span>}
        <span className="comm-time num">{formatCommunityTime(post.createdAtMs)}</span>
        <span className="board-card-stats num">
          추천 {post.voteCount} · 댓글 {post.commentCount}
        </span>
      </div>
    </article>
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
    enabled: postId === null,
    staleTime: 20_000,
  });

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

  const headerActions = postId === null ? (
    <button
      type="button"
      className="btn-primary btn-sm"
      disabled={!signedIn}
      onClick={handleOpenComposer}
    >
      <PenIcon size={14} />
      <span>글쓰기</span>
    </button>
  ) : undefined;

  if (postId !== null) {
    return (
      <PageFrame title="게시판">
        <div className="board-page">
          {!desktop && <ImportantNoticeBanner />}
          <PostDetailView
            postId={postId}
            onBack={() => navigate({ pathname: "/board", search: location.search })}
          />
        </div>
      </PageFrame>
    );
  }

  const notices = (postsQuery.data?.notices ?? []).slice(0, 3);
  const basePosts = postsQuery.data?.posts ?? [];
  const seenIds = new Set(basePosts.map((p) => p.id));
  const posts = [...basePosts, ...loadedMore.filter((p) => !seenIds.has(p.id))];
  const hasMore = (postsQuery.data?.hasMore ?? false) && posts.length < (postsQuery.data?.total ?? 0);

  return (
    <PageFrame title="게시판" actions={headerActions}>
      <div className="board-page">
        {!desktop && <ImportantNoticeBanner />}

        <div className="board-controls">
          <Segmented
            label="게시판 정렬"
            variant="plain"
            size="sm"
            options={FEED_OPTIONS}
            value={filter.feed}
            onChange={(next) => updateFilter({ feed: next })}
          />

          <div className="board-category-chips" role="group" aria-label="분류 필터">
            <Chip
              size="xs"
              pressed={filter.cat === null}
              onPressedChange={() => updateFilter({ cat: null })}
            >
              전체
            </Chip>
            {BOARD_CATEGORIES.map((item) => (
              <Chip
                key={item.id}
                size="xs"
                pressed={filter.cat === item.id}
                onPressedChange={(pressed) => updateFilter({ cat: pressed ? item.id : null })}
              >
                {item.label}
              </Chip>
            ))}
          </div>

          <form className="board-search-form" onSubmit={handleSearchSubmit}>
            <div className="board-search-wrap">
              <SearchIcon size={14} />
              <input
                type="text"
                className="board-search-input"
                value={searchDraft}
                aria-label="게시판 검색"
                placeholder="제목, 내용 검색"
                onChange={(event) => setSearchDraft(event.target.value)}
              />
              {searchDraft !== "" && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="검색어 지우기"
                  onClick={() => {
                    setSearchDraft("");
                    updateFilter({ q: null });
                  }}
                >
                  <CloseIcon size={12} />
                </button>
              )}
            </div>
          </form>
        </div>

        {(filter.symbol !== null || filter.q !== null) && (
          <div className="board-active-filters">
            {filter.symbol !== null && (
              <span className="board-active-filter">
                <span>종목 {filter.symbol}</span>
                <button
                  type="button"
                  className="board-filter-clear"
                  aria-label="종목 필터 해제"
                  onClick={() => updateFilter({ symbol: null })}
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
                    setSearchDraft("");
                    updateFilter({ q: null });
                  }}
                >
                  <CloseIcon size={12} />
                </button>
              </span>
            )}
          </div>
        )}

        {notices.length > 0 && (
          <section
            className="board-notices"
            aria-label="고정 공지"
            data-testid="board-pinned-notices"
          >
            {notices.map((notice) => (
              <Link
                key={notice.id}
                to={`/board/${encodeURIComponent(notice.id)}${location.search}`}
                className="board-notice-row"
              >
                <Badge tone="warning">공지</Badge>
                <span className="board-notice-title">{notice.title || notice.body.slice(0, 60)}</span>
                <span className="comm-time num">{formatCommunityTime(notice.createdAtMs)}</span>
              </Link>
            ))}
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
            onAction={signedIn ? handleOpenComposer : undefined}
          />
        ) : (
          <>
            <div className="board-grid">
              {posts.map((post) => (
                <BoardCard
                  key={post.id}
                  post={post}
                  isOperator={isOp}
                  search={location.search}
                />
              ))}
            </div>
            {hasMore && (
              <div className="board-more">
                <button type="button" className="btn" onClick={() => void handleLoadMore()}>
                  더 보기
                </button>
              </div>
            )}
          </>
        )}
      </div>

      <PostEditorDialog
        open={editorOpen}
        initialSymbol={filter.symbol ?? undefined}
        onClose={() => setEditorOpen(false)}
        onCreated={(post) => {
          setEditorOpen(false);
          void queryClient.invalidateQueries({ queryKey: ["community", "board"] });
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
    </PageFrame>
  );
}
