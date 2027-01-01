import { SymbolMark } from "../list/SymbolMark";
import { Segmented } from "../ui/Segmented";
import { dayShortLabel, formatMinutes, formatPct, formatWon, toneClass } from "./journalEngine";
import { JOURNAL_TFS, type JournalTf, type JournalTrade } from "./journalTypes";
import type { StudioReplay } from "./replay/useStudioReplay";
import type { SymbolRow } from "./symbolRows";
import type { SymbolHistoryStatus } from "./useSymbolHistory";

export interface DetailTotals {
  readonly net: number;
  readonly retPct: number;
  readonly basis: string | null;
}

const toned = (value: number): string => (toneClass(value) === "" ? "" : `jrn-${toneClass(value)}`);

const HISTORY_NOTE: Readonly<Record<SymbolHistoryStatus, string>> = {
  whole: "",
  receiving: " · 지난 체결 받는 중",
  failed: " · 지난 체결을 다 받지 못했습니다",
};

function timeline(trade: JournalTrade, soldAlongside: number): string {
  const bought = `${dayShortLabel(trade.entryDay)} ${formatMinutes(trade.entryMin)}`;
  const quantity = `${trade.qty.toLocaleString("ko-KR")}주`;
  if (trade.held !== undefined) {
    const holding = `${bought} 매수 · ${quantity} 보유`;
    return soldAlongside > 0 ? `${holding} · ${soldAlongside.toLocaleString("ko-KR")}주 매도` : holding;
  }
  const sold = `${trade.swing ? `${dayShortLabel(trade.exitDay)} ` : ""}${formatMinutes(trade.exitMin)}`;
  return `${bought} → ${sold} · ${quantity}`;
}

export function TradeDetailHead({ row, trade, tradeCount, history, totals, tf, onTf, soldAlongside, onShowAll, replay }: {
  readonly row: SymbolRow;
  readonly trade: JournalTrade | null;
  readonly tradeCount: number;
  readonly history: SymbolHistoryStatus;
  readonly totals: DetailTotals;
  readonly tf: JournalTf;
  readonly onTf: (tf: JournalTf) => void;
  readonly soldAlongside: number;
  readonly onShowAll: (() => void) | null;
  readonly replay: Pick<StudioReplay, "open" | "day" | "show">;
}) {
  const told = trade ?? (row.held ? (row.trades[0] ?? null) : null);
  const nxt = (trade === null ? row.trades : [trade]).some(({ venue }) => venue === "nxt");
  return (
    <div className="jrn-d-head">
      <div className="jrn-d-symbol">
        <SymbolMark code={row.code} name={row.name} />
        <div>
          <div className="jrn-d-title">
            <b className="page-section-title" data-testid="journal-detail-name" title={nxt ? `${row.code} NXT` : row.code} data-hover-tooltip="">{row.name}</b>
          </div>
          <p className="jrn-d-sentence" data-testid="journal-detail-when">
            {told === null ? `지금까지 ${tradeCount}번 매매` : timeline(told, soldAlongside)}
            {HISTORY_NOTE[history]}
          </p>
        </div>
      </div>
      <div className="jrn-d-head-right">
        {onShowAll !== null && <button type="button" className="jrn-txt-btn" data-testid="journal-show-all" onClick={onShowAll}>전체 보기</button>}
        <div className="jrn-d-pnl-pair" data-testid="journal-detail-pnl">
          {totals.basis !== null && <small className="jrn-mute">{totals.basis}</small>}
          <b className={toned(totals.net)}>{`${formatWon(totals.net)}원`}</b>
          <span className={toned(totals.retPct)}>{formatPct(totals.retPct)}</span>
        </div>
        <Segmented label="봉 주기" mode="pressed" size="sm" value={tf} options={JOURNAL_TFS.map(({ tf: value, label }) => ({ value, label }))} onChange={onTf} />
        {!replay.open && (
          <button type="button" className="btn" data-testid="journal-replay-open" disabled={replay.day === null} onClick={replay.show}>
            {replay.day === null ? "▶ 호가 복기" : `▶ ${dayShortLabel(replay.day)} 호가 복기`}
          </button>
        )}
      </div>
    </div>
  );
}
