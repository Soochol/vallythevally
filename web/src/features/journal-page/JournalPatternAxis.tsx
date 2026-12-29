import { useRef } from "react";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { usePointerTip } from "../overlay/usePointerTip";
import { clamp, toneClass, tradePnl } from "./journalEngine";
import { patternFilterKey, type PatternAxis } from "./journalPatternConditions";
import {
  NOTE_LABELS,
  PATTERN_MIN_TRADES,
  PATTERN_STRIPS,
  axisCoverage,
  buildAxisConclusion,
  stripPoints,
  type AxisCoverage,
  type CoverageNote,
  type PatternConditionTable,
  type PatternReading,
} from "./journalPatternModel";
import type { JournalTrade } from "./journalTypes";
import { formatWhereWon, formatWinRate } from "./journalWhereModel";
import { ConclusionText } from "./ConclusionText";
import { usePlotWidth } from "./usePlotWidth";

const STRIP_MIN_WIDTH = 280;
const STRIP_HEIGHT = 64;
const STRIP_PAD = 22;

export function coverageText(axis: PatternAxis, coverage: AxisCoverage): string {
  const parts = [`측정 ${coverage.measured} / ${coverage.total}건`];
  for (const [note, label] of Object.entries(NOTE_LABELS) as [CoverageNote, string][]) {
    const count = coverage.notes[note] ?? 0;
    if (count > 0) parts.push(`${label} ${count}건`);
  }
  if (coverage.unmatched > 0) parts.push(`진입 자리 없음 ${coverage.unmatched}건`);
  if (axis.id === "size") parts.push("시가총액은 그날 종가 × 지금 상장주식수");
  return parts.join(" · ");
}

export function ConditionBlock({ table, activeKey, onToggle }: { readonly table: PatternConditionTable; readonly activeKey: string | null; readonly onToggle: (key: string) => void }) {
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

export function Strip({ axis, trades, readings, afterCost }: { readonly axis: PatternAxis; readonly trades: readonly JournalTrade[]; readonly readings: ReadonlyMap<string, PatternReading>; readonly afterCost: boolean }) {
  const plotRef = useRef<HTMLDivElement | null>(null);
  const width = usePlotWidth(plotRef, STRIP_MIN_WIDTH);
  const { tip, showTip, hideTip } = usePointerTip();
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
              onPointerMove={(event) => showTip(event, pt.trade.id, () => (
                <>
                  <TipTitle>{pt.trade.name}</TipTitle>
                  <TipRow name="진입일">{pt.trade.entryDay}</TipRow>
                  <TipRow name={spec.name}>{`${pt.value.toFixed(1)}${spec.unit}`}</TipRow>
                  <TipRow name="손익" tone={pnl >= 0 ? "up" : "down"}>{formatWhereWon(pnl)}</TipRow>
                </>
              ))}
              onPointerLeave={hideTip}
            />
          );
        })}
      </svg>
      {tip}
    </div>
  );
}

interface Props {
  readonly axis: PatternAxis;
  readonly tables: readonly PatternConditionTable[];
  readonly trades: readonly JournalTrade[];
  readonly readings: ReadonlyMap<string, PatternReading>;
  readonly afterCost: boolean;
  readonly activeKey: string | null;
  readonly onToggle: (key: string) => void;
}

export function JournalPatternAxisPanel({ axis, tables, trades, readings, afterCost, activeKey, onToggle }: Props) {
  const axisTables = tables.filter((table) => table.condition.axis === axis.id);
  const coverage = axisCoverage(axis.id, trades, readings);
  const share = coverage.total > 0 ? (coverage.measured / coverage.total) * 100 : 0;
  return (
    <article className="jrn-pt-axis" data-testid={`journal-pattern-axis-${axis.id}`}>
      <div className="jrn-pt-axis-hd">
        <div className="jrn-v2-card-title-col">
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
      {coverage.measured === 0 ? (
        <div className="jrn-pt-na">이 기간에 잰 매매가 없습니다.</div>
      ) : (
        <>
          <Strip axis={axis} trades={trades} readings={readings} afterCost={afterCost} />
          <div className="jrn-pt-conds">
            {axisTables.map((table) => (
              <ConditionBlock key={table.condition.id} table={table} activeKey={activeKey} onToggle={onToggle} />
            ))}
          </div>
        </>
      )}
    </article>
  );
}
