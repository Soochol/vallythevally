import { useId, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { categoryLabelOf, fetchPosts, formatCommunityTime } from "../../api/community";
import { usePublicMode } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { SymbolChip } from "../community/SymbolChip";
import "../community/community.css";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Badge } from "../ui/Badge";
import { panelDomId, tabDomId, Tabs } from "../ui/Tabs";
import {
  HOME_COMMUNITY_LIMIT,
  HOME_COMMUNITY_TABS,
  type HomeCommunityTab,
} from "./homeModel";

const COMMUNITY_TAB_ITEMS = HOME_COMMUNITY_TABS.map((item) => ({ id: item.id, label: item.label }));

const isCommunityTab = (id: string): id is HomeCommunityTab =>
  id === "popular" || id === "picks" || id === "notice";

function queryParamsFor(tab: HomeCommunityTab) {
  if (tab === "picks") {
    return { kind: "analysis" as const, feed: "picks" as const, limit: HOME_COMMUNITY_LIMIT };
  }
  if (tab === "notice") {
    return { kind: "notice" as const, cat: "notice", limit: HOME_COMMUNITY_LIMIT };
  }
  return { kind: "analysis" as const, feed: "popular" as const, limit: HOME_COMMUNITY_LIMIT };
}

export function HomeCommunityCard() {
  const [tab, setTab] = useState<HomeCommunityTab>("popular");
  const tabPrefix = useId();
  const publicMode = usePublicMode();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const activeTab = HOME_COMMUNITY_TABS.find((item) => item.id === tab) ?? HOME_COMMUNITY_TABS[0]!;

  const postsQuery = useQuery({
    queryKey: ["community", "home-brief", signedIn, tab, HOME_COMMUNITY_LIMIT],
    queryFn: ({ signal }) => fetchPosts(queryParamsFor(tab), signal),
    enabled: publicMode,
    staleTime: 30_000,
  });

  const posts = publicMode ? (postsQuery.data?.posts ?? []).slice(0, HOME_COMMUNITY_LIMIT) : [];

  return (
    <section
      className="home-card"
      data-home-section="community"
      data-testid="popular-community-card"
      aria-label="커뮤니티"
    >
      <div className="home-card-bar">
        <div className="home-card-title-group">
          <h2 className="home-card-title">커뮤니티</h2>
          <Tabs
            label="커뮤니티 분류"
            idPrefix={tabPrefix}
            items={COMMUNITY_TAB_ITEMS}
            value={tab}
            onChange={(next) => {
              if (isCommunityTab(next)) setTab(next);
            }}
          />
        </div>
        <Link to={activeTab.boardPath} className="home-more-link">
          더 보기 →
        </Link>
      </div>

      <div
        className="home-card-content"
        id={panelDomId(tabPrefix, tab)}
        role="tabpanel"
        aria-labelledby={tabDomId(tabPrefix, tab)}
      >
        {publicMode && postsQuery.isPending ? (
          <Skeleton label="커뮤니티 글을 불러오는 중" shape="row" rows={HOME_COMMUNITY_LIMIT} />
        ) : publicMode && postsQuery.isError ? (
          <ErrorState
            message="커뮤니티 글을 불러오지 못했습니다"
            retry={() => void postsQuery.refetch()}
          />
        ) : posts.length === 0 ? (
          <EmptyState kind="none" title={activeTab.emptyTitle} />
        ) : (
          <ul className="home-community-list">
            {posts.map((post) => (
              <li key={post.id} className="home-community-item">
                <div className="home-community-main">
                  <div className="home-community-badges">
                    {post.kind === "notice" ? (
                      <Badge tone="neutral">공지</Badge>
                    ) : (
                      post.category && <Badge tone="neutral">{categoryLabelOf(post.category)}</Badge>
                    )}
                    {post.editorPick && <Badge tone="accent">운영 추천</Badge>}
                  </div>
                  <Link
                    to={`/board/${encodeURIComponent(post.id)}`}
                    className="home-community-title-link"
                  >
                    {post.folded
                      ? "신고 접수로 임시 접힌 글입니다"
                      : post.title || post.body.slice(0, 60)}
                  </Link>
                  {post.symbols.length > 0 && (
                    <div className="home-community-symbols">
                      {post.symbols.slice(0, 3).map((code) => (
                        <SymbolChip key={code} code={code} />
                      ))}
                    </div>
                  )}
                </div>
                <div className="home-community-meta">
                  <span className="home-community-author">{post.authorName}</span>
                  {post.authorIsOperator && <Badge tone="accent">운영</Badge>}
                  <span className="home-community-time num">
                    {formatCommunityTime(post.createdAtMs)}
                  </span>
                  <span className="home-community-stats num">
                    추천 {post.voteCount} · 댓글 {post.commentCount}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
