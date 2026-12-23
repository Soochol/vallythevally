import { useMemo } from "react";
import type { BacktestMonth } from "../../api/generated/BacktestMonth";
import { direction, formatPercent } from "./compare";
import { ALL, heatOf, monthKey, monthOf, pickableMonths, type Focus } from "./curves";
import { TableHead } from "../ui/ColHead";
import { monthlyTitle } from "./report/headline";

function level(value: number): number {
  const size = Math.abs(value);
  if (size < 0.005) return 0;
  if (size < 0.02) return 1;
  if (size < 0.05) return 2;
  if (size < 0.1) return 3;
  return 4;
}

function HeatCell({ value, month, picked, onPick }: { value: number | null; month?: string; picked?: boolean; onPick?: (month: string) => void }) {
  if (value === null) return <td className="bt-month" data-empty="" />;
  const text = formatPercent(value);
  return (
    <td className="bt-month bt-num" data-dir={direction(value)} data-level={level(value)} data-value={value} data-month={month}>
      {month && onPick ? (
        <button type="button" aria-pressed={picked} aria-label={`${month} ${text}`} onClick={() => onPick(month)}>
          {text}
        </button>
      ) : (
        text
      )}
    </td>
  );
}

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

export function MonthlyHeatmap({ months, dates, focus, onFocus }: { months: BacktestMonth[]; dates: string[]; focus: Focus; onFocus: (focus: Focus) => void }) {
  const heat = useMemo(() => heatOf(months), [months]);
  const pickable = useMemo(() => pickableMonths(dates), [dates]);
  if (heat.rows.length === 0) return null;
  const chosen = monthOf(focus);
  const pick = (month: string) => onFocus(chosen === month ? ALL : { kind: "month", month });
  return (
    <section className="bt-section" aria-label="월별 수익률">
      <h2 className="bt-section-title">
        <span className="page-section-title">{monthlyTitle(months)}</span> <span className="bt-muted">칸을 누르면 곡선과 매매가 그 달로 좁혀집니다</span>
      </h2>
      <div className="bt-scroll">
        <table className="bt-months">
          <TableHead data-surface="page">
            <tr>
              <th scope="col">년</th>
              {MONTHS.map((m) => (
                <th key={m} scope="col">
                  {m}월
                </th>
              ))}
              <th scope="col">연간</th>
            </tr>
          </TableHead>
          <tbody>
            {heat.rows.map((row) => (
              <tr key={row.year} data-year={row.year}>
                <th scope="row" className="bt-num">
                  {row.year}
                </th>
                {row.cells.map((value, k) => {
                  const month = monthKey(row.year, k + 1);
                  return <HeatCell key={k} value={value} month={month} picked={chosen === month} onPick={pickable.has(month) ? pick : undefined} />;
                })}
                <HeatCell value={row.total} />
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr data-average="">
              <th scope="row">평균</th>
              {heat.averages.map((value, k) => (
                <HeatCell key={k} value={value} />
              ))}
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
