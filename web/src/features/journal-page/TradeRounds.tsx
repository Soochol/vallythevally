import { type ReactNode, useEffect, useRef } from "react";
import { dayShortLabel, formatHoldDuration, formatMinutes, formatPct, formatWon, resolveNote, toneClass, tradePnl, tradeRetPct } from "./journalEngine";
import { useJournalTags } from "./journalTags";
import type { DayRange } from "../../journal/realizedSales";
import type { JournalNote, JournalTrade } from "./journalTypes";
import { BrokenDot } from "./rules/BrokenDot";
import type { Judgements } from "./rules/ruleJudgement";
import type { SymbolName } from "./rules/ruleText";

interface Props {
  readonly trades: readonly JournalTrade[];
  readonly notes: Record<string, JournalNote>;
  readonly afterCost: boolean;
  readonly range: DayRange;
  readonly judged: Judgements;
  readonly symbolName: SymbolName;
  readonly opened: JournalTrade | null;
  readonly picked: JournalTrade | null;
  readonly onToggle: (trade: JournalTrade) => void;
  readonly onPoint: (trade: JournalTrade | null) => void;
  readonly children: ReactNode;
}

const toned = (value: number): string => (toneClass(value) === "" ? "" : `jrn-${toneClass(value)}`);

export function TradeRounds({ trades, notes, afterCost, range, judged, symbolName, opened, picked, onToggle, onPoint, children }: Props) {
  const { nameOf } = useJournalTags();
  const list = useRef<HTMLDivElement>(null);
  const openedRound = useRef<HTMLDivElement>(null);
  const insideRound = useRef<HTMLDivElement>(null);
  const pickedId = picked?.id ?? null;
  useEffect(() => {
    if (pickedId === null || list.current === null || openedRound.current === null) return;
    list.current.scrollTop = openedRound.current.offsetTop;
  }, [pickedId]);
  const newestFirst = [...trades].reverse();
  const isOutside = ({ exitDay }: JournalTrade) => exitDay < range[0] || exitDay > range[1];
  const firstInside = newestFirst.findIndex((trade) => !isOutside(trade));
  const firstInsideId = newestFirst[firstInside]?.id ?? null;
  const pickedNow = useRef(pickedId);
  pickedNow.current = pickedId;
  useEffect(() => {
    if (firstInsideId === null || pickedNow.current !== null || list.current === null || insideRound.current === null) return;
    list.current.scrollTop = insideRound.current.offsetTop;
  }, [firstInsideId, firstInside]);
  return (
    <div className="jrn-rounds-area">
      <h3>
        <span className="page-part-title">매매 내역</span>
      </h3>
      <div ref={list} className="jrn-rounds" data-testid="journal-rounds">
        {newestFirst.map((trade, index) => {
          const { memo, tags } = resolveNote(trade, notes);
          const note = memo || tags.map((key) => `#${nameOf(key)}`).join(" ");
          const pnl = tradePnl(trade, afterCost);
          const retPct = tradeRetPct(trade, afterCost);
          const open = opened?.id === trade.id;
          const held = trade.held !== undefined;
          const outside = isOutside(trade);
          const before = newestFirst[index - 1];
          const edge = before !== undefined && isOutside(before) !== outside;
          return (
            <div key={trade.id} ref={(node) => {
                if (open) openedRound.current = node;
                if (index === firstInside) insideRound.current = node;
              }} className="jrn-round" data-open={open ? "" : undefined} data-outside={outside ? "" : undefined} data-edge={edge ? "" : undefined}>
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
                <span className="jrn-round-note" data-empty={note === "" ? "" : undefined}><BrokenDot trades={[trade]} judged={judged} symbolName={symbolName} />{note === "" ? "메모 없음" : note}</span>
              </button>
              {open && <div className="jrn-round-body">{children}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
