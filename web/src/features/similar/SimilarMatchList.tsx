import { useCallback, useEffect, useId, useRef, useState, type UIEvent } from "react";
import type { SimilarWindowFilters } from "../../api/generated/SimilarWindowFilters";
import type { SearchSession, SimilarSort, VisibleMatchRow } from "../../stores/similar";
import {
  buildRowReason,
  formatShortDate,
  formatShortStartDate,
  isStrongScore,
  relaxationActions,
  type CaseKey,
} from "../../stores/similarExplain";
import { StarIcon } from "../../ui/icons";
import { Segmented } from "../ui/Segmented";
import { TextButton, WindowToolbar } from "../ui/WindowRows";
import { MiniCandles } from "./MiniCandles";
import { SimilarRowTip } from "./SimilarRowTip";

const TIP_DELAY_MS = 120;

interface TipTarget {
  readonly key: CaseKey;
  readonly element: HTMLElement;
}

interface SimilarMatchListProps {
  session: SearchSession;
  rows: readonly VisibleMatchRow[];
  cursorIndex: number;
  loading: boolean;
  onSelect: (row: VisibleMatchRow) => void;
  onToggleBookmark: (key: CaseKey) => void;
  onSortChange: (sort: SimilarSort) => void;
  onToggleStarredOnly: () => void;
  onRelaxFilter: (patch: Partial<SimilarWindowFilters>) => void;
  onScrollChange: (scrollTop: number) => void;
  onResearchToday?: () => void;
}

function Score({ score }: { score: number }) {
  const rounded = Math.round(Number.isFinite(score) ? score : 0);
  return (
    <b className="sim-score" data-strong={isStrongScore(score) ? "" : undefined} aria-label={`일치도 ${rounded}점`}>
      {rounded}
    </b>
  );
}

