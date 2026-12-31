import { useState } from "react";
import { TableHead } from "../../ui/ColHead";
import { dayShortLabel, formatMinutes, formatWon, tradePnl } from "../journalEngine";
import type { JournalTrade } from "../journalTypes";
import { pnlTone } from "../pnlTone";
import type { SimulatedTrade } from "./ruleEngine";
import { outcomeText } from "./ruleText";

const SHOWN_FIRST = 4;

interface Props {
  readonly results: readonly SimulatedTrade[];
  readonly afterCost: boolean;
  readonly hoveredId: string | null;
  readonly onHover: (tradeId: string | null) => void;
  readonly onOpen: (trade: JournalTrade) => void;
}

export function ChangedTrades({ results, afterCost, hoveredId, onHover, onOpen }: Props) {
  const [whole, setWhole] = useState(false);
  const changed = results
    .filter((result) => result.changed)
    .map((result) => ({ result, actual: tradePnl(result.trade, afterCost), difference: result.pnl - tradePnl(result.trade, afterCost) }))
    .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference));
  if (changed.length === 0) return <p className="jrn-income-none">달라지는 매매가 없습니다</p>;
  return (
    <>
      <table className="jrn-changed" data-testid="journal-rule-changed" onPointerLeave={() => onHover(null)}>
        <TableHead data-surface="page">
          <tr>
            <th scope="col">{`달라진 매매 ${changed.length}건`}</th>
            <th scope="col">산 때</th>
            <th scope="col">규칙대로면</th>
            <th scope="col" data-align="end">실제</th>
            <th scope="col" data-align="end">규칙</th>
            <th scope="col" data-align="end">차이</th>
          </tr>
        </TableHead>
        <tbody>
          {changed.slice(0, whole ? undefined : SHOWN_FIRST).map(({ result, actual, difference }) => {
            const { trade, pnl } = result;
            return (
              <tr key={trade.id} data-on={trade.id === hoveredId ? "" : undefined} onPointerEnter={() => onHover(trade.id)} onClick={() => onOpen(trade)}>
                <th scope="row">
                  <button type="button" aria-label={`${trade.name} 매매 열기`} onFocus={() => onHover(trade.id)} onBlur={() => onHover(null)}>{trade.name}</button>
                </th>
                <td>{`${dayShortLabel(trade.entryDay)} ${formatMinutes(trade.entryMin)}`}</td>
                <td>{outcomeText(result)}</td>
                <td className={pnlTone(actual)}>{formatWon(actual)}</td>
                <td className={pnlTone(pnl)}>{formatWon(pnl)}</td>
                <td className={pnlTone(difference)}>{formatWon(difference)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {changed.length > SHOWN_FIRST && (
        <button type="button" className="jrn-rule-more" aria-expanded={whole} onClick={() => setWhole(!whole)}>
          {whole ? "접기" : `나머지 ${changed.length - SHOWN_FIRST}건 보기`}
        </button>
      )}
    </>
  );
}
