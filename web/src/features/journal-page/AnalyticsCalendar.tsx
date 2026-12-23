import type { CSSProperties } from "react";
import { formatCompactWon, toneClass, type CalendarWeekRow } from "./journalEngine";
import type { JournalPeriod } from "./journalTypes";

const HEAT_FLOOR = 12;
const HEAT_SPAN = 40;

function heatStyle(pnl: number, widest: number): CSSProperties {
  return { "--jrn-heat": `${Math.round(HEAT_FLOOR + Math.sqrt(Math.abs(pnl) / Math.max(1, widest)) * HEAT_SPAN)}%` } as CSSProperties;
}

function heatClass(count: number, pnl: number): string {
  return count > 0 && pnl !== 0 ? ` jrn-cal-${toneClass(pnl)}` : "";
}

export interface CalendarMonthTotal {
  readonly ym: string;
  readonly firstDay: string;
  readonly pnl: number;
  readonly count: number;
}

export function AnalyticsMonthGrid({ months, showYear, onPick }: { readonly months: readonly CalendarMonthTotal[]; readonly showYear: boolean; readonly onPick: (firstDay: string) => void }) {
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
              className={`jrn-cal-c${heatClass(month.count, month.pnl)}`}
              style={heatStyle(month.pnl, widest)}
              onClick={() => onPick(month.firstDay)}
            >
              <div className="jrn-cal-top">
                <b>{showYear || monthNumber === 1 ? month.ym.replace("-", ".") : `${monthNumber}월`}</b>
                <span>{month.count > 0 ? `${month.count}건` : ""}</span>
              </div>
              <div className="jrn-cal-val">{month.count > 0 ? formatCompactWon(month.pnl) : "—"}</div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface DayGridProps {
  readonly weeks: readonly CalendarWeekRow[];
  readonly widest: number;
  readonly period: JournalPeriod;
  readonly firstDay: string;
  readonly onPick: (day: string) => void;
}

export function AnalyticsDayGrid({ weeks, widest, period, firstDay, onPick }: DayGridProps) {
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
                    className={`jrn-cal-c${cell.inRange ? "" : " jrn-cal-out"}${heatClass(cell.count, cell.pnl)}`}
                    style={heatStyle(cell.pnl, widest)}
                    aria-pressed={period.type === "day" && firstDay === cell.day}
                    onClick={() => onPick(cell.day)}
                  >
                    <div className="jrn-cal-top">
                      <b>{cell.dayNum}</b>
                      <span>{cell.count > 0 ? `${cell.count}건` : ""}</span>
                    </div>
                    <div className="jrn-cal-val">{cell.count > 0 ? formatCompactWon(cell.pnl) : ""}</div>
                  </button>
                );
              })}
              <div className="jrn-cal-c jrn-cal-wk">
                <div className="jrn-cal-top">
                  <span>{week.weekCount > 0 ? `${week.weekCount}건` : ""}</span>
                </div>
                <div className={`jrn-cal-val${week.weekCount > 0 && weekTone ? ` jrn-${weekTone}` : " jrn-mute"}`}>
                  {week.weekCount > 0 ? formatCompactWon(week.weekPnl) : "—"}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
