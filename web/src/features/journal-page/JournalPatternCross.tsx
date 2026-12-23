import { toneClass } from "./journalEngine";
import {
  PATTERN_AXES,
  PATTERN_AXIS_NUMBERS,
  PATTERN_CONDITIONS,
  patternPairKey,
  type PatternCondition,
  type PatternConditionId,
  type PatternTerm,
} from "./journalPatternConditions";
import { PATTERN_MIN_TRADES, buildCrossConclusion, type PatternCross } from "./journalPatternModel";
import { formatWhereWon, formatWinRate } from "./journalWhereModel";
import { ConclusionText } from "./ConclusionText";
import { TableHead } from "../ui/ColHead";

function ConditionPicker({ label, value, numbered, onPick }: { readonly numbered: boolean; readonly label: string; readonly value: PatternConditionId; readonly onPick: (id: PatternConditionId) => void }) {
  return (
    <label>
      {label}
      <select
        value={value}
        aria-label={`${label} 조건`}
        data-testid={`journal-pattern-cross-${label === "세로" ? "rows" : "cols"}`}
        onChange={(e) => onPick(e.target.value as PatternConditionId)}
      >
        {PATTERN_AXES.map((axis) => (
          <optgroup key={axis.id} label={numbered ? `${PATTERN_AXIS_NUMBERS[axis.id]} ${axis.name}` : axis.name}>
            {PATTERN_CONDITIONS.filter((condition) => condition.axis === axis.id).map((condition) => (
              <option key={condition.id} value={condition.id}>
                {condition.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

function crossPressed(active: readonly PatternTerm[] | null, rows: PatternCondition, cols: PatternCondition, row: string, col: string): boolean {
  return active !== null && active.length === 2 && active.some((t) => t.condition.id === rows.id && t.bin === row) && active.some((t) => t.condition.id === cols.id && t.bin === col);
}

export function JournalPatternCrossCard({
  numbered = false,
  cross,
  active,
  onPick,
  onToggle,
}: {
  readonly numbered?: boolean;
  readonly cross: PatternCross;
  readonly active: readonly PatternTerm[] | null;
  readonly onPick: (at: 0 | 1, id: PatternConditionId) => void;
  readonly onToggle: (key: string) => void;
}) {
  const { rows, cols } = cross;
  const widest = Math.max(1, ...cross.cells.flat().map((cell) => Math.abs(cell.agg.net)));
  return (
    <article className="jrn-v2-card" data-testid="journal-pattern-cross">
      <div className="jrn-v2-card-hd">
        <div className="jrn-v2-card-title-col">
          <span className="jrn-v2-kicker">{numbered ? "11 · 두 조건 겹쳐 보기" : "두 조건 겹쳐 보기"}</span>
          <h3 className="page-section-title">어떤 조합에서 벌고 잃나</h3>
          <ConclusionText segments={buildCrossConclusion(cross)} testId="journal-pattern-conclusion-cross" />
        </div>
        <div className="jrn-pt-mx-ctl">
          <ConditionPicker numbered={numbered} label="세로" value={rows.id} onPick={(id) => onPick(0, id)} />
          <span aria-hidden="true">×</span>
          <ConditionPicker numbered={numbered} label="가로" value={cols.id} onPick={(id) => onPick(1, id)} />
        </div>
      </div>
      <div className="jrn-v2-card-body">
        <div className="jrn-pt-mx-wrap">
          <table className="jrn-pt-mx">
            <TableHead data-surface="page">
              <tr>
                <th />
                {cols.bins.map((col) => (
                  <th key={col} scope="col">
                    {col}
                  </th>
                ))}
              </tr>
            </TableHead>
            <tbody>
              {cross.cells.map((line, r) => (
                <tr key={rows.bins[r]}>
                  <th scope="row">{rows.bins[r]}</th>
                  {line.map((cell, c) => {
                    if (cell.agg.n === 0) return <td key={cell.col} className="jrn-pt-mx-zero" data-testid={`journal-pattern-cross-${r}-${c}`} />;
                    const tone = toneClass(cell.agg.net);
                    const strength = Math.round(8 + (Math.abs(cell.agg.net) / widest) * 46);
                    const few = cell.agg.n < PATTERN_MIN_TRADES;
                    return (
                      <td key={cell.col}>
                        <button
                          type="button"
                          aria-pressed={crossPressed(active, rows, cols, cell.row, cell.col)}
                          data-testid={`journal-pattern-cross-${r}-${c}`}
                          style={tone ? { background: `color-mix(in srgb, var(--${tone === "up" ? "up" : "down"}) ${strength}%, transparent)` } : undefined}
                          title={`${cell.row} × ${cell.col} · ${cell.agg.n}건 · 승률 ${formatWinRate(cell.agg.wr)} · ${formatWhereWon(cell.agg.net)}${few ? " · 표본이 적어 승률은 참고만" : ""}`}
                          onClick={() => onToggle(patternPairKey([rows.id, cell.row], [cols.id, cell.col]))}
                        >
                          <b>{`${cell.agg.n}건`}</b>
                          <small className={few ? "jrn-pt-few" : undefined}>{`${formatWinRate(cell.agg.wr)} · ${formatWhereWon(cell.agg.net)}`}</small>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="jrn-pt-mx-lg">
          <span>
            <i className="jrn-bg-up" />번 조합
          </span>
          <span>
            <i className="jrn-bg-dn" />잃은 조합
          </span>
          <span>색이 진할수록 금액이 큼</span>
          <span>빗금 = 한 번도 하지 않은 조합</span>
          <span data-testid="journal-pattern-cross-measured">{`칸을 누르면 그 조합의 매매만 남깁니다 · 함께 측정된 ${cross.measured}매매`}</span>
        </div>
      </div>
    </article>
  );
}