export function SimilarMatchList({
  session,
  rows,
  cursorIndex,
  loading,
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
  const [tipTarget, setTipTarget] = useState<TipTarget | null>(null);
  const tipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const hideTip = useCallback(() => {
    if (tipTimerRef.current !== null) clearTimeout(tipTimerRef.current);
    tipTimerRef.current = null;
    setTipTarget(null);
  }, []);

  const showTipSoon = useCallback((target: TipTarget) => {
    if (tipTimerRef.current !== null) clearTimeout(tipTimerRef.current);
    tipTimerRef.current = setTimeout(() => setTipTarget(target), TIP_DELAY_MS);
  }, []);

  useEffect(() => hideTip, [hideTip]);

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

  const activeRow = cursorIndex >= 0 ? rows[cursorIndex] ?? null : null;
  const activeOptionId = activeRow ? `${listId}-opt-${cursorIndex}` : undefined;
  const tipRow = tipTarget ? rows.find((r) => r.key === tipTarget.key) ?? null : null;
  const newCount = session.newAfterDay ? rows.filter((r) => r.isNew).length : 0;
  const bookmarkCount = session.bookmarks.length;

  const handleScroll = (e: UIEvent<HTMLDivElement>) => {
    hideTip();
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
              title="북마크한 사례만 보기"
              aria-label="북마크한 사례만"
              onClick={onToggleStarredOnly}
            >
              <StarIcon size={12} />
              <span>{bookmarkCount}</span>
            </TextButton>
            <Segmented
              label="정렬"
              mode="pressed"
              variant="plain"
              size="sm"
              value={session.sort}
              options={[
                { value: "score", label: "일치도", testId: "similar-sort-score" },
                { value: "recent", label: "최근", testId: "similar-sort-recent" },
              ]}
              onChange={onSortChange}
            />
          </>
        }
      >
        <span
          className="sim-list-title"
          data-testid="similar-result-count"
          title={
            session.scanned.total > 0
              ? `${session.scanned.total.toLocaleString()}곳 중 ${session.scanned.passedFrame.toLocaleString()}곳 비교 · ${session.elapsedMs}ms`
              : undefined
          }
        >
          {rows.length}건
        </span>
      </WindowToolbar>

      {session.snapshotOf && (
        <div className="sim-banner" data-testid="similar-snapshot-banner">
          <span>
            {session.snapshotOf.savedLastDay
              ? `${formatShortDate(session.snapshotOf.savedLastDay)} 저장 당시 결과예요`
              : "저장 당시 결과예요"}
          </span>
          {onResearchToday && (
            <TextButton data-testid="similar-research-today" onClick={onResearchToday}>
              ↻ 오늘 시장에서 다시 찾기
            </TextButton>
          )}
        </div>
      )}

      {!session.snapshotOf && session.newAfterDay && (
        <div className="sim-banner sim-banner-new" data-testid="similar-new-banner">
          <span>저장 뒤 새로 생긴 사례 {newCount}건</span>
        </div>
      )}

      <div
        ref={scrollRef}
        className="sim-list-scroll"
        data-testid="similar-match-list"
        onScroll={handleScroll}
      >
        {rows.length === 0 && !loading ? (
          <div className="sim-empty-results" data-testid="similar-zero-results">
            <p className="sim-empty-title">
              {session.starredOnly ? "북마크한 사례가 아직 없어요" : "조건에 맞는 닮은 구간이 없어요"}
            </p>
            {session.starredOnly ? (
              <button
                type="button"
                className="btn btn-sm"
                data-testid="similar-clear-starred"
                onClick={onToggleStarredOnly}
              >
                전체 사례 보기
              </button>
            ) : (
              <div className="sim-relax-list">
                {relaxationActions(session.filters).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className="btn btn-sm"
                    data-testid={`similar-relax-${opt.id}`}
                    onClick={() => onRelaxFilter(opt.patch)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div
            role="listbox"
            id={listId}
            aria-label="닮은 사례 목록"
            aria-activedescendant={activeOptionId}
            className="sim-listbox"
          >
            {rows.map((row, idx) => {
              const selected = idx === cursorIndex;
              const { match } = row;
              const reason = buildRowReason(session.reference, match, row.extraMeta?.lastBarLabel);

              return (
                <div
                  key={row.key}
                  id={`${listId}-opt-${idx}`}
                  role="option"
                  aria-selected={selected}
                  data-case-index={idx}
                  data-case-key={row.key}
                  data-testid="similar-match-row"
                  className="sim-row"
                  onClick={() => onSelect(row)}
                  onPointerEnter={(e) => showTipSoon({ key: row.key, element: e.currentTarget })}
                  onPointerLeave={hideTip}
                  onPointerDown={hideTip}
                >
                  <div className="sim-row-main">
                    <div className="sim-row-thumb">
                      <MiniCandles
                        bars={match.bars}
                        miniBars={row.extraMeta?.miniBars}
                        coreStartIndex={match.coreStartIndex}
                        width={64}
                        height={36}
                        className="sim-thumb-svg"
                      />
                    </div>
                    <div className="sim-row-info">
                      <div className="sim-row-top">
                        <span className="sim-row-name">{match.name}</span>
                        <span className="sim-row-date">{formatShortStartDate(match.start)}</span>
                        {row.isNew && (
                          <span className="win-tag" data-testid="similar-badge-new">
                            NEW
                          </span>
                        )}
                        {row.isSavedOnly && (
                          <span className="win-tag" data-testid="similar-badge-saved">
                            저장 당시
                          </span>
                        )}
                      </div>
                      <div className="sim-row-reason">{reason}</div>
                    </div>
                    <Score score={match.score} />
                    <button
                      type="button"
                      className="icon-btn sim-star-btn"
                      data-on={row.bookmarked ? "" : undefined}
                      data-testid="similar-row-star"
                      aria-pressed={row.bookmarked}
                      aria-label={`${match.name} ${row.bookmarked ? "북마크 해제" : "북마크"}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleBookmark(row.key);
                      }}
                    >
                      <StarIcon size={14} />
                    </button>
                  </div>

                </div>
              );
            })}
          </div>
        )}
      </div>
      {tipTarget && tipRow && <SimilarRowTip session={session} row={tipRow} anchor={tipTarget.element} onClose={hideTip} />}
    </div>
  );
}
