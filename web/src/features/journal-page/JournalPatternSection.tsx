import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Segmented } from "../ui/Segmented";
import { matchTradeFilter } from "./journalEngine";
import {
  PATTERN_AXES,
  PATTERN_CONDITIONS,
  matchesTerms,
  parsePatternFilter,
  patternCondition,
  patternFilterLabel,
  type PatternAxisId,
  type PatternConditionId,
  type PatternIndex,
} from "./journalPatternConditions";
import { conditionTable, crossTable, summarizePatterns, type PatternReading, type PatternStatus } from "./journalPatternModel";
import { useJournalStore } from "./journalStore";
import type { JournalTrade } from "./journalTypes";
import { aggregateWhere } from "./journalWhereModel";
import { JournalPatternAxisPanel } from "./JournalPatternAxis";
import { JournalPatternCrossCard } from "./JournalPatternCross";
import { JournalPatternSummary } from "./JournalPatternSummary";

export interface JournalPatternData {
  readonly readings: ReadonlyMap<string, PatternReading>;
  readonly index: PatternIndex;
  readonly status: PatternStatus;
  readonly retry: () => void;
}

interface Props {
  readonly periodTrades: readonly JournalTrade[];
  readonly pattern: JournalPatternData;
  readonly filteredListCount: number;
  readonly onScrollTop: () => void;
}

const DEFAULT_CROSS: readonly [PatternConditionId, PatternConditionId] = ["maPos", "prog"];

export function JournalPatternSection({ periodTrades, pattern, filteredListCount, onScrollTop }: Props) {
  const filters = useJournalStore((s) => s.filters);
  const afterCost = useJournalStore((s) => s.afterCost);
  const notes = useJournalStore((s) => s.notes);
  const toggleFilter = useJournalStore((s) => s.toggleFilter);
  const requestPatterns = useJournalStore((s) => s.requestPatterns);
  const rootRef = useRef<HTMLElement | null>(null);
  const [axisId, setAxisId] = useState<PatternAxisId>("daily");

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

  const axis = PATTERN_AXES.find((item) => item.id === axisId) ?? PATTERN_AXES[0]!;

  return (
    <section ref={rootRef} className="jrn-where jrn-pattern" data-testid="journal-pattern-section" aria-label="내 매매 패턴">
      <div className="jrn-band-head">
        <h2 className="jrn-band-title page-section-title">내 매매 패턴</h2>
        <span className="jrn-grow" />
        {Object.values(filters).some((v) => v !== null) && (
          <button type="button" className="jrn-route-btn" data-testid="journal-pattern-jump-top" onClick={onScrollTop}>
            {`↑ ${filteredListCount}건 보기`}
          </button>
        )}
      </div>
      <p className="jrn-pt-lead">살 때의 자리를 구간으로 나눠, 구간마다 승률과 손익을 봅니다.</p>
      {active !== null && (
        <p className="jrn-pt-hint" data-testid="journal-pattern-hint">{`거르는 중 · ${patternFilterLabel(active)} · ${narrowed.length}매매`}</p>
      )}

      {pattern.status === "demo" ? (
        <div className="jrn-v2-card jrn-pt-state" data-testid="journal-pattern-state">예시 매매에는 진입 자리 자료가 없습니다.</div>
      ) : pattern.status === "error" ? (
        <div className="jrn-v2-card jrn-pt-state" data-testid="journal-pattern-state">
          진입 자리를 불러오지 못했습니다.
          <button type="button" className="jrn-route-btn" onClick={pattern.retry}>다시 시도</button>
        </div>
      ) : pattern.status === "loading" ? (
        <div className="jrn-v2-card jrn-pt-state" data-testid="journal-pattern-state">진입 자리를 계산하는 중입니다.</div>
      ) : (
        <div className="jrn-v2-stack">
          <div className="jrn-pt-grid">
            <JournalPatternSummary summary={summary} overall={overall} tradeCount={narrowed.length} activeKey={activeKey} onToggle={toggle} />
            <div className="jrn-pt-axis-col">
              <Segmented<PatternAxisId>
                label="자리 종류"
                mode="pressed"
                size="sm"
                className="jrn-pt-tabs"
                value={axis.id}
                options={PATTERN_AXES.map((item) => ({ value: item.id, label: item.name, testId: `journal-pattern-tab-${item.id}` }))}
                onChange={setAxisId}
              />
              <JournalPatternAxisPanel axis={axis} tables={tables} trades={narrowed} readings={readings} afterCost={afterCost} activeKey={activeKey} onToggle={toggle} />
            </div>
          </div>
          {cross !== null && (
            <JournalPatternCrossCard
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
