import { useEffect, useId, useRef, type UIEvent } from "react";
import type { SimilarWindowFilters } from "../../api/generated/SimilarWindowFilters";
import type { SearchSession, SimilarSort, VisibleMatchRow } from "../../stores/similar";
import {
  buildFactChips,
  buildOneLineReason,
  formatCompactRange,
  formatShortDate,
  relaxationActions,
  type CaseKey,
} from "../../stores/similarExplain";
import { StarIcon } from "../../ui/icons";
import { Segmented } from "../ui/Segmented";
import { TextButton, WindowToolbar } from "../ui/WindowRows";
import { computeSharedAtrScale, MiniCandles } from "./MiniCandles";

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

function ScoreMeter({ score }: { score: number }) {
  const rounded = Math.round(Number.isFinite(score) ? score : 0);
  const fill = Math.max(0, Math.min(100, rounded));
  return (
    <div className="sim-score" aria-label={`일치도 ${rounded}점`}>
      <b className="sim-score-num">{rounded}</b>
      <span className="sim-score-bar" aria-hidden="true">
        <i style={{ width: `${fill}%` }} />
      </span>
    </div>
  );
}

function FactorBar({ label, value }: { label: string; value: number | null }) {
  if (value === null) {
    return (
      <div className="sim-factor sim-factor-off">
        <span className="sim-factor-label">{label}</span>
        <span className="sim-factor-val">—</span>
      </div>
    );
  }
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div className="sim-factor">
      <span className="sim-factor-label">{label}</span>
      <span className="sim-factor-val">{pct}</span>
      <span className="sim-factor-track" aria-hidden="true">
        <span className="sim-factor-fill" style={{ width: `${pct}%` }} />
      </span>
    </div>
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
  const newCount = session.newAfterDay ? rows.filter((r) => r.isNew).length : 0;
  const bookmarkCount = session.bookmarks.length;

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
        <span className="sim-list-title" data-testid="similar-result-count">
          닮은 사례 {rows.length}
        </span>
        {session.scanned.total > 0 && (
          <span
            className="sim-list-stats"
            title={`${session.scanned.total.toLocaleString()}곳 중 ${session.scanned.passedFrame.toLocaleString()}곳 비교 · ${session.elapsedMs}ms`}
          >
            {session.scanned.total.toLocaleString()}곳에서 찾음
          </span>
        )}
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
              const reason = buildOneLineReason(session.reference, match, session.filters, row.extraMeta?.lastBarLabel);
              const chips = selected ? buildFactChips(session.reference, match, session.filters, row.extraMeta?.lastBarLabel) : [];
              const sharedScale = selected
                ? computeSharedAtrScale(
                    session.reference.bars,
                    session.reference.coreStartIndex,
                    match.bars,
                    match.coreStartIndex,
                    row.extraMeta?.miniBars,
                  )
                : undefined;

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
                        <span className="sim-row-date">{formatCompactRange(match.start, match.end)}</span>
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
                    <ScoreMeter score={match.score} />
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

                  {selected && (
                    <div className="sim-row-expand" data-testid="similar-row-expand">
                      <div className="sim-compare-charts">
                        <div className="sim-compare-pane">
                          <span className="sim-compare-caption">기준</span>
                          <MiniCandles
                            bars={session.reference.bars}
                            coreStartIndex={session.reference.coreStartIndex}
                            width={132}
                            height={58}
                            scale={sharedScale}
                          />
                        </div>
                        <div className="sim-compare-pane">
                          <span className="sim-compare-caption">사례</span>
                          <MiniCandles
                            bars={match.bars}
                            miniBars={row.extraMeta?.miniBars}
                            coreStartIndex={match.coreStartIndex}
                            width={132}
                            height={58}
                            scale={sharedScale}
                          />
                        </div>
                      </div>
                      <div className="sim-factors">
                        <FactorBar label="몸통" value={match.components.body} />
                        <FactorBar label="꼬리" value={match.components.tail} />
                        <FactorBar label="갭" value={match.components.gap} />
                        <FactorBar label="이평 위치" value={match.components.maPosition} />
                        <FactorBar label="거래량" value={match.components.volume} />
                      </div>
                      {chips.length > 0 && <p className="sim-row-facts">{chips.join(" · ")}</p>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
