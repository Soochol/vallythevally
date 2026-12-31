import { type RefObject, useMemo, useState } from "react";
import type { DayRange } from "../../../journal/realizedSales";
import { Popover } from "../../../ui/Popover";
import { PopoverFrame } from "../../overlay/PopoverFrame";
import { monthCells, monthRange, periodPresets, rangeText } from "./incomeModel";

interface Props {
  readonly anchor: RefObject<HTMLElement | null>;
  readonly picked: DayRange | null;
  readonly shown: DayRange;
  readonly first: string;
  readonly today: string;
  readonly pnlByDay: ReadonlyMap<string, number>;
  readonly onYear: (year: number) => void;
  readonly onPick: (range: DayRange) => void;
  readonly onClose: () => void;
}

const WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"] as const;
const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;
const ordered = (left: string, right: string): DayRange => (left <= right ? [left, right] : [right, left]);
const sameRange = (left: DayRange | null, right: DayRange): boolean => left !== null && left[0] === right[0] && left[1] === right[1];

function PnlDot({ pnl }: { readonly pnl: number | undefined }) {
  return pnl === undefined ? null : <i aria-hidden="true" className={pnl < 0 ? "jrn-bg-dn" : "jrn-bg-up"} />;
}

export function PeriodPicker({ anchor, picked, shown, first, today, pnlByDay, onYear, onPick, onClose }: Props) {
  const [year, setYear] = useState(() => Number(shown[1].slice(0, 4)));
  const [month, setMonth] = useState(() => Number(shown[1].slice(5, 7)));
  const [start, setStart] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const firstYear = Number(first.slice(0, 4));
  const years = Array.from({ length: Number(today.slice(0, 4)) - firstYear + 1 }, (_, index) => firstYear + index);
  const cells = monthCells(year, month, first, today);
  const marked = start === null ? (picked ?? shown) : ordered(start, over ?? start);
  const pnlByMonth = useMemo(() => {
    const months = new Map<string, number>();
    for (const [day, pnl] of pnlByDay) months.set(day.slice(0, 7), (months.get(day.slice(0, 7)) ?? 0) + pnl);
    return months;
  }, [pnlByDay]);
  const showYear = (next: number) => {
    const openMonths = MONTHS.filter((each) => monthOpen(next, each));
    setYear(next);
    setMonth((current) => (openMonths.includes(current as (typeof MONTHS)[number]) ? current : (openMonths.at(-1) ?? current)));
    onYear(next);
  };
  const monthOpen = (inYear: number, each: number): boolean => {
    const [from, to] = monthRange(inYear, each, first, today);
    return from <= to;
  };
  const press = (day: string) => {
    if (start === null) {
      setStart(day);
      setOver(null);
    } else onPick(ordered(start, day));
  };

  return (
    <Popover anchor={anchor} placement="top-center" role="dialog" aria-label="기간 고르기" className="jrn-period" data-context-menu="" onClose={onClose}>
      <PopoverFrame>
        <div className="jrn-period-presets" role="group" aria-label="최근 기간">
          {periodPresets(first, today).map(({ label, range }) => (
            <button key={label} type="button" aria-pressed={sameRange(picked, range)} onClick={() => onPick(range)}>
              {label}
            </button>
          ))}
        </div>
        <div>
          <div className="jrn-period-years" role="group" aria-label="연도">
            {years.map((each) => (
              <button key={each} type="button" aria-pressed={each === year} onClick={() => showYear(each)}>
                {each}
              </button>
            ))}
            <button type="button" className="jrn-period-whole" onClick={() => onPick(monthRange(year, month, first, today))}>
              {`${month}월 전체`}
            </button>
          </div>
          <div className="jrn-period-months" role="group" aria-label="월">
            {MONTHS.map((each) => {
              const name = `${year}-${String(each).padStart(2, "0")}`;
              const inside = start === null && name >= marked[0].slice(0, 7) && name <= marked[1].slice(0, 7);
              return (
                <button key={each} type="button" aria-label={`${year}년 ${each}월`} aria-pressed={each === month} data-inside={inside ? "" : undefined} disabled={!monthOpen(year, each)} onClick={() => setMonth(each)}>
                  {`${each}월`}
                  <PnlDot pnl={pnlByMonth.get(name)} />
                </button>
              );
            })}
          </div>
          <div className="jrn-period-days">
            {WEEKDAYS.map((weekday) => <small key={weekday}>{weekday}</small>)}
            {cells.map((cell, index) =>
              cell === null ? (
                <span key={`pad-${index}`} />
              ) : (
                <button
                  key={cell.day}
                  type="button"
                  aria-label={`${month}월 ${cell.date}일`}
                  disabled={cell.disabled}
                  data-day={cell.day}
                  data-mark={cell.day === marked[0] || cell.day === marked[1] ? "edge" : cell.day > marked[0] && cell.day < marked[1] ? "inside" : undefined}
                  onPointerEnter={() => setOver(cell.day)}
                  onFocus={() => setOver(cell.day)}
                  onClick={() => press(cell.day)}
                >
                  {cell.date}
                  <PnlDot pnl={pnlByDay.get(cell.day)} />
                </button>
              ),
            )}
          </div>
          <p aria-live="polite">{start === null ? "시작하는 날을 누르세요" : `${rangeText([start, start], today)}부터 · 끝나는 날을 누르세요`}</p>
        </div>
      </PopoverFrame>
    </Popover>
  );
}
