import { TableHead } from "../ui/ColHead";
import { dayShortLabel, formatWon } from "./journalEngine";
import { keyedFills } from "./journalFills";
import type { JournalTrade } from "./journalTypes";

interface Props {
  readonly trades: readonly JournalTrade[];
  readonly grouped: boolean;
  readonly day: string;
  readonly afterCost: boolean;
  readonly highlightKey: string | null;
  readonly onHighlight: (key: string | null) => void;
}

export function FillsTable({ trades, grouped, day, afterCost, highlightKey, onHighlight }: Props) {
  const buys = trades.reduce((sum, t) => sum + t.buys.length, 0);
  const sells = trades.reduce((sum, t) => sum + t.sells.length, 0);
  const cost = trades.reduce((sum, t) => sum + t.cost, 0);
  return (
    <div>
      <h3>
        <span className="page-part-title">체결 내역</span>
        <span className="jrn-mute">{`매수 ${buys} · 매도 ${sells}${afterCost ? ` · 비용 ${formatWon(cost, false)}원` : ""}`}</span>
      </h3>
      <div className="jrn-fills" onMouseLeave={() => onHighlight(null)}>
        <table>
          <TableHead data-surface="page">
            <tr>
              <th>구분</th>
              <th>시각</th>
              <th>수량</th>
              <th>단가</th>
              <th>금액</th>
            </tr>
          </TableHead>
          <tbody>
            {keyedFills(trades).map(({ key, fill, seq, multi, rtIdx }) => (
              <tr
                key={`${rtIdx}-${fill.side}-${fill.orderNo}-${seq}`}
                data-fill-highlighted={highlightKey === key ? "true" : undefined}
                onMouseEnter={() => onHighlight(key)}
              >
                <td>
                  <span className={fill.side === "sell" ? "jrn-dn" : "jrn-up"}>
                    {`${grouped ? `${rtIdx}회 ` : ""}${fill.side === "sell" ? "▼ 매도" : "▲ 매수"}${multi ? seq : ""}`}
                  </span>
                </td>
                <td className="jrn-mute">{fill.day !== day ? `${dayShortLabel(fill.day)} ${fill.timeLabel}` : fill.timeLabel}</td>
                <td>{fill.qty.toLocaleString("ko-KR")}</td>
                <td>{formatWon(fill.price, false)}</td>
                <td className="jrn-mute">{formatWon(fill.price * fill.qty, false)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
