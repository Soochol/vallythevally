import { toneClass } from "./journalEngine";
import { patternFilterKey } from "./journalPatternConditions";
import { PATTERN_MIN_TRADES, type PatternBinRow, type PatternSummary } from "./journalPatternModel";
import { formatWhereWon, formatWinRate, type WhereAgg } from "./journalWhereModel";
import { SignedBar } from "./SignedBar";

interface Props {
  readonly summary: PatternSummary;
  readonly overall: WhereAgg;
  readonly tradeCount: number;
  readonly activeKey: string | null;
  readonly onToggle: (key: string) => void;
}

function RankedRows({ rows, widest, empty, activeKey, onToggle }: { readonly rows: readonly PatternBinRow[]; readonly widest: number; readonly empty: string; readonly activeKey: string | null; readonly onToggle: (key: string) => void }) {
  if (rows.length === 0) return <p className="jrn-pt-empty">{empty}</p>;
  return (
    <>
      <div className="jrn-pt-sum-cols" aria-hidden="true">
        <span>구간</span>
        <span>건</span>
        <span>승률</span>
        <span />
        <span>손익</span>
      </div>
      {rows.map((row) => {
        const key = patternFilterKey(row.condition.id, row.bin);
        return (
          <button
            key={key}
            type="button"
            className="jrn-pt-sum-row"
            aria-pressed={activeKey === key}
            title={`${row.condition.name} · ${row.bin}, 누르면 이 매매만 남깁니다`}
            onClick={() => onToggle(key)}
          >
            <span className="jrn-pt-sum-name">
              {row.bin}
              <small>{row.condition.name}</small>
            </span>
            <span>{row.agg.n}</span>
            <span>{formatWinRate(row.agg.wr)}</span>
            <SignedBar value={row.agg.net} widest={widest} />
            <span className={`jrn-${toneClass(row.agg.net) || "mute"}`}>{formatWhereWon(row.agg.net)}</span>
          </button>
        );
      })}
    </>
  );
}

export function JournalPatternSummary({ summary, overall, tradeCount, activeKey, onToggle }: Props) {
  const widest = Math.max(1, ...[...summary.best, ...summary.worst].map((row) => Math.abs(row.agg.net)));
  return (
    <div className="jrn-pt-sum" data-testid="journal-pattern-summary">
      <h3 className="jrn-pt-sum-title">가장 번 자리</h3>
      <RankedRows rows={summary.best} widest={widest} empty={`${PATTERN_MIN_TRADES}건 이상 산 자리 가운데 번 곳이 없습니다.`} activeKey={activeKey} onToggle={onToggle} />
      <h3 className="jrn-pt-sum-title">가장 잃은 자리</h3>
      <RankedRows rows={summary.worst} widest={widest} empty={`${PATTERN_MIN_TRADES}건 이상 산 자리 가운데 잃은 곳이 없습니다.`} activeKey={activeKey} onToggle={onToggle} />
      <h3 className="jrn-pt-sum-title">승률을 가장 크게 가르는 조건</h3>
      {summary.splits.length === 0 ? (
        <p className="jrn-pt-empty">견줄 매매가 모자랍니다.</p>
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
      <p className="jrn-pt-sum-foot" data-testid="journal-pattern-overall">
        {`${tradeCount}매매 · 승률 ${formatWinRate(overall.wr)} · 실현손익 ${formatWhereWon(overall.net)}. ${PATTERN_MIN_TRADES}건이 안 되는 구간은 위 순위에서 뺐습니다.`}
      </p>
    </div>
  );
}
