import { TableHead } from "../ui/ColHead";
import { dayShortLabel, formatWon } from "./journalEngine";
import { keyedFills } from "./journalFills";
import type { JournalFill, JournalTrade } from "./journalTypes";

interface Props {
  readonly trades: readonly JournalTrade[];
  readonly grouped: boolean;
  readonly day: string;
  readonly withAmount: boolean;
  readonly highlightKey: string | null;
  readonly onHighlight: (key: string | null) => void;
  readonly onPick: (fill: JournalFill) => void;
}

export function FillsTable({ trades, grouped, day, withAmount, highlightKey, onHighlight, onPick }: Props) {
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
            {keyedFills(trades).map(({ key, fill, seq, multi, rtIdx }) => (
              <tr
                key={`${rtIdx}-${fill.side}-${fill.orderNo}-${seq}`}
                data-fill-highlighted={highlightKey === key ? "true" : undefined}
                onMouseEnter={() => onHighlight(key)}
                onClick={() => onPick(fill)}
              >
                <td>
                  <span className={fill.side === "sell" ? "jrn-dn" : "jrn-up"}>
                    {`${grouped ? `${rtIdx}회 ` : ""}${fill.side === "sell" ? "▼ 매도" : "▲ 매수"}${multi ? seq : ""}`}
                  </span>
                </td>
                <td>
                  <button type="button" className="jrn-fill-at" title="이 시각으로 이동" data-hover-tooltip="">
                    {fill.day !== day ? `${dayShortLabel(fill.day)} ${fill.timeLabel}` : fill.timeLabel}
                  </button>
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
