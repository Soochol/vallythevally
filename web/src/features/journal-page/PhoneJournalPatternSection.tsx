import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { matchTradeFilter, toneClass } from "./journalEngine";
import {
  PATTERN_AXES,
  PATTERN_AXIS_NUMBERS,
  PATTERN_CONDITIONS,
  matchesTerms,
  parsePatternFilter,
  patternCondition,
  patternFilterKey,
  patternFilterLabel,
  type PatternConditionId,
} from "./journalPatternConditions";
import {
  PATTERN_MIN_TRADES,
  axisCoverage,
  buildAxisConclusion,
  conditionTable,
  crossTable,
  summarizePatterns,
  type PatternBinRow,
} from "./journalPatternModel";
import { useJournalStore } from "./journalStore";
import type { JournalTrade } from "./journalTypes";
import { aggregateWhere, formatWhereWon, formatWinRate } from "./journalWhereModel";
import { ConclusionText } from "./ConclusionText";
import { ConditionBlock, Strip, coverageText } from "./JournalPatternAxis";
import { JournalPatternCrossCard } from "./JournalPatternCross";
import type { JournalPatternData } from "./JournalPatternSection";
import "./phonePatternSection.css";

interface Props {
  readonly periodTrades: readonly JournalTrade[];
  readonly pattern: JournalPatternData;
  readonly filteredListCount: number;
  readonly onScrollTop: () => void;
}

const DEFAULT_CROSS: readonly [PatternConditionId, PatternConditionId] = ["maPos", "prog"];

function SummaryRow({ row, active, onToggle }: { readonly row: PatternBinRow; readonly active: boolean; readonly onToggle: () => void }) {
  return (
    <button
      type="button"
      className="jrn-pt-sum-row"
      aria-pressed={active}
      title={`${row.condition.name} · ${row.bin} — 누르면 이 매매만 남깁니다`}
      onClick={onToggle}
    >
      <span className="jrn-pt-sum-name">
        {row.bin}
        <small>{row.condition.name}</small>
      </span>
      <span>{`${row.agg.n}건`}</span>
      <span>{formatWinRate(row.agg.wr)}</span>
      <span className={`jrn-${toneClass(row.agg.net) || "mute"}`}>{formatWhereWon(row.agg.net)}</span>
    </button>
  );
}

