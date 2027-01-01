import { memo, useEffect, useId, useRef, type UIEvent } from "react";
import type { SavedMiniBar } from "../../api/generated/SavedMiniBar";
import type { SimilarWindowFilters } from "../../api/generated/SimilarWindowFilters";
import type { SearchSession, SimilarSort, VisibleMatchRow } from "../../stores/similar";
import { formatShortDate, formatShortStartDate, relaxationActions, type CaseKey } from "../../stores/similarExplain";
import { StarIcon } from "../../ui/icons";
import { useSlidingPlate } from "../overlay/slidingPlate";
import { Segmented } from "../ui/Segmented";
import { TextButton, WindowToolbar } from "../ui/WindowRows";
import { MiniCandles } from "./MiniCandles";
import { splitCandles } from "./patternCandles";

interface SimilarMatchListProps {
  readonly session: SearchSession;
  readonly rows: readonly VisibleMatchRow[];
  readonly cursorIndex: number;
  readonly shownKey: CaseKey | null;
  readonly loading: boolean;
  readonly leaves: (row: VisibleMatchRow) => boolean;
  readonly onSelect: (row: VisibleMatchRow) => void;
  readonly onToggleBookmark: (key: CaseKey) => void;
  readonly onSortChange: (sort: SimilarSort) => void;
  readonly onToggleStarredOnly: () => void;
  readonly onRelaxFilter: (patch: Partial<SimilarWindowFilters>) => void;
  readonly onScrollChange: (scrollTop: number) => void;
  readonly onResearchToday: () => void;
}

const shownRow = (box: HTMLElement) => box.querySelector<HTMLElement>("[data-shown]");

export function SimilarMatchList({
  session,
  rows,
  cursorIndex,
  shownKey,
  loading,
  leaves,
  onSelect,
  onToggleBookmark,
  onSortChange,
  onToggleStarredOnly,
  onRelaxFilter,
  onScrollChange,
  onResearchToday,
}: SimilarMatchListProps) {
  const listId = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const restoredForSession = useRef<string | null>(null);
  const latestScrollTopRef = useRef<number>(session.scrollTop);
  latestScrollTopRef.current = session.scrollTop;
  const wasHiddenRef = useRef<boolean>(false);
  const prevCursorRef = useRef<number>(cursorIndex);
  const prevSessionIdRef = useRef<string>(session.id);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (restoredForSession.current !== session.id) {
      restoredForSession.current = session.id;
      el.scrollTop = session.scrollTop;
    }
  }, [session.id, session.scrollTop]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    wasHiddenRef.current = el.clientHeight === 0;
    const observer = new ResizeObserver(() => {
      if (el.clientHeight === 0) {
        wasHiddenRef.current = true;
      } else if (wasHiddenRef.current) {
        wasHiddenRef.current = false;
        el.scrollTop = latestScrollTopRef.current;
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const sessionChanged = prevSessionIdRef.current !== session.id;
    const cursorChanged = prevCursorRef.current !== cursorIndex;
    prevSessionIdRef.current = session.id;
    prevCursorRef.current = cursorIndex;
    if (sessionChanged || !cursorChanged) return;
    if (cursorIndex < 0 || !scrollRef.current) return;
    const option = scrollRef.current.querySelector<HTMLElement>(`[data-case-index="${cursorIndex}"]`);
    option?.scrollIntoView({ block: "nearest" });
  }, [cursorIndex, session.id]);

  const newCount = session.newAfterDay ? rows.filter((row) => row.isNew).length : 0;

  const handleScroll = (e: UIEvent<HTMLDivElement>) => {
    if (e.currentTarget.clientHeight === 0) return;
    onScrollChange(e.currentTarget.scrollTop);
  };

  return (
    <div className="sim-list-wrap">
      <WindowToolbar
        className="sim-results-bar"
        trailing={
          <>
            <TextButton
              pressed={session.starredOnly}
              data-testid="similar-starred-filter"
              title="별표한 사례만 보기"
              aria-label="별표한 사례만"
              onClick={onToggleStarredOnly}
            >
              <StarIcon size={12} />
              <span>{session.bookmarks.length}</span>
            </TextButton>
            <Segmented
              label="정렬"
              mode="pressed"
              variant="plain"
              size="sm"
              value={session.sort}
              options={[
                { value: "score", label: "닮은 순", testId: "similar-sort-score" },
                { value: "recent", label: "최근 순", testId: "similar-sort-recent" },
              ]}
              onChange={onSortChange}
            />
          </>
        }
      >
        <span
          className="sim-list-count"
          data-testid="similar-result-count"
          title={
            session.scanned.total > 0
              ? `${session.scanned.total.toLocaleString()}곳 중 ${session.scanned.passedFrame.toLocaleString()}곳 비교 · ${session.elapsedMs}ms`
              : undefined
          }
        >
          {rows.length}곳
        </span>
        {!session.snapshotOf && session.newAfterDay && (
          <span className="sim-list-new" data-testid="similar-new-banner">저장 뒤 새로 {newCount}곳</span>
        )}
      </WindowToolbar>

      {session.snapshotOf && (
        <div className="sim-banner" data-testid="similar-snapshot-banner">
          <span>
            {session.snapshotOf.savedLastDay
              ? `${formatShortDate(session.snapshotOf.savedLastDay)} 저장 당시 결과입니다`
              : "저장 당시 결과입니다"}
          </span>
          <TextButton data-testid="similar-research-today" onClick={onResearchToday}>
            다시 찾기
          </TextButton>
        </div>
      )}

      <div ref={scrollRef} className="sim-list-scroll" data-testid="similar-match-list" onScroll={handleScroll}>
        {rows.length === 0 && !loading ? (
          <div className="sim-empty-results" data-testid="similar-zero-results">
            <p className="sim-empty-title">
              {session.starredOnly ? "별표한 사례가 없습니다" : "조건에 맞는 닮은 구간이 없습니다"}
            </p>
            <div className="sim-relax-list">
              {session.starredOnly ? (
                <TextButton data-testid="similar-clear-starred" onClick={onToggleStarredOnly}>
                  전체 사례 보기
                </TextButton>
              ) : (
                relaxationActions(session.filters).map((action) => (
                  <TextButton key={action.id} data-testid={`similar-relax-${action.id}`} onClick={() => onRelaxFilter(action.patch)}>
                    {action.label}
                  </TextButton>
                ))
              )}
            </div>
          </div>
        ) : (
          <CaseRows
            listId={listId}
            rows={rows}
            cursorIndex={cursorIndex}
            shownKey={shownKey}
            leaves={leaves}
            onSelect={onSelect}
            onToggleBookmark={onToggleBookmark}
          />
        )}
      </div>
    </div>
  );
}

