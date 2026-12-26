import { useRef, useState } from "react";
import type { KstDate } from "../../../api/generated/KstDate";
import type { MarketCalendarEvent } from "../../../api/generated/MarketCalendarEvent";
import type { UnixSeconds } from "../../../api/generated/UnixSeconds";
import { useMarketCalendar } from "../../../api/marketCalendar";
import { useServerMinute } from "../../../api/serverClock";
import { kstIsoDate } from "../../../lib/kst";
import { ErrorState, Skeleton } from "../../overlay/State";
import { Segmented } from "../../ui/Segmented";
import { MarketSection } from "../MarketSection";
import { sectionOf } from "../marketSections";
import {
  CALENDAR_FILTERS,
  type CalendarFilter,
  dayListing,
  dayNumber,
  detailDate,
  eventKey,
  eventsByDay,
  fiveDays,
  headlineOf,
  isPast,
  monthCellLabel,
  monthDays,
  nextEvent,
  REGION_LABEL,
  timingLabel,
  untilLabel,
  weekdayLabel,
} from "./calendarModel";
import "./calendar.css";

const SECTION = sectionOf("calendar");

type CalendarSpan = "days" | "month";

const EARNINGS_SHOWN: Readonly<Record<CalendarSpan, number>> = { days: 5, month: 3 };

const SPANS = [
  { value: "days", label: "다섯 날" },
  { value: "month", label: "한 달" },
] as const satisfies readonly { value: CalendarSpan; label: string }[];

interface ViewProps {
  readonly events: readonly MarketCalendarEvent[];
  readonly filter: CalendarFilter;
  readonly today: KstDate;
  readonly now: UnixSeconds;
  readonly next: MarketCalendarEvent | null;
  readonly selected: MarketCalendarEvent | null;
  readonly expanded: ReadonlySet<KstDate>;
  onSelect(event: MarketCalendarEvent): void;
  onToggle(day: KstDate): void;
}

const KindDot = ({ event }: { readonly event: MarketCalendarEvent }) => <i className="cal-dot" data-kind={event.kind} aria-hidden="true" />;

const Expected = ({ event }: { readonly event: MarketCalendarEvent }) => (event.expected ? <small className="cal-expected">예상</small> : null);

function MoreEarnings({ over, expanded, onClick }: { readonly over: number; readonly expanded: boolean; onClick(): void }) {
  if (over === 0) return null;
  return (
    <button type="button" className="cal-more" aria-expanded={expanded} onClick={onClick}>
      {expanded ? "실적 접기" : `실적 ${over}건 더 보기`}
    </button>
  );
}

function DayColumns({ events, filter, today, now, next, selected, expanded, onSelect, onToggle }: ViewProps) {
  const days = fiveDays(today);
  const byDay = eventsByDay(events, days, filter);
  return (
    <div className="cal-days">
      {days.map((day) => {
        const open = expanded.has(day);
        const { shown, over } = dayListing(byDay.get(day)!, EARNINGS_SHOWN.days, open, next);
        return (
          <section key={day} className="cal-day" data-today={day === today || undefined} aria-label={`${dayNumber(day)}일 ${weekdayLabel(day)}요일 일정`}>
            <h3 className="cal-day-date">
              <strong>{day === today ? "오늘" : dayNumber(day)}</strong>
              {day === today ? `${dayNumber(day)}일 ${weekdayLabel(day)}` : weekdayLabel(day)}
            </h3>
            {shown.length === 0 && <p className="cal-none">일정 없음</p>}
            {shown.map((event) => {
              const isNext = event === next;
              const until = isNext ? untilLabel(event, now) : null;
              return (
                <button
                  key={eventKey(event)}
                  type="button"
                  className="cal-event"
                  data-importance={event.importance}
                  data-past={isPast(event, now) || undefined}
                  data-next={isNext || undefined}
                  aria-pressed={event === selected}
                  onClick={() => onSelect(event)}
                >
                  <span className="cal-event-when">
                    <KindDot event={event} />
                    {timingLabel(event, day)} · {REGION_LABEL[event.region]}
                    {until !== null && <span className="cal-until">{until}</span>}
                  </span>
                  <span className="cal-event-name">{event.name}<Expected event={event} /></span>
                </button>
              );
            })}
            <MoreEarnings over={over} expanded={open} onClick={() => onToggle(day)} />
          </section>
        );
      })}
    </div>
  );
}

