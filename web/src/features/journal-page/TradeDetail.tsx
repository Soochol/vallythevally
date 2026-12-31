import { SymbolMark } from "../list/SymbolMark";
import { Segmented } from "../ui/Segmented";
import { dayShortLabel, formatMinutes, formatPct, formatWon, toneClass } from "./journalEngine";
import { JOURNAL_TFS, type JournalSymbolGroup, type JournalTf, type JournalTrade } from "./journalTypes";

export interface DetailTotals {
  readonly net: number;
  readonly retPct: number;
}

const toned = (value: number): string => (toneClass(value) === "" ? "" : `jrn-${toneClass(value)}`);

function timeline(trade: JournalTrade | null, group: JournalSymbolGroup, soldAlongside: number): string {
  if (trade === null) return `${dayShortLabel(group.day)} · ${group.trades.length}번 매매`;
  const bought = `${dayShortLabel(trade.entryDay)} ${formatMinutes(trade.entryMin)}`;
  const quantity = `${trade.qty.toLocaleString("ko-KR")}주`;
  if (trade.held !== undefined) {
    const holding = `${bought} 매수 · ${quantity} 보유`;
    return soldAlongside > 0 ? `${holding} · ${soldAlongside.toLocaleString("ko-KR")}주 매도` : holding;
  }
  const sold = `${trade.swing ? `${dayShortLabel(trade.exitDay)} ` : ""}${formatMinutes(trade.exitMin)}`;
  return `${bought} → ${sold} · ${quantity}`;
}

export function TradeDetailHead({ group, trade, totals, tf, onTf, soldAlongside }: {
  readonly group: JournalSymbolGroup;
  readonly trade: JournalTrade | null;
  readonly totals: DetailTotals;
  readonly tf: JournalTf;
  readonly onTf: (tf: JournalTf) => void;
  readonly soldAlongside: number;
}) {
  const nxt = trade === null ? group.hasNxt : trade.venue === "nxt";
  return (
    <div className="jrn-d-head">
      <div className="jrn-d-symbol">
        <SymbolMark code={group.code} name={group.name} />
        <div>
          <div className="jrn-d-title">
            <b className="page-section-title" data-testid="journal-detail-name" title={nxt ? `${group.code} NXT` : group.code} data-hover-tooltip="">{group.name}</b>
          </div>
          <p className="jrn-d-sentence" data-testid="journal-detail-when">{timeline(trade, group, soldAlongside)}</p>
        </div>
      </div>
      <div className="jrn-d-head-right">
        <div className="jrn-d-pnl-pair" data-testid="journal-detail-pnl">
          {trade?.held !== undefined && <small className="jrn-mute">평가손익</small>}
          <b className={toned(totals.net)}>{`${formatWon(totals.net)}원`}</b>
          <span className={toned(totals.retPct)}>{formatPct(totals.retPct)}</span>
        </div>
        <Segmented label="봉 주기" mode="pressed" size="sm" value={tf} options={JOURNAL_TFS.map(({ tf: value, label }) => ({ value, label }))} onChange={onTf} />
      </div>
    </div>
  );
}
