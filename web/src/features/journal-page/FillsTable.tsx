import { useEffect, useRef } from "react";
import { TableHead } from "../ui/ColHead";
import { dayShortLabel, formatWon } from "./journalEngine";
import type { KeyedFill } from "./journalFills";
import type { JournalFill, JournalTrade } from "./journalTypes";

interface Props {
  readonly fills: readonly KeyedFill[];
  readonly picked: JournalTrade | null;
  readonly pickedKey: string | null;
  readonly withAmount: boolean;
  readonly highlightKey: string | null;
  readonly onHighlight: (key: string | null) => void;
  readonly onPick: (fill: JournalFill) => void;
}

export function FillsTable({ fills, picked, pickedKey, withAmount, highlightKey, onHighlight, onPick }: Props) {
  const pickedRow = useRef<HTMLTableRowElement | null>(null);
  useEffect(() => {
    if (pickedKey !== null) pickedRow.current?.scrollIntoView?.({ block: "nearest" });
  }, [pickedKey]);
  const inPicked = (fill: JournalFill) => picked === null || picked.buys.includes(fill) || picked.sells.includes(fill);
  return (
    <div className="jrn-fills-area">
      <h3>
        <span className="page-part-title">체결 내역</span>
      </h3>
      <div className="jrn-fills" onMouseLeave={() => onHighlight(null)}>
        <table>
          <TableHead data-surface="page">
            <tr>
              <th>구분</th>
              <th>시각</th>
              <th>가격</th>
              <th>수량</th>
              {withAmount && <th>금액</th>}
            </tr>
          </TableHead>
          <tbody>
            {[...fills].reverse().map(({ key, fill }) => (
              <tr
                key={key}
                ref={key === pickedKey ? pickedRow : undefined}
                data-fill-highlighted={highlightKey === key || pickedKey === key ? "true" : undefined}
                data-other={inPicked(fill) ? undefined : ""}
                onMouseEnter={() => onHighlight(key)}
                onClick={() => onPick(fill)}
              >
                <td>
                  <span className={fill.side === "sell" ? "jrn-dn" : "jrn-up"}>{fill.side === "sell" ? "매도" : "매수"}</span>
                </td>
                <td>
                  <button type="button" className="jrn-fill-at">{`${dayShortLabel(fill.day)} ${fill.timeLabel}`}</button>
                </td>
                <td>{formatWon(fill.price, false)}</td>
                <td>{fill.qty.toLocaleString("ko-KR")}</td>
                {withAmount && <td className="jrn-mute">{formatWon(fill.price * fill.qty, false)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
