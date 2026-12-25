import type { CSSProperties } from "react";
import { formatCompactWon, toneClass, type CalendarWeekRow } from "./journalEngine";
import type { JournalPeriod } from "./journalTypes";

const HEAT_FLOOR = 12;
const HEAT_SPAN = 40;

function heatStyle(pnl: number, widest: number): CSSProperties {
  return { "--jrn-heat": `${Math.round(HEAT_FLOOR + Math.sqrt(Math.abs(pnl) / Math.max(1, widest)) * HEAT_SPAN)}%` } as CSSProperties;
}

function heatClass(sold: boolean, pnl: number): string {
  return sold && pnl !== 0 ? ` jrn-cal-${toneClass(pnl)}` : "";
}

export interface CalendarMonthTotal {
  readonly ym: string;
  readonly firstDay: string;
  readonly pnl: number;
  readonly count: number;
  readonly sold: boolean;
}

export function AnalyticsMonthGrid({ months, showYear, counting, onPick }: { readonly counting: boolean; readonly months: readonly CalendarMonthTotal[]; readonly showYear: boolean; readonly onPick: (firstDay: string) => void }) {
  const widest = Math.max(1, ...months.map((month) => Math.abs(month.pnl)));
  return (
    <div className="jrn-cal jrn-cal-m">
      <div className="jrn-cal-grid jrn-cal-months">
        {months.map((month) => {
          const monthNumber = Number(month.ym.slice(5));
          return (
            <button
              key={month.ym}
              type="button"
              className={`jrn-cal-c${heatClass(month.sold, month.pnl)}`}
              style={heatStyle(month.pnl, widest)}
              onClick={() => onPick(month.firstDay)}
            >
              <div className="jrn-cal-top">
                <b>{showYear || monthNumber === 1 ? month.ym.replace("-", ".") : `${monthNumber}월`}</b>
                <span>{!counting && month.count > 0 ? `${month.count}건` : ""}</span>
              </div>
              <div className="jrn-cal-val">{month.sold ? formatCompactWon(month.pnl) : "—"}</div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface DayGridProps {
  readonly counting: boolean;
  readonly weeks: readonly CalendarWeekRow[];
  readonly widest: number;
  readonly period: JournalPeriod;
  readonly firstDay: string;
  readonly onPick: (day: string) => void;
}

export function AnalyticsDayGrid({ counting, weeks, widest, period, firstDay, onPick }: DayGridProps) {
  return (
    <div className="jrn-cal jrn-cal-daily">
      <div className="jrn-cal-dow">
        {["월", "화", "수", "목", "금", "주간"].map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>
      <div className="jrn-cal-grid jrn-cal-has-wk" style={{ gridTemplateRows: `repeat(${Math.max(1, weeks.length)}, minmax(0, 1fr))` }}>
        {weeks.map((week, index) => {
          const weekTone = toneClass(week.weekPnl);
          return (
            <div key={index} className="jrn-cal-week-row">
              {week.cells.map((cell, column) => {
                if (cell === null) return <span key={column} className="jrn-cal-c jrn-cal-empty" />;
                return (
                  <button
                    key={cell.day}
                    type="button"
                    data-testid={`analytics-cal-day-${cell.day}`}
                    className={`jrn-cal-c${cell.inRange ? "" : " jrn-cal-out"}${heatClass(cell.sold, cell.pnl)}`}
                    style={heatStyle(cell.pnl, widest)}
                    aria-pressed={period.type === "day" && firstDay === cell.day}
                    onClick={() => onPick(cell.day)}
                  >
                    <div className="jrn-cal-top">
                      <b>{cell.dayNum}</b>
                      <span>{!counting && cell.count > 0 ? `${cell.count}건` : ""}</span>
                    </div>
                    <div className="jrn-cal-val">{cell.sold ? formatCompactWon(cell.pnl) : ""}</div>
                  </button>
                );
              })}
              <div className="jrn-cal-c jrn-cal-wk">
                <div className="jrn-cal-top">
                  <span>{!counting && week.weekCount > 0 ? `${week.weekCount}건` : ""}</span>
                </div>
                <div className={`jrn-cal-val${week.weekSold && weekTone ? ` jrn-${weekTone}` : " jrn-mute"}`}>
                  {week.weekSold ? formatCompactWon(week.weekPnl) : "—"}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
