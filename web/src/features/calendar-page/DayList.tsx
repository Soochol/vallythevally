import type { CSSProperties } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { MarketCalendarEvent } from "../../api/generated/MarketCalendarEvent";
import { direction, formatPercent } from "../../lib/format";
import { eventKey, REGION_LABEL, timingLabel, weekdayLabel } from "../market-page/calendar/calendarModel";
import { type CalendarChoice, dateLabel, dayDistance, dayGroups, dropSize, eventsOn, eventTitle, holidayOn, isChosen } from "./calendarPageModel";

interface Props {
  readonly day: KstDate;
  readonly today: KstDate;
  readonly events: readonly MarketCalendarEvent[];
  readonly choice: CalendarChoice;
  readonly kospi: number | undefined;
  readonly kosdaq: number | undefined;
}

const Change = ({ name, value }: { readonly name: string; readonly value: number }) => <span>{name} <b data-direction={direction(value)}>{formatPercent(value)}</b></span>;

const sourceLine = (event: MarketCalendarEvent): string => [REGION_LABEL[event.region], event.source, ...(event.expected ? ["예상 날짜"] : [])].join(" · ");

export function DayList({ day, today, events, choice, kospi, kosdaq }: Props) {
  const holiday = holidayOn(events, day);
  const groups = dayGroups(eventsOn(events, day).filter((event) => isChosen(event, choice)), day, holiday !== null);
  let order = 0;
  return (
    <>
      <header className="cal-day-title">
        <h3 className="page-section-title">{dateLabel(day)}</h3>
        <span>{weekdayLabel(day)}요일 · {dayDistance(day, today)}</span>
        {holiday !== null && <p>국내 증시 {holiday}</p>}
        {holiday === null && kospi !== undefined && <p><Change name="코스피" value={kospi} />{kosdaq !== undefined && <Change name="코스닥" value={kosdaq} />}</p>}
      </header>
      {groups.length === 0 && <p className="cal-side-none">일정 없음</p>}
      {groups.map((group) => (
        <section key={group.name} className="cal-group" aria-label={group.name}>
          <h4>{group.name}</h4>
          <ul>
            {group.events.map((event) => (
              <li key={eventKey(event)} className="cal-row" data-importance={event.importance} style={{ "--i": order++ } as CSSProperties}>
                <time>{timingLabel(event, day)}</time>
                <span className="cal-row-dot"><i className="cal-dot" data-kind={event.kind} data-size={dropSize(event)} data-land-key={eventKey(event)} /></span>
                <span className="cal-row-text">
                  <b>{eventTitle(event)}</b>
                  <small>{sourceLine(event)}</small>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
