import { useEffect, useMemo, useRef } from "react";
import { clamp, matchTradeFilter, toneClass, tradePnl } from "./journalEngine";
import {
  PATTERN_AXES,
  PATTERN_CONDITIONS,
  matchesPattern,
  parsePatternFilter,
  patternFilterKey,
  type PatternAxis,
  type PatternIndex,
} from "./journalPatternConditions";
import {
  PATTERN_MIN_TRADES,
  PATTERN_STRIPS,
  axisCoverage,
  buildAxisConclusion,
  conditionTable,
  stripPoints,
  summarizePatterns,
  type AxisCoverage,
  type PatternBinRow,
  type PatternConditionTable,
  type PatternReading,
} from "./journalPatternModel";
import { useJournalStore } from "./journalStore";
import type { JournalTrade } from "./journalTypes";
import { aggregateWhere, formatWhereWon, formatWinRate, type WhereConclusionSegment } from "./journalWhereModel";
import { usePlotWidth } from "./JournalWhereSection";

export type PatternStatus = "loading" | "error" | "ready" | "demo";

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

const STRIP_MIN_WIDTH = 280;
const STRIP_HEIGHT = 64;
const STRIP_PAD = 22;

function Conclusion({ segments, testId }: { readonly segments: readonly WhereConclusionSegment[]; readonly testId: string }) {
  return (
    <p className="jrn-v2-conclusion" data-testid={testId}>
      {segments.map((seg, idx) => {
        if (seg.emphasis === "up") return <b key={idx} className="jrn-up">{seg.text}</b>;
        if (seg.emphasis === "dn") return <b key={idx} className="jrn-dn">{seg.text}</b>;
        if (seg.emphasis === "strong") return <b key={idx}>{seg.text}</b>;
        return <span key={idx}>{seg.text}</span>;
      })}
    </p>
  );
}

function coverageText(axis: PatternAxis, coverage: AxisCoverage): string {
  const parts = [`측정 ${coverage.measured} / ${coverage.total}건`];
  if (coverage.young > 0) parts.push(`상장 초기·자료 부족 ${coverage.young}건`);
  if (coverage.held > 0) parts.push(`수정주가 불일치로 보류 ${coverage.held}건`);
  if (coverage.unmatched > 0) parts.push(`진입 자리 없음 ${coverage.unmatched}건`);
  if (axis.id === "size") parts.push("시가총액은 그날 종가 × 지금 상장주식수");
  return parts.join(" · ");
}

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

