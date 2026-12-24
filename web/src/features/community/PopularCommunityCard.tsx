import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { categoryLabelOf, fetchPosts, formatCommunityTime } from "../../api/community";
import { usePublicMode } from "../../api/serverMode";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Badge } from "../ui/Badge";
import { SymbolChip } from "./SymbolChip";
import "./community.css";

export interface PopularCommunityCardProps {
  readonly limit?: number;
  readonly enabled?: boolean;
  readonly className?: string;
}

export function PopularCommunityCard({ limit = 3, enabled, className = "" }: PopularCommunityCardProps) {
  const publicMode = usePublicMode();
  const queryEnabled = enabled ?? publicMode;
  const postsQuery = useQuery({
    queryKey: ["community", "popular-preview", limit],
    queryFn: ({ signal }) => fetchPosts({ kind: "analysis", feed: "popular", limit }, signal),
    enabled: queryEnabled,
    staleTime: 30_000,
  });

  const posts = queryEnabled ? (postsQuery.data?.posts ?? []).slice(0, limit) : [];

  return (
    <section
      className={className ? `comm-popular-card ${className}` : "comm-popular-card"}
      aria-label="커뮤니티 인기 글"
      data-testid="popular-community-card"
    >
      <div className="comm-popular-header">
        <h2 className="comm-popular-title">커뮤니티 인기</h2>
        <Link to="/board" className="comm-board-link">
          더 보기
        </Link>
      </div>

      {queryEnabled && postsQuery.isPending ? (
        <Skeleton label="인기 글을 불러오는 중" shape="row" rows={3} />
      ) : queryEnabled && postsQuery.isLoadingError ? (
        <ErrorState message="인기 글을 불러오지 못했습니다" retry={() => void postsQuery.refetch()} />
      ) : posts.length === 0 ? (
        <EmptyState title="아직 올라온 분석 글이 없습니다" />
      ) : (
        <ul className="comm-popular-list">
          {posts.map((post) => (
            <li key={post.id} className="comm-popular-item">
              <div className="comm-popular-item-main">
                <div className="comm-popular-item-tags">
                  {post.category && <Badge tone="neutral">{categoryLabelOf(post.category)}</Badge>}
                  {post.editorPick && <Badge tone="accent">운영 추천</Badge>}
                </div>
                <Link to={`/board/${encodeURIComponent(post.id)}`} className="comm-popular-link">
                  {post.folded ? "신고 접수로 임시 접힌 글입니다" : (post.title || post.body.slice(0, 60))}
                </Link>
                {post.symbols.length > 0 && (
                  <div className="comm-popular-symbols">
                    {post.symbols.slice(0, 3).map((code) => (
                      <SymbolChip key={code} code={code} />
                    ))}
                  </div>
                )}
              </div>
              <div className="comm-popular-meta">
                <span className="comm-author">{post.authorName}</span>
                {post.authorIsOperator && <span className="comm-op-badge">운영</span>}
                <span className="comm-time num">{formatCommunityTime(post.createdAtMs)}</span>
                <span className="comm-popular-stats num">
                  추천 {post.voteCount} · 댓글 {post.commentCount}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
