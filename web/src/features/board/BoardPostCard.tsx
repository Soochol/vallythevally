import { useState } from "react";
import { Link } from "react-router";
import { type BoardFeed, categoryLabelOf, formatCommunityTime, type PostItem } from "../../api/community";
import { SymbolChip } from "../community/SymbolChip";
import { Badge } from "../ui/Badge";

export const BOARD_FEED_OPTIONS = [
  { value: "popular", label: "인기" },
  { value: "picks", label: "운영 추천" },
  { value: "latest", label: "최신" },
] as const satisfies readonly { readonly value: BoardFeed; readonly label: string }[];

export interface BoardPostCardProps {
  readonly post: PostItem;
  readonly isOperator: boolean;
  readonly search?: string;
  readonly onSelect?: (post: PostItem) => void;
  readonly selected?: boolean;
  readonly compact?: boolean;
}

export function BoardPostCard({
  post,
  isOperator,
  search = "",
  onSelect,
  selected = false,
  compact = false,
}: BoardPostCardProps) {
  const [expandedFolded, setExpandedFolded] = useState(false);
  const showFoldedPlaceholder = post.folded && !(isOperator && expandedFolded);
  const detailPath = `/board/${encodeURIComponent(post.id)}${search}`;
  const thumb = post.images[0] ?? null;
  const heading = post.title || post.body.slice(0, 50);

  return (
    <article
      className={compact ? "board-card board-card-compact" : "board-card"}
      data-post-id={post.id}
      data-selected={selected ? "true" : undefined}
    >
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
          {onSelect ? (
            <button
              type="button"
              className="board-card-title-btn"
              aria-current={selected ? "true" : undefined}
              onClick={() => onSelect(post)}
            >
              <h3 className="board-card-title">{heading}</h3>
            </button>
          ) : (
            <Link to={detailPath} className="board-card-title-link">
              <h3 className="board-card-title">{heading}</h3>
            </Link>
          )}
          {thumb !== null ? (
            onSelect ? (
              <button
                type="button"
                className="board-card-thumb-btn"
                aria-label={`${heading} 본문 보기`}
                onClick={() => onSelect(post)}
              >
                <img src={thumb.url} alt="" className="board-card-thumb" loading="lazy" />
              </button>
            ) : (
              <Link to={detailPath} className="board-card-thumb-link">
                <img src={thumb.url} alt="" className="board-card-thumb" loading="lazy" />
              </Link>
            )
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