function ConditionBlock({ table, activeKey, onToggle }: { readonly table: PatternConditionTable; readonly activeKey: string | null; readonly onToggle: (key: string) => void }) {
  const top = Math.max(...table.rows.map((row) => row.agg.n));
  const widest = Math.max(1, ...table.rows.map((row) => Math.abs(row.agg.net)));
  return (
    <div className="jrn-pt-cond" data-testid={`journal-pattern-cond-${table.condition.id}`}>
      <div className="jrn-pt-cond-title" title={table.condition.rule}>
        {table.condition.name}
        <small>{`${table.measured}건${table.missing > 0 ? ` · 자료 없음 ${table.missing}건` : ""}`}</small>
      </div>
      <div className="jrn-pt-cols" aria-hidden="true">
        <span>구간</span>
        <span>매매 비중</span>
        <span>건</span>
        <span>승률</span>
        <span>실현손익</span>
      </div>
      {table.rows.map((row, idx) => {
        const key = patternFilterKey(table.condition.id, row.bin);
        const few = row.agg.n > 0 && row.agg.n < PATTERN_MIN_TRADES;
        const tone = toneClass(row.agg.net);
        return (
          <button
            key={row.bin}
            type="button"
            className={`jrn-pt-row${row.agg.n > 0 && row.agg.n === top ? " jrn-pt-top" : ""}${row.agg.n === 0 ? " jrn-pt-zero" : ""}`}
            aria-pressed={activeKey === key}
            data-testid={`journal-pattern-row-${table.condition.id}-${idx}`}
            title={`${row.bin} · ${row.agg.n}건 · 승률 ${formatWinRate(row.agg.wr)} · ${formatWhereWon(row.agg.net)}${few ? " · 표본이 적어 승률은 참고만" : ""}`}
            onClick={() => onToggle(key)}
          >
            <span className="jrn-pt-label">{row.bin}</span>
            <span className="jrn-pt-share">
              <i style={{ width: `${row.share.toFixed(1)}%` }} />
              <b>{`${Math.round(row.share)}%`}</b>
            </span>
            <span className="jrn-pt-n">{row.agg.n}</span>
            <span className={`jrn-pt-wr${few ? " jrn-pt-few" : ""}`}>{row.agg.n > 0 ? formatWinRate(row.agg.wr) : "–"}</span>
            <span className={`jrn-pt-pv${tone ? ` jrn-${tone}` : ""}`}>
              {row.agg.net !== 0 && <i className={tone ? `jrn-bg-${tone}` : ""} style={{ width: `${(Math.abs(row.agg.net) / widest) * 40}%` }} />}
              <em>{row.agg.n > 0 ? formatWhereWon(row.agg.net) : "–"}</em>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function Strip({ axis, trades, readings, afterCost }: { readonly axis: PatternAxis; readonly trades: readonly JournalTrade[]; readonly readings: ReadonlyMap<string, PatternReading>; readonly afterCost: boolean }) {
  const plotRef = useRef<HTMLDivElement | null>(null);
  const width = usePlotWidth(plotRef, STRIP_MIN_WIDTH);
  const spec = PATTERN_STRIPS[axis.id];
  const points = stripPoints(axis.id, trades, readings);
  const scale = (v: number) => (spec.log ? Math.log(v) : v);
  const lo = scale(spec.ticks[0] ?? 0);
  const hi = scale(spec.ticks[spec.ticks.length - 1] ?? 1);
  const x = (v: number) => STRIP_PAD + ((clamp(scale(v), lo, hi) - lo) / (hi - lo)) * (width - STRIP_PAD * 2);
  const widest = Math.max(1, ...points.map((pt) => Math.abs(tradePnl(pt.trade, afterCost))));
  return (
    <div ref={plotRef} className="jrn-pt-strip">
      <div className="jrn-pt-strip-cap">
        <span>{`${spec.name} · 점 하나가 매매 한 건`}</span>
        <span>
          <span className="jrn-up">●</span> 수익 <span className="jrn-dn">●</span> 손실 · 크기 = 손익 금액
        </span>
      </div>
      <svg width={width} height={STRIP_HEIGHT} viewBox={`0 0 ${width} ${STRIP_HEIGHT}`} role="img" aria-label={`${spec.name} 분포`} data-testid={`journal-pattern-strip-${axis.id}`}>
        {spec.ticks.map((tick) => (
          <g key={tick}>
            <line x1={x(tick)} x2={x(tick)} y1={4} y2={46} className="jrn-pt-tick" />
            <text x={x(tick)} y={60} textAnchor="middle" className="jrn-pt-tick-label">{`${tick}${spec.unit}`}</text>
          </g>
        ))}
        {points.map((pt, idx) => {
          const pnl = tradePnl(pt.trade, afterCost);
          return (
            <circle
              key={pt.trade.id}
              cx={x(pt.value).toFixed(1)}
              cy={8 + ((idx * 37) % 34)}
              r={(2.2 + Math.sqrt(Math.abs(pnl) / widest) * 5).toFixed(1)}
              className={pnl >= 0 ? "jrn-pt-dot-up" : "jrn-pt-dot-dn"}
            >
              <title>{`${pt.trade.name} ${pt.trade.entryDay} · ${pt.value.toFixed(1)}${spec.unit} · ${formatWhereWon(pnl)}`}</title>
            </circle>
          );
        })}
      </svg>
    </div>
  );
}

export function JournalPatternSection({ periodTrades, pattern, filteredListCount, onScrollTop }: Props) {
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
  const active = activeKey === null ? null : parsePatternFilter(activeKey);
  const { index, readings } = pattern;

  const base = useMemo(
    () => periodTrades.filter((t) => matchTradeFilter(t, filters, notes, afterCost, index, "pattern")),
    [periodTrades, filters, notes, afterCost, index],
  );
  const narrowed = useMemo(
    () => (activeKey === null ? base : base.filter((t) => matchesPattern(t.id, activeKey, index))),
    [base, activeKey, index],
  );

  const tables = useMemo(
    () => PATTERN_CONDITIONS.map((condition) => conditionTable(condition, active?.condition.id === condition.id ? base : narrowed, index, afterCost)),
    [base, narrowed, active?.condition.id, index, afterCost],
  );
  const summary = useMemo(() => summarizePatterns(tables), [tables]);
  const overall = useMemo(() => aggregateWhere(narrowed, afterCost), [narrowed, afterCost]);
  const toggle = (key: string) => toggleFilter("pattern", key);

  return (
    <section ref={rootRef} className="jrn-where jrn-pattern" data-testid="journal-pattern-section" aria-label="내 매매패턴 분석">
      <div className="jrn-band-head">
        <h2 className="jrn-band-title">내 매매패턴 분석</h2>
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
          : `거르는 중 · ${active.condition.name} ${active.bin} · ${narrowed.length}매매`}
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
                    <span className="jrn-v2-kicker">{`${axis.no} · ${axis.name}`}</span>
                    <h3>{axis.question}</h3>
                    <Conclusion segments={buildAxisConclusion(axisTables)} testId={`journal-pattern-conclusion-${axis.id}`} />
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
        </div>
      )}
    </section>
  );
}
