import { type ReactNode, useEffect, useRef } from "react";
import { dayShortLabel, formatHoldDuration, formatMinutes, formatPct, formatWon, resolveNote, toneClass, tradePnl, tradeRetPct } from "./journalEngine";
import { useJournalTags } from "./journalTags";
import type { JournalNote, JournalTrade } from "./journalTypes";

interface Props {
  readonly trades: readonly JournalTrade[];
  readonly notes: Record<string, JournalNote>;
  readonly afterCost: boolean;
  readonly opened: JournalTrade | null;
  readonly picked: JournalTrade | null;
  readonly onToggle: (trade: JournalTrade) => void;
  readonly onPoint: (trade: JournalTrade | null) => void;
  readonly children: ReactNode;
}

const toned = (value: number): string => (toneClass(value) === "" ? "" : `jrn-${toneClass(value)}`);

export function TradeRounds({ trades, notes, afterCost, opened, picked, onToggle, onPoint, children }: Props) {
  const { nameOf } = useJournalTags();
  const list = useRef<HTMLDivElement>(null);
  const openedRound = useRef<HTMLDivElement>(null);
  const pickedId = picked?.id ?? null;
  useEffect(() => {
    if (pickedId === null || list.current === null || openedRound.current === null) return;
    list.current.scrollTop = openedRound.current.offsetTop;
  }, [pickedId]);
  return (
    <div className="jrn-rounds-area">
      <h3>
        <span className="page-part-title">매매 내역</span>
      </h3>
      <div ref={list} className="jrn-rounds" data-testid="journal-rounds">
        {[...trades].reverse().map((trade) => {
          const { memo, tags } = resolveNote(trade, notes);
          const note = memo || tags.map((key) => `#${nameOf(key)}`).join(" ");
          const pnl = tradePnl(trade, afterCost);
          const retPct = tradeRetPct(trade, afterCost);
          const open = opened?.id === trade.id;
          const held = trade.held !== undefined;
          return (
            <div key={trade.id} ref={open ? openedRound : undefined} className="jrn-round" data-open={open ? "" : undefined}>
              <button
                type="button"
                className="jrn-round-row"
                data-testid="journal-round-row"
                aria-expanded={open}
                onClick={() => onToggle(trade)}
                onMouseEnter={() => onPoint(trade)}
                onMouseLeave={() => onPoint(null)}
              >
                <span>{`${dayShortLabel(trade.entryDay)} ${formatMinutes(trade.entryMin)}`}</span>
                <span>{`${formatWon(trade.avgBuy, false)} → ${held ? "보유 중" : formatWon(trade.avgSell, false)}`}</span>
                <span className="jrn-round-qty">{`${trade.qty.toLocaleString("ko-KR")}주`}</span>
                <span className="jrn-round-hold">{held ? "" : formatHoldDuration(trade)}</span>
                <b className={toned(pnl)}>{formatWon(pnl)}</b>
                <span className={toned(retPct)}>{formatPct(retPct)}</span>
                <span className="jrn-round-note" data-empty={note === "" ? "" : undefined}>{note === "" ? "메모 없음" : note}</span>
              </button>
              {open && <div className="jrn-round-body">{children}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
