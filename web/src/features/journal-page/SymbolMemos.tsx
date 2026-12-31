import { dayShortLabel, formatWon, resolveNote, toneClass, tradePnl } from "./journalEngine";
import type { JournalNote, JournalTrade } from "./journalTypes";

interface Props {
  readonly trades: readonly JournalTrade[];
  readonly notes: Record<string, JournalNote>;
  readonly afterCost: boolean;
  readonly onPick: (trade: JournalTrade) => void;
}

const daysOf = ({ entryDay, exitDay }: JournalTrade): string =>
  entryDay === exitDay ? dayShortLabel(entryDay) : `${dayShortLabel(entryDay)} → ${dayShortLabel(exitDay)}`;

export function SymbolMemos({ trades, notes, afterCost, onPick }: Props) {
  return (
    <div className="jrn-memo-area">
      <h3>
        <span className="page-part-title">메모</span>
      </h3>
      <div className="jrn-symbol-memos" data-testid="journal-symbol-memos">
        {[...trades].reverse().map((trade) => {
          const { memo, tags } = resolveNote(trade, notes);
          const text = memo || tags.map((tag) => `#${tag}`).join(" ");
          const pnl = tradePnl(trade, afterCost);
          return (
            <button key={trade.id} type="button" className="jrn-symbol-memo" onClick={() => onPick(trade)}>
              <b>{daysOf(trade)}</b>
              <span className={text === "" ? "jrn-mute" : undefined}>{text === "" ? "메모 작성" : text}</span>
              <span className={toneClass(pnl) === "" ? undefined : `jrn-${toneClass(pnl)}`}>{formatWon(pnl)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
