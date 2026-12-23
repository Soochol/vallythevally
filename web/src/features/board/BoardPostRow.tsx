import { Link } from "react-router";
import { type BoardFeed, categoryLabelOf, formatCommunityTime, type PostItem } from "../../api/community";
import { ImageIcon, StarIcon } from "../../ui/icons";
import { ColHead } from "../ui/ColHead";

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
      <span className="bl-category">{categoryLabelOf(isNotice ? "notice" : post.category)}</span>
      <span className="bl-main">
        {post.editorPick && <EditorPickMark />}
        <span className={folded ? "bl-title bl-folded" : "bl-title"}>
          {folded ? FOLDED_PLACEHOLDER : heading}
        </span>
        {post.images.length > 0 && !folded && <ImageIcon size={14} label="그림 있음" />}
        {!folded && <span className="bl-excerpt">{post.body.replace(/\s+/g, " ").trim()}</span>}
      </span>
      <span className="bl-symbols">{symbolSummary && <span>{symbolSummary}</span>}</span>
      <span className="bl-author">{post.authorName}</span>
      <span className="bl-time num">{formatCommunityTime(post.createdAtMs)}</span>
      <BoardRowCount label="추천" count={isNotice ? null : post.voteCount} />
      <BoardRowCount label="댓글" count={isNotice ? null : post.commentCount} />
    </Link>
  );
}

function BoardRowCount({ label, count }: { readonly label: string; readonly count: number | null }) {
  return (
    <span className="bl-count num">
      {count !== null && (
        <>
          <span className="sr-only">{label} </span>
          {count}
        </>
      )}
    </span>
  );
}

function EditorPickMark() {
  return (
    <span className="bl-pick" title="운영 추천">
      <StarIcon size={13} />
      <span className="sr-only">운영 추천 </span>
    </span>
  );
}

export function BoardRowHead() {
  return (
    <ColHead data-surface="page" className="bl-head" aria-hidden="true">
      <span>분류</span>
      <span>제목</span>
      <span className="bl-symbols">종목</span>
      <span className="bl-author">작성자</span>
      <span>시간</span>
      <span className="bl-count">추천</span>
      <span className="bl-count">댓글</span>
    </ColHead>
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
    categoryLabelOf(isNotice ? "notice" : post.category),
    isNotice ? null : post.authorName,
    formatCommunityTime(post.createdAtMs),
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");

  const content = (
    <>
      <span className={folded ? "bl-mini-title bl-folded" : "bl-mini-title"}>
        {post.editorPick && <EditorPickMark />}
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
