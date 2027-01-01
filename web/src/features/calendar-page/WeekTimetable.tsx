import { useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { MarketCalendarEvent } from "../../api/generated/MarketCalendarEvent";
import { dayListing, dayNumber, eventKey, timingLabel, weekdayLabel } from "../market-page/calendar/calendarModel";
import { dateLabel, dropSize, eventTitle, holidayOn, WEEK_SLOTS, weekTable } from "./calendarPageModel";

const EARNINGS_SHOWN = 4;

function SlotEvents({ events, day, label }: { readonly events: readonly MarketCalendarEvent[]; readonly day: KstDate; readonly label: string }) {
  const [open, setOpen] = useState(false);
  const { shown, over } = dayListing(events, EARNINGS_SHOWN, open, null);
  if (events.length === 0) return <div className="cal-slot" />;
  return (
    <div className="cal-slot" role="group" aria-label={label}>
      {shown.map((event) => (
        <div key={eventKey(event)} className="cal-item" data-importance={event.importance}>
          <span className="cal-row-dot"><i className="cal-dot" data-kind={event.kind} data-size={dropSize(event)} /></span>
          <span className="cal-row-text">
            <b>{eventTitle(event)}</b>
            <small>{timingLabel(event, day)}{event.expected && " · 예상 날짜"}</small>
          </span>
        </div>
      ))}
      {over > 0 && <button type="button" className="cal-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "실적 접기" : `실적 ${over}건 더 보기`}</button>}
    </div>
  );
}

interface Props {
  readonly days: readonly KstDate[];
  readonly today: KstDate;
  readonly allEvents: readonly MarketCalendarEvent[];
  readonly events: readonly MarketCalendarEvent[];
}

export function WeekTimetable({ days, today, allEvents, events }: Props) {
  const table = weekTable(events, days);
  const slotLabel = (day: KstDate, name: string) => `${dateLabel(day)} ${name}`;
  return (
    <div className="cal-week">
      <div className="cal-week-row" data-row="days">
        <span />
        {days.map((day) => {
          const holiday = holidayOn(allEvents, day);
          return (
            <h3 key={day} data-closed={holiday !== null || undefined} data-today={day === today || undefined}>
              <span>{dayNumber(day)}</span>
              <small>{[weekdayLabel(day), ...(day === today ? ["오늘"] : []), ...(holiday === null ? [] : ["휴장"])].join(" · ")}</small>
            </h3>
          );
        })}
      </div>
      <div className="cal-week-row" data-row="untimed">
        <span className="cal-week-name">종일 · 미정</span>
        {table.spans.map(({ event, from, to, lane }) => (
          <div key={eventKey(event)} className="cal-span" data-kind={event.kind} style={{ gridColumn: `${from + 2} / ${to + 3}`, gridRow: lane + 1 }}>{eventTitle(event)}</div>
        ))}
        {days.map((day, index) => <div key={day} className="cal-untimed" style={{ gridColumn: index + 2, gridRow: table.lanes + 1 }}><SlotEvents key={day} events={table.untimed[index]!} day={day} label={slotLabel(day, "종일 · 미정")} /></div>)}
      </div>
      {WEEK_SLOTS.map(({ id, name, hours }) => (
        <div key={id} className="cal-week-row" data-row={id}>
          <span className="cal-week-name">{name}<small>{hours}</small></span>
          {days.map((day, index) => <SlotEvents key={day} events={table.slots[id][index]!} day={day} label={slotLabel(day, name)} />)}
        </div>
      ))}
    </div>
  );
}