interface CaseThumbProps {
  readonly match: VisibleMatchRow["match"];
  readonly saved: readonly SavedMiniBar[] | undefined;
}

const CaseThumb = memo(function CaseThumb({ match, saved }: CaseThumbProps) {
  const { core } = splitCandles(match.bars, saved, match.coreStartIndex);
  return <MiniCandles className="sim-row-thumb" miniBars={core} coreStartIndex={0} width={56} height={34} />;
});

type CaseRowsProps = Pick<SimilarMatchListProps, "rows" | "cursorIndex" | "shownKey" | "leaves" | "onSelect" | "onToggleBookmark"> & {
  readonly listId: string;
};

function CaseRows({ listId, rows, cursorIndex, shownKey, leaves, onSelect, onToggleBookmark }: CaseRowsProps) {
  const { box, plate } = useSlidingPlate<HTMLDivElement>("y", shownRow);
  return (
    <div
      ref={box}
      role="listbox"
      id={listId}
      aria-label="닮은 사례 목록"
      aria-activedescendant={cursorIndex >= 0 ? `${listId}-opt-${cursorIndex}` : undefined}
      className="sim-listbox"
    >
      <span ref={plate} className="sim-row-plate" aria-hidden="true" />
      {rows.map((row, index) => {
        const { match } = row;
        const score = Math.round(Number.isFinite(match.score) ? match.score : 0);
        return (
          <div
            key={row.key}
            id={`${listId}-opt-${index}`}
            role="option"
            aria-selected={index === cursorIndex}
            data-case-index={index}
            data-case-key={row.key}
            data-shown={row.key === shownKey ? "" : undefined}
            data-leaving={leaves(row) ? "" : undefined}
            data-testid="similar-match-row"
            className="sim-row"
            onClick={() => onSelect(row)}
          >
            <CaseThumb match={match} saved={row.extraMeta?.miniBars} />
            <span className="sim-row-name">{match.name}</span>
            {row.isNew && <span className="win-tag" data-testid="similar-badge-new">NEW</span>}
            {row.isSavedOnly && <span className="win-tag" data-testid="similar-badge-saved">저장 당시</span>}
            <span className="sim-row-date">{formatShortStartDate(match.start)}</span>
            <b className="sim-score" aria-label={`닮음 ${score}점`}>{score}</b>
            <button
              type="button"
              className="icon-btn sim-star-btn"
              data-on={row.bookmarked ? "" : undefined}
              data-testid="similar-row-star"
              aria-pressed={row.bookmarked}
              aria-label={`${match.name} ${row.bookmarked ? "별표 해제" : "별표"}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleBookmark(row.key);
              }}
            >
              <StarIcon size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}