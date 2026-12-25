import { TableHead } from "../ui/ColHead";
import { formatPct, formatWon, toneClass } from "./journalEngine";
import type { JournalSummary, SymbolTableRow } from "./journalTypes";
import { SignedBar } from "./SignedBar";

interface Props {
  readonly rows: readonly SymbolTableRow[];
  readonly summary: JournalSummary;
  readonly counting: boolean;
  readonly afterCost: boolean;
  readonly onPick: (code: string) => void;
}

export function AnalyticsSymbolTable({ rows, summary, counting, afterCost, onPick }: Props) {
  const widest = Math.max(1, ...rows.map((row) => Math.abs(row.summary.net)));
  const netTone = toneClass(summary.net);
  const retTone = toneClass(summary.retPct);
  return (
    <div className="jrn-tbl">
                    <table>
                      <TableHead data-surface="page">
                        <tr>
                          <th>종목</th>
                          <th>거래</th>
                          <th>승률</th>
                          <th className="jrn-tbl-bar">손익 비교</th>
                          <th>매입</th>
                          <th>매도</th>
                          <th>수수료·세금</th>
                          <th>순손익</th>
                          <th>수익률</th>
                          <th />
                        </tr>
                      </TableHead>
                      <tbody>
                        {rows.map((row) => {
                          const pTone = toneClass(row.summary.net);
                          const rTone = toneClass(row.summary.retPct);
                          return (
                            <tr
                              key={row.code}
                              tabIndex={0}
                              data-testid={`analytics-table-row-${row.code}`}
                              onClick={() => onPick(row.code)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") onPick(row.code);
                              }}
                            >
                              <td>{row.name}</td>
                              <td>{counting ? "—" : `${row.summary.count}건`}</td>
                              <td className="jrn-sub">{!counting && row.summary.count > 0 ? `${row.summary.winRate.toFixed(0)}%` : "—"}</td>
                              <td className="jrn-tbl-bar"><SignedBar value={row.summary.net} widest={widest} /></td>
                              <td className="jrn-sub">{formatWon(row.summary.buyAmt, false)}</td>
                              <td className="jrn-sub">{formatWon(row.summary.sellAmt, false)}</td>
                              <td className="jrn-sub">{afterCost ? formatWon(row.summary.cost, false) : "제외"}</td>
                              <td className={pTone ? `jrn-${pTone}` : ""}><b>{formatWon(row.summary.net)}</b></td>
                              <td className={rTone ? `jrn-${rTone}` : ""}>{formatPct(row.summary.retPct)}</td>
                              <td>
                                <span className="jrn-row-jump">복기 ↗</span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr>
                          <td>합계</td>
                          <td>{counting ? "—" : `${summary.count}건`}</td>
                          <td className="jrn-sub">{!counting && summary.count > 0 ? `${summary.winRate.toFixed(0)}%` : "—"}</td>
                          <td className="jrn-tbl-bar" />
                          <td className="jrn-sub">{formatWon(summary.buyAmt, false)}</td>
                          <td className="jrn-sub">{formatWon(summary.sellAmt, false)}</td>
                          <td className="jrn-sub">{afterCost ? formatWon(summary.cost, false) : "제외"}</td>
                          <td className={netTone ? `jrn-${netTone}` : ""}><b>{formatWon(summary.net)}</b></td>
                          <td className={retTone ? `jrn-${retTone}` : ""}>{formatPct(summary.retPct)}</td>
                          <td />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
  );
}