const MONTH_WEEKDAYS = ["월", "화", "수", "목", "금"] as const;

function MonthGrid({ events, filter, today, now, next, selected, expanded, onSelect, onToggle }: ViewProps) {
  const days = monthDays(today);
  const byDay = eventsByDay(events, days, filter);
  return (
    <div className="cal-month">
      {MONTH_WEEKDAYS.map((weekday) => <span key={weekday} className="cal-weekday" aria-hidden="true">{weekday}</span>)}
      {days.map((day, index) => {
        const open = expanded.has(day);
        const { shown, over } = dayListing(byDay.get(day)!, EARNINGS_SHOWN.month, open, next);
        return (
          <section key={day} className="cal-cell" data-today={day === today || undefined} aria-label={`${monthCellLabel(day, undefined)} ${weekdayLabel(day)}요일 일정`}>
            <h3 className="cal-cell-date"><span>{monthCellLabel(day, days[index - 1])}</span></h3>
            {shown.map((event) => (
              <button
                key={eventKey(event)}
                type="button"
                className="cal-cell-event"
                data-importance={event.importance}
                data-past={isPast(event, now) || undefined}
                aria-pressed={event === selected}
                title={`${timingLabel(event, day)} ${REGION_LABEL[event.region]} ${event.name}${event.expected ? " 예상" : ""}`}
                onClick={() => onSelect(event)}
              >
                <KindDot event={event} />
                <span>{event.region === "korea" ? event.name : `${REGION_LABEL[event.region]} ${event.name}`}</span>
                {event.expected && <span className="sr-only"> 예상</span>}
              </button>
            ))}
            <MoreEarnings over={over} expanded={open} onClick={() => onToggle(day)} />
          </section>
        );
      })}
    </div>
  );
}

function EventDetail({ event }: { readonly event: MarketCalendarEvent }) {
  return (
    <p className="cal-detail" aria-live="polite">
      <b>{REGION_LABEL[event.region]} {event.name}</b>
      <span>{detailDate(event)}</span>
      <span>{event.expected ? "예상 날짜" : "확정"} · {event.source}</span>
    </p>
  );
}

export function CalendarSection() {
  const query = useMarketCalendar();
  const now = useServerMinute();
  const [filter, setFilter] = useState<CalendarFilter>("all");
  const [span, setSpan] = useState<CalendarSpan>("days");
  const [picked, setPicked] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [tallestSeen, setTallestSeen] = useState(0);
  const keepHeight = () => setTallestSeen((height) => Math.max(height, bodyRef.current?.offsetHeight ?? 0));
  const [expanded, setExpanded] = useState<ReadonlySet<KstDate>>(new Set<KstDate>());

  const snapshot = query.data;
  if (snapshot !== undefined && snapshot.events.length === 0) return null;

  const today = kstIsoDate(now);
  const events = snapshot?.events ?? [];
  const next = nextEvent(events, fiveDays(today), now);
  const selected = events.find((event) => eventKey(event) === picked) ?? next;
  const View = span === "days" ? DayColumns : MonthGrid;
  const toggle = (day: KstDate) =>
    setExpanded((days) => {
      const toggled = new Set(days);
      if (!toggled.delete(day)) toggled.add(day);
      return toggled;
    });
  const actions = (
    <>
      <Segmented<CalendarFilter> label="일정 종류" mode="pressed" size="sm" value={filter} options={CALENDAR_FILTERS} onChange={(next) => { keepHeight(); setFilter(next); }} />
      <Segmented<CalendarSpan> label="일정 기간" mode="pressed" size="sm" value={span} options={SPANS} onChange={(next) => { keepHeight(); setSpan(next); }} />
    </>
  );
  return (
    <MarketSection section={SECTION} headline={next === null ? null : headlineOf(next, now)} actions={snapshot === undefined ? undefined : actions}>
      {snapshot === undefined ? (
        query.isError ? <ErrorState message="일정을 불러오지 못했습니다" retry={() => void query.refetch()} /> : <Skeleton label="일정을 불러오는 중" shape="card" minHeight={260} />
      ) : (
        <div ref={bodyRef} className="cal-body" style={{ minHeight: tallestSeen }}>
          <View events={events} filter={filter} today={today} now={now} next={next} selected={selected} expanded={expanded} onSelect={(event) => setPicked(eventKey(event))} onToggle={toggle} />
          {selected !== null && <EventDetail event={selected} />}
        </div>
      )}
    </MarketSection>
  );
}
