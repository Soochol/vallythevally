import type { MouseEvent } from "react";
import { toneClass } from "./journalEngine";
import { buildAggTooltipRows, formatWhereWon, formatWinRate, type WhereTooltipContent } from "./journalWhereModel";
import type { WherePartRow } from "./journalWhereParts";
import { ColHead } from "../ui/ColHead";
import { SignedBar } from "./SignedBar";

interface Props<K> {
  readonly rows: readonly WherePartRow<K>[];
  readonly selected: K | null;
  readonly rowTestId: (key: K) => string;
  readonly onToggle: (key: K) => void;
  readonly onHover: (content: WhereTooltipContent, event: MouseEvent<Element>) => void;
  readonly onLeave: () => void;
}

export function WhereTable<K extends string | number>({ rows, selected, rowTestId, onToggle, onHover, onLeave }: Props<K>) {
  const widest = rows.reduce((max, row) => Math.max(max, Math.abs(row.agg.net)), 0);
  return (
    <div className="jrn-wt" onMouseLeave={onLeave}>
      <ColHead className="jrn-wt-head" aria-hidden="true">
        <span>구간</span>
        <span>건</span>
        <span>승률</span>
        <span />
        <span>손익</span>
      </ColHead>
      {rows.map((row) => {
        const empty = row.agg.n === 0;
        const tone = toneClass(row.agg.net);
        return (
          <button
            key={row.key}
            type="button"
            className="jrn-wt-row"
            aria-pressed={selected === row.key}
            disabled={empty && selected !== row.key}
            data-testid={rowTestId(row.key)}
            onClick={() => onToggle(row.key)}
            onMouseEnter={(event) => {
              if (!empty) onHover({ title: row.label, rows: buildAggTooltipRows(row.agg) }, event);
            }}
          >
            <span className="jrn-wt-label">{row.label}</span>
            <span>{row.agg.n}</span>
            <span>{empty ? "–" : formatWinRate(row.agg.wr)}</span>
            {empty ? <span /> : <SignedBar value={row.agg.net} widest={widest} />}
            <span className={tone === "" ? "" : `jrn-${tone}`}>{empty ? "–" : formatWhereWon(row.agg.net)}</span>
            {row.detail !== null && <small className="jrn-wt-detail">{row.detail}</small>}
          </button>
        );
      })}
    </div>
  );
}
