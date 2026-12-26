import { type FormEvent, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import {
  type BoardFeed,
  formatCommunityTime,
  type PostItem,
} from "../../api/community";
import { formatPercent } from "../../lib/format";
import { useSelectionStore } from "../../stores/selection";
import {
  ClockIcon,
  CloseIcon,
  PenIcon,
  RankingIcon,
  SearchIcon,
} from "../../ui/icons";
import { PhoneImportantNoticeBanner } from "../community/PhoneImportantNoticeBanner";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { ExpectedMark } from "../phone-ui/PhoneStockRow";
import { PhoneBottomBar, type PhoneBottomBarItems } from "../phone-shell/PhoneBottomBar";
import { usePhoneShellChrome } from "../phone-shell/phoneChromeContext";
import { PhoneShellHeader } from "../phone-shell/PhoneShellHeader";
import { Badge } from "../ui/Badge";
import type { BoardFilterState } from "./BoardPage";
import { quoteRateTone, useBoardSymbolQuotes } from "./useBoardSymbolQuotes";
import "./phoneBoard.css";

export type PhoneBoardFeed = BoardFeed;

export const PHONE_BOARD_BOTTOM_ITEMS: PhoneBottomBarItems<PhoneBoardFeed> = [
  { id: "popular", label: "인기", icon: <RankingIcon size={18} /> },
  { id: "latest", label: "최신", icon: <ClockIcon size={18} /> },
];

export interface PhoneBoardListViewProps {
  readonly activeFeed: PhoneBoardFeed;
  readonly noticeOnly: boolean;
  readonly filter: BoardFilterState;
  readonly search: string;
  readonly searchDraft: string;
  readonly notices: readonly PostItem[];
  readonly posts: readonly PostItem[];
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly hasMore: boolean;
  readonly isOperator: boolean;
  readonly signedIn: boolean;
  readonly onSearchDraftChange: (value: string) => void;
  readonly onSearchSubmit: (event: FormEvent<HTMLFormElement>) => void;
  readonly onUpdateFilter: (patch: Partial<BoardFilterState>) => void;
  readonly onRetry: () => void;
  readonly onLoadMore: () => void;
  readonly onOpenComposer: () => void;
}

export function PhoneBoardListView({
  activeFeed,
  noticeOnly,
  filter,
  search,
  searchDraft,
  notices,
  posts,
  isPending,
  isError,
  hasMore,
  isOperator,
  signedIn,
  onSearchDraftChange,
  onSearchSubmit,
  onUpdateFilter,
  onRetry,
  onLoadMore,
  onOpenComposer,
}: PhoneBoardListViewProps) {
  const chrome = usePhoneShellChrome();
  const [searchOpen, setSearchOpen] = useState(filter.q !== null);

  useEffect(() => {
    if (filter.q !== null) setSearchOpen(true);
  }, [filter.q]);

  const listSymbols = useMemo(() => {
    const codes: string[] = [];
    if (filter.symbol !== null) codes.push(filter.symbol);
    for (const post of posts) {
      for (const code of post.symbols.slice(0, 3)) {
        codes.push(code);
      }
    }
    return codes;
  }, [filter.symbol, posts]);

  const symbolQuotes = useBoardSymbolQuotes(listSymbols);
  const searchVisible = searchOpen || filter.q !== null;
  const filterSymbolQuote = filter.symbol !== null ? symbolQuotes.get(filter.symbol) : undefined;

  return (
    <div className="phone-shell-screen" data-testid="phone-board-screen">
      <PhoneShellHeader
        menuOpen={chrome?.menuOpen ?? false}
        menuButtonRef={chrome?.menuButtonRef}
        title="커뮤니티"
        onOpenMenu={chrome?.onOpenMenu ?? (() => {})}
        onOpenHome={chrome?.onOpenHome}
        onOpenSearch={chrome?.onOpenSearch ?? (() => useSelectionStore.getState().openSearch("page"))}
        actions={
          <button
            type="button"
            className="phone-shell-icon-btn phone-board-write-btn"
            aria-label="글쓰기"
            data-testid="phone-board-write"
            disabled={!signedIn}
            onClick={onOpenComposer}
          >
            <PenIcon size={20} />
          </button>
        }
      />

      <div className="phone-shell-scroll">
        <div className="phone-board-body">
          <PhoneImportantNoticeBanner />

          <div className="phone-board-controls">
            <button
              type="button"
              className="phone-board-ctrl-btn"
              aria-expanded={searchVisible}
              data-testid="phone-board-search-toggle"
              onClick={() => {
                if (searchVisible && filter.q !== null) {
                  onSearchDraftChange("");
                  onUpdateFilter({ q: null });
                  setSearchOpen(false);
                  return;
                }
                setSearchOpen((prev) => !prev);
              }}
            >
              <SearchIcon size={16} />
              <span>글 찾기</span>
            </button>
          </div>

          {searchVisible && (
            <form className="phone-board-search-form" onSubmit={onSearchSubmit}>
              <div className="phone-board-search-wrap">
                <SearchIcon size={16} />
                <input
                  type="text"
                  className="phone-board-search-input"
                  value={searchDraft}
                  aria-label="게시판 검색"
                  placeholder="제목, 내용 검색"
                  onChange={(event) => onSearchDraftChange(event.target.value)}
                />
                {(searchDraft !== "" || filter.q !== null) && (
                  <button
                    type="button"
                    className="phone-shell-icon-btn"
                    aria-label="검색어 지우기"
                    onClick={() => {
                      onSearchDraftChange("");
                      onUpdateFilter({ q: null });
                    }}
                  >
                    <CloseIcon size={16} />
                  </button>
                )}
              </div>
            </form>
          )}

          {(noticeOnly || filter.symbol !== null) && (
            <div className="phone-board-filter-row">
              {noticeOnly && (
                <span className="phone-board-filter-chip" data-testid="phone-board-notice-chip">
                  <span>공지</span>
                  <button
                    type="button"
                    className="phone-shell-icon-btn"
                    aria-label="공지 필터 해제"
                    onClick={() => onUpdateFilter({ cat: null })}
                  >
                    <CloseIcon size={14} />
                  </button>
                </span>
              )}
              {filter.symbol !== null && (
                <span className="phone-board-filter-chip">
                  <span>종목 {filterSymbolQuote?.name ?? filter.symbol}</span>
                  <button
                    type="button"
                    className="phone-shell-icon-btn"
                    aria-label="종목 필터 해제"
                    onClick={() => onUpdateFilter({ symbol: null })}
                  >
                    <CloseIcon size={14} />
                  </button>
                </span>
              )}
            </div>
          )}

          {notices.length > 0 && (
            <section
              className="phone-board-notices"
              aria-label="고정 공지"
              data-testid="board-pinned-notices"
            >
              {notices.map((notice) => (
                <Link
                  key={notice.id}
                  to={`/board/${encodeURIComponent(notice.id)}${search}`}
                  className="phone-board-notice-row"
                >
                  <Badge tone="warning">공지</Badge>
                  <span className="board-notice-title">{notice.title || notice.body.slice(0, 60)}</span>
                  <span className="comm-time num">{formatCommunityTime(notice.createdAtMs)}</span>
                </Link>
              ))}
            </section>
          )}

          {isPending ? (
            <Skeleton label="게시글을 불러오는 중" shape="card" rows={4} />
          ) : isError ? (
            <ErrorState message="게시글을 불러오지 못했습니다" retry={onRetry} />
          ) : posts.length === 0 ? (
            <EmptyState
              title="조건에 맞는 글이 없습니다"
              action={signedIn ? "첫 글 쓰기" : undefined}
              onAction={signedIn ? onOpenComposer : undefined}
            />
          ) : (
            <>
              <ul className="phone-board-list">
                {posts.map((post) => {
                  const detailPath = `/board/${encodeURIComponent(post.id)}${search}`;
                  const heading = post.title || post.body.slice(0, 50);
                  const folded = post.folded && !isOperator;
                  return (
                    <li key={post.id} className="phone-board-list-item">
                      {folded ? (
                        <div className="phone-board-post-folded">
                          <Badge tone="warning">신고 접힘</Badge>
                          <p className="comm-folded-notice">신고 접수로 임시 접힌 글입니다</p>
                        </div>
                      ) : (
                        <Link
                          to={detailPath}
                          className="phone-board-post"
                          data-testid="phone-board-post"
                          data-post-id={post.id}
                        >
                          <h3 className="phone-board-post-title">{heading}</h3>
                          <p className="phone-board-post-excerpt">{post.body}</p>
                          <div className="phone-board-post-meta">
                            {post.symbols.slice(0, 3).map((code) => {
                              const sq = symbolQuotes.get(code);
                              const rate = sq?.changeRate ?? null;
                              return (
                                <span key={code} className="phone-board-sym-tag" data-symbol={code}>
                                  <span>{sq?.name ?? code}</span>
                                  {rate !== null && (
                                    <span
                                      className="phone-board-sym-rate num"
                                      data-tone={quoteRateTone(rate)}
                                    >
                                      {formatPercent(rate)}
                                      {sq?.expected && <ExpectedMark />}
                                    </span>
                                  )}
                                </span>
                              );
                            })}
                            <span className="phone-board-meta-author">{post.authorName}</span>
                            {post.authorIsOperator && <span className="comm-op-badge">운영</span>}
                            <span className="phone-board-meta-stats num">
                              추천 {post.voteCount} · 댓글 {post.commentCount}
                            </span>
                          </div>
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
              {hasMore && (
                <div className="phone-board-more">
                  <button type="button" className="phone-board-more-btn" onClick={onLoadMore}>
                    더 보기
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <PhoneBottomBar
        label="커뮤니티 정렬"
        items={PHONE_BOARD_BOTTOM_ITEMS}
        activeId={activeFeed}
        onSelect={(next) => onUpdateFilter({ feed: next, cat: null })}
      />
    </div>
  );
}
