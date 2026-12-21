import { Link } from "react-router";
import { type BoardFeed, categoryLabelOf, formatCommunityTime, type PostItem } from "../../api/community";
import { ImageIcon } from "../../ui/icons";
import { Badge } from "../ui/Badge";

const FOLDED_PLACEHOLDER = "신고 접수로 임시 접힌 글입니다";
const MAX_PINNED_NOTICES = 3;

export function mergePinnedNotices(
  notices: readonly PostItem[],
  posts: readonly PostItem[],
  includeNotices = true,
): readonly PostItem[] {
  if (!includeNotices) return posts;
  const pinned = notices.slice(0, MAX_PINNED_NOTICES);
  if (pinned.length === 0) return posts;
  const pinnedIds = new Set(pinned.map((item) => item.id));
  return [...pinned, ...posts.filter((item) => !pinnedIds.has(item.id))];
}

export const BOARD_FEED_OPTIONS = [
  { value: "popular", label: "인기" },
  { value: "latest", label: "최신" },
] as const satisfies readonly { readonly value: BoardFeed; readonly label: string }[];

export function formatBoardSymbolSummary(
  symbols: readonly string[],
  symbolNames: ReadonlyMap<string, string>,
): string {
  if (symbols.length === 0) return "";
  const resolved = symbols.map((code) => symbolNames.get(code) ?? code);
  if (resolved.length <= 2) return resolved.join(", ");
  return `${resolved[0]}, ${resolved[1]} 외 ${resolved.length - 2}`;
}

export interface BoardRowItemProps {
  readonly post: PostItem;
  readonly to: string;
  readonly symbolNames: ReadonlyMap<string, string>;
  readonly onSelect?: () => void;
}

export function BoardRowItem({ post, to, symbolNames, onSelect }: BoardRowItemProps) {
  const isNotice = post.kind === "notice";
  const folded = post.folded;
  const heading = post.title || post.body.slice(0, 60);
  const symbolSummary = formatBoardSymbolSummary(post.symbols, symbolNames);

  return (
    <Link
      to={to}
      className="bl-row"
      data-post-id={post.id}
      data-notice={isNotice ? "true" : undefined}
      onClick={onSelect}
    >
      <Badge tone={isNotice ? "warning" : "neutral"}>
        {categoryLabelOf(isNotice ? "notice" : post.category)}
      </Badge>
      <span className="bl-main">
        <span className={folded ? "bl-title bl-folded" : "bl-title"}>
          {folded ? FOLDED_PLACEHOLDER : heading}
        </span>
        {post.editorPick && <Badge tone="accent">운영 추천</Badge>}
        {post.images.length > 0 && !folded && <ImageIcon size={14} label="그림 있음" />}
        {!folded && <span className="bl-excerpt">{post.body.replace(/\s+/g, " ").trim()}</span>}
      </span>
      <span className="bl-symbols">{symbolSummary && <span>{symbolSummary}</span>}</span>
      <span className="bl-author">{post.authorName}</span>
      <span className="bl-time num">{formatCommunityTime(post.createdAtMs)}</span>
      <span className="bl-stats num">
        {!isNotice && (
          <>
            <span>
              추천 <b>{post.voteCount}</b>
            </span>
            <span>
              댓글 <b>{post.commentCount}</b>
            </span>
          </>
        )}
      </span>
    </Link>
  );
}

type BoardMiniInteraction =
  | { readonly to: string; readonly onSelect?: () => void }
  | { readonly to?: undefined; readonly onSelect: () => void };

export type BoardMiniItemProps = {
  readonly post: PostItem;
  readonly selected?: boolean;
} & BoardMiniInteraction;

export function BoardMiniItem({ post, selected = false, to, onSelect }: BoardMiniItemProps) {
  const isNotice = post.kind === "notice";
  const folded = post.folded;
  const heading = post.title || post.body.slice(0, 60);
  const metaText = [
    post.editorPick ? "운영 추천" : null,
    categoryLabelOf(isNotice ? "notice" : post.category),
    isNotice ? null : post.authorName,
    formatCommunityTime(post.createdAtMs),
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");

  const content = (
    <>
      <span className={folded ? "bl-mini-title bl-folded" : "bl-mini-title"}>
        {folded ? FOLDED_PLACEHOLDER : heading}
      </span>
      <span className="bl-mini-meta num">
        <span>{metaText}</span>
        {!isNotice && <span>{`추천 ${post.voteCount} · 댓글 ${post.commentCount}`}</span>}
      </span>
    </>
  );

  if (to !== undefined) {
    return (
      <Link
        to={to}
        className="bl-mini"
        data-post-id={post.id}
        data-notice={isNotice ? "true" : undefined}
        data-selected={selected ? "true" : undefined}
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
      >
        {content}
      </Link>
    );
  }

  return (
    <button
      type="button"
      className="bl-mini"
      data-post-id={post.id}
      data-notice={isNotice ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
    >
      {content}
    </button>
  );
}