export function PhoneJournalPatternSection({ periodTrades, pattern, filteredListCount, onScrollTop }: Props) {
  const filters = useJournalStore((s) => s.filters);
  const afterCost = useJournalStore((s) => s.afterCost);
  const notes = useJournalStore((s) => s.notes);
  const toggleFilter = useJournalStore((s) => s.toggleFilter);
  const requestPatterns = useJournalStore((s) => s.requestPatterns);
  const rootRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = rootRef.current;
    if (el === null || typeof IntersectionObserver === "undefined") {
      requestPatterns();
      return;
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        requestPatterns();
        io.disconnect();
      }
    }, { rootMargin: "400px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [requestPatterns]);

  const activeKey = filters.pattern;
  const active = useMemo(() => (activeKey === null ? null : parsePatternFilter(activeKey)), [activeKey]);
  const { index, readings } = pattern;
  const [crossIds, setCrossIds] = useState<readonly [PatternConditionId, PatternConditionId]>(DEFAULT_CROSS);

  const base = useMemo(
    () => periodTrades.filter((t) => matchTradeFilter(t, filters, notes, afterCost, index, "pattern")),
    [periodTrades, filters, notes, afterCost, index],
  );
  const narrowed = useMemo(
    () => (active === null ? base : base.filter((t) => matchesTerms(t.id, active, index))),
    [base, active, index],
  );
  const without = useCallback(
    (ids: readonly PatternConditionId[]) => {
      const kept = (active ?? []).filter((term) => !ids.includes(term.condition.id));
      if (active === null || kept.length === active.length) return narrowed;
      return kept.length === 0 ? base : base.filter((t) => matchesTerms(t.id, kept, index));
    },
    [active, base, narrowed, index],
  );

  const tables = useMemo(
    () => PATTERN_CONDITIONS.map((condition) => conditionTable(condition, without([condition.id]), index, afterCost)),
    [without, index, afterCost],
  );
  const cross = useMemo(() => {
    const [rowId, colId] = crossIds;
    const rows = patternCondition(rowId);
    const cols = patternCondition(colId);
    return rows === undefined || cols === undefined ? null : crossTable(rows, cols, without(crossIds), index, afterCost);
  }, [crossIds, without, index, afterCost]);
  const summary = useMemo(() => summarizePatterns(tables), [tables]);
  const overall = useMemo(() => aggregateWhere(narrowed, afterCost), [narrowed, afterCost]);
  const toggle = (key: string) => toggleFilter("pattern", key);

  return (
    <section ref={rootRef} className="jrn-where jrn-pattern jrn-pt-phone" data-testid="journal-pattern-section" aria-label="내 매매패턴 분석">
      <div className="jrn-band-head">
        <h2 className="jrn-band-title page-section-title">내 매매패턴 분석</h2>
        <span className="jrn-band-cap">매수 체결 순간의 자리를 조건별 구간으로 나눠 구간마다 빈도·승률·실현손익을 봅니다</span>
        <span className="jrn-grow" />
        {Object.values(filters).some((v) => v !== null) && (
          <button type="button" className="jrn-route-btn" data-testid="journal-pattern-jump-top" onClick={onScrollTop}>
            {`↑ ${filteredListCount}건 보기`}
          </button>
        )}
      </div>
      <p className="jrn-pt-hint" data-testid="journal-pattern-hint">
        {active === null
          ? "구간 줄을 누르면 그 매매만 남기고 이 섹션과 위쪽 매매 목록·세 관점 차트가 함께 걸러집니다."
          : `거르는 중 · ${patternFilterLabel(active)} · ${narrowed.length}매매`}
      </p>

      {pattern.status === "demo" ? (
        <div className="jrn-v2-card jrn-pt-state" data-testid="journal-pattern-state">데모 매매에는 진입 자리 자료가 없습니다.</div>
      ) : pattern.status === "error" ? (
        <div className="jrn-v2-card jrn-pt-state" data-testid="journal-pattern-state">
          진입 자리를 불러오지 못했습니다.
          <button type="button" className="jrn-route-btn" onClick={pattern.retry}>다시 시도</button>
        </div>
      ) : pattern.status === "loading" ? (
        <div className="jrn-v2-card jrn-pt-state" data-testid="journal-pattern-state">진입 자리를 계산하는 중입니다.</div>
      ) : (
        <div className="jrn-v2-stack">
          <article className="jrn-v2-card" data-testid="journal-pattern-summary">
            <div className="jrn-pt-sum">
              <div>
                <h4>많이 번 자리</h4>
                <p>실현손익 합이 큰 구간 · 건수 · 승률</p>
                {summary.best.length === 0 ? (
                  <span className="jrn-mute">{`표본 ${PATTERN_MIN_TRADES}건 이상인 수익 구간이 없습니다.`}</span>
                ) : (
                  summary.best.map((row) => {
                    const key = patternFilterKey(row.condition.id, row.bin);
                    return <SummaryRow key={key} row={row} active={activeKey === key} onToggle={() => toggle(key)} />;
                  })
                )}
              </div>
              <div>
                <h4>많이 잃은 자리</h4>
                <p>실현손익 합이 가장 낮은 구간</p>
                {summary.worst.length === 0 ? (
                  <span className="jrn-mute">{`표본 ${PATTERN_MIN_TRADES}건 이상인 손실 구간이 없습니다.`}</span>
                ) : (
                  summary.worst.map((row) => {
                    const key = patternFilterKey(row.condition.id, row.bin);
                    return <SummaryRow key={key} row={row} active={activeKey === key} onToggle={() => toggle(key)} />;
                  })
                )}
              </div>
              <div>
                <h4>승률을 가장 크게 가르는 조건</h4>
                <p>같은 조건 안에서 승률이 가장 높은 구간과 낮은 구간</p>
                {summary.splits.length === 0 ? (
                  <span className="jrn-mute">견줄 표본이 모자랍니다.</span>
                ) : (
                  summary.splits.map((split) => (
                    <div key={split.condition.id} className="jrn-pt-split">
                      <span className="jrn-pt-sum-name">
                        {split.condition.name}
                        <small>{`${split.high.bin} ${formatWinRate(split.high.agg.wr)} ↔ ${split.low.bin} ${formatWinRate(split.low.agg.wr)}`}</small>
                      </span>
                      <span>{`${Math.round(split.gap)}%p`}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="jrn-pt-sum-foot" data-testid="journal-pattern-overall">
              {`${narrowed.length}매매 · 승률 ${formatWinRate(overall.wr)} · 실현손익 ${formatWhereWon(overall.net)}. 한 매매가 조건마다 한 구간씩 잡히므로 여러 자리에 함께 나옵니다. 표본 ${PATTERN_MIN_TRADES}건 미만 구간은 요약에서 뺐습니다.`}
            </div>
          </article>

          {PATTERN_AXES.map((axis) => {
            const axisTables = tables.filter((table) => table.condition.axis === axis.id);
            const coverage = axisCoverage(axis.id, narrowed, readings);
            const share = coverage.total > 0 ? (coverage.measured / coverage.total) * 100 : 0;
            return (
              <article key={axis.id} className="jrn-v2-card" data-testid={`journal-pattern-axis-${axis.id}`}>
                <div className="jrn-v2-card-hd">
                  <div className="jrn-v2-card-title-col">
                    <span className="jrn-v2-kicker">{`${PATTERN_AXIS_NUMBERS[axis.id]} · ${axis.name}`}</span>
                    <h3 className="page-section-title">{axis.question}</h3>
                    <ConclusionText segments={buildAxisConclusion(axisTables)} testId={`journal-pattern-conclusion-${axis.id}`} />
                  </div>
                  <div className="jrn-pt-cov" data-testid={`journal-pattern-coverage-${axis.id}`}>
                    <span className="jrn-pt-cov-bar" aria-hidden="true">
                      <i style={{ width: `${share.toFixed(1)}%` }} />
                    </span>
                    {coverageText(axis, coverage)}
                  </div>
                </div>
                <div className="jrn-v2-card-body">
                  {coverage.measured === 0 ? (
                    <div className="jrn-pt-na">이 기간에 잰 매매가 없습니다.</div>
                  ) : (
                    <>
                      <Strip axis={axis} trades={narrowed} readings={readings} afterCost={afterCost} />
                      <div className="jrn-pt-conds">
                        {axisTables.map((table) => (
                          <ConditionBlock key={table.condition.id} table={table} activeKey={activeKey} onToggle={toggle} />
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </article>
            );
          })}
          {cross !== null && (
            <JournalPatternCrossCard
              numbered
              cross={cross}
              active={active}
              onPick={(at, id) =>
                setCrossIds((ids) => {
                  const next: [PatternConditionId, PatternConditionId] = [ids[0], ids[1]];
                  if (next[1 - at] === id) next[1 - at] = next[at]!;
                  next[at] = id;
                  return next;
                })
              }
              onToggle={toggle}
            />
          )}
        </div>
      )}
    </section>
  );
}