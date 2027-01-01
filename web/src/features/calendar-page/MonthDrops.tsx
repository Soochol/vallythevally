import { type CSSProperties, type KeyboardEvent, type RefObject, useLayoutEffect, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { MarketCalendarEvent } from "../../api/generated/MarketCalendarEvent";
import { direction, formatPercent } from "../../lib/format";
import { dayNumber, eventKey, weekdayLabel } from "../market-page/calendar/calendarModel";
import { PlateScope, SlidingPlate } from "../overlay/PagePlate";
import { type CalendarChoice, cellNames, dateLabel, eventsOn, eventTitle, holidayOn, isChosen, layDrops, monthGrid, monthNumber, monthStart, WEEKDAYS } from "./calendarPageModel";

const CELL_SIDE_PADDING = 24;
const ARROW_STEP: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -WEEKDAYS.length, ArrowDown: WEEKDAYS.length };

interface Props {
  readonly gridRef: RefObject<HTMLDivElement | null>;
  readonly month: KstDate;
  readonly day: KstDate;
  readonly today: KstDate;
  readonly events: readonly MarketCalendarEvent[];
  readonly choice: CalendarChoice;
  readonly indexChanges: ReadonlyMap<KstDate, number>;
  onPick(day: KstDate): void;
}

function useCellWidth(grid: RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const box = grid.current;
    if (box === null) return;
    const measure = () => setWidth(Math.max(0, Math.floor(box.clientWidth / WEEKDAYS.length) - CELL_SIDE_PADDING));
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(box);
    return () => resized.disconnect();
  }, [grid]);
  return width;
}

export function MonthDrops({ gridRef, month, day: picked, today, events, choice, indexChanges, onPick }: Props) {
  const days = monthGrid(month);
  const width = useCellWidth(gridRef);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = ARROW_STEP[event.key];
    const next = step === undefined ? undefined : days[days.indexOf(picked) + step];
    if (next === undefined) return;
    event.preventDefault();
    gridRef.current?.querySelector<HTMLElement>(`[data-day="${next}"]`)?.focus();
    onPick(next);
  };
  return (
    <>
      <div className="cal-weekdays" aria-hidden="true">{WEEKDAYS.map((weekday) => <span key={weekday}>{weekday}</span>)}</div>
      <PlateScope value>
        <div ref={gridRef} role="group" aria-label={`${monthNumber(month)}월 날짜`} className="cal-month" onKeyDown={onKeyDown}>
          <SlidingPlate />
          {days.map((day) => {
            const onDay = eventsOn(events, day);
            const shown = onDay.filter((event) => isChosen(event, choice));
            const holiday = holidayOn(events, day);
            const change = indexChanges.get(day);
            const chosen = day === picked;
            const outside = monthStart(day) !== month;
            return (
              <button
                key={day}
                type="button"
                className="cal-cell"
                data-day={day}
                data-outside={outside || undefined}
                data-past={day < today || undefined}
                data-today={day === today || undefined}
                aria-pressed={chosen}
                aria-label={`${dateLabel(day)} ${weekdayLabel(day)}요일${day === today ? " 오늘" : ""}${holiday === null ? "" : ` ${holiday}`}, 일정 ${shown.length}건`}
                tabIndex={chosen ? undefined : -1}
                onClick={() => onPick(day)}
              >
                <span className="cal-cell-date">
                  <span>{outside ? dateLabel(day) : dayNumber(day)}{day === today && <span className="cal-cell-today">{outside ? " 오늘" : "일 오늘"}</span>}</span>
                  {holiday !== null && <small>{holiday}</small>}
                  {holiday === null && change !== undefined && <small data-direction={direction(change)}>코스피 {formatPercent(change)}</small>}
                </span>
                {cellNames(shown).map((event) => <span key={eventKey(event)} className="cal-cell-name" data-importance={event.importance}>{eventTitle(event)}</span>)}
                <span className="cal-drops">
                  {layDrops(onDay, choice, width).map(({ event, x, y, radius }, index) => (
                    <i
                      key={eventKey(event)}
                      className="cal-dot"
                      data-kind={event.kind}
                      data-drop-key={eventKey(event)}
                      style={{ "--i": index, transform: `translate(${x}px, ${y}px) scale(${chosen ? 0 : radius / 12})` } as CSSProperties}
                    />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </PlateScope>
    </>
  );
}
