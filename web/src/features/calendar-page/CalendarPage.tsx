import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Bar } from "../../api/generated/Bar";
import type { KstDate } from "../../api/generated/KstDate";
import type { MarketCalendarEvent } from "../../api/generated/MarketCalendarEvent";
import { useMarketCalendar } from "../../api/marketCalendar";
import { useServerMinute } from "../../api/serverClock";
import { addKstDays, kstIsoDate } from "../../lib/kst";
import { shiftCalendarMonths } from "../../lib/kstDate";
import { useMarketIndexBars } from "../../session/marketOverview";
import { ChevronLeftIcon, ChevronRightIcon } from "../../ui/icons";
import { CALENDAR_FILTERS, type CalendarFilter, dayNumber, headlineOf, nextWeekday, untilLabel, weekdayColumn } from "../market-page/calendar/calendarModel";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { labelOfPage } from "../page-rail/pages";
import { PageFloat } from "../pages/PageDrop";
import { PageFrame } from "../pages/PageFrame";
import { Segmented } from "../ui/Segmented";
import { type CalendarChoice, calendarRange, dateLabel, firstDayOfMonth, isChosen, mondayOf, monthGrid, monthNumber, monthStart, nextImportant, weekDays, yearOf } from "./calendarPageModel";
import { DayList } from "./DayList";
import { MonthDrops } from "./MonthDrops";
import { type DropRects, dropRectsIn, pourDrops } from "./pourDrops";
import { WeekTimetable } from "./WeekTimetable";
import "../market-page/calendar/calendar.css";
import "./calendarPage.css";

type CalendarView = "month" | "week";

const VIEWS = [
  { value: "month", label: "달" },
  { value: "week", label: "주" },
] as const satisfies readonly { value: CalendarView; label: string }[];

const KINDS = CALENDAR_FILTERS.map(({ value, label }) => ({
  value,
  label: value === "all" ? label : <><i className="cal-dot" data-kind={value} aria-hidden="true" />{label}</>,
}));

function changesByDay(bars: readonly Bar[] | undefined): ReadonlyMap<KstDate, number> {
  const changes = new Map<KstDate, number>();
  bars?.forEach((bar, index) => {
    const before = bars[index - 1];
    if (before !== undefined) changes.set(kstIsoDate(bar.t), (bar.c / before.c - 1) * 100);
  });
  return changes;
}

const useIndexChanges = (market: "kospi" | "kosdaq") => {
  const bars = useMarketIndexBars(market, "D", { enabled: true }).data?.bars;
  return useMemo(() => changesByDay(bars), [bars]);
};

interface Place {
  readonly day: KstDate;
  readonly month: KstDate;
}

const placeAt = (day: KstDate): Place => ({ day, month: monthStart(day) });

function CalendarBody({ events }: { readonly events: readonly MarketCalendarEvent[] }) {
  const now = useServerMinute();
  const today = kstIsoDate(now);
  const next = nextImportant(events, now);
  const [view, setView] = useState<CalendarView>("month");
  const [choice, setChoice] = useState<CalendarChoice>({ kind: "all", importantOnly: false });
  const [place, setPlace] = useState<Place>(() => placeAt(next === null ? nextWeekday(today) : weekdayColumn(next.day)));
  const kospi = useIndexChanges("kospi");
  const kosdaq = useIndexChanges("kosdaq");

  const gridRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pourRef = useRef<HTMLDivElement>(null);
  const leaving = useRef<DropRects | null>(null);
  useLayoutEffect(() => {
    const from = leaving.current;
    leaving.current = null;
    if (from === null || listRef.current === null || pourRef.current === null) return;
    return pourDrops(from, listRef.current, pourRef.current);
  }, [place.day]);

  const pick = (day: KstDate) => {
    if (day === place.day) return;
    const cell = gridRef.current?.querySelector<HTMLElement>(`[data-day="${day}"]`);
    leaving.current = cell ? dropRectsIn(cell) : null;
    setPlace({ day, month: monthGrid(place.month).includes(day) ? place.month : monthStart(day) });
  };
  const changeView = (wanted: CalendarView) => {
    setView(wanted);
    setPlace(placeAt(place.day));
  };

  const range = calendarRange(events, today);
  const monday = mondayOf(place.day);
  const week = weekDays(monday);
  const unit = view === "month" ? "달" : "주";
  const canGoBack = view === "month" ? place.month > monthStart(range.first) : monday > mondayOf(range.first);
  const canGoOn = view === "month" ? place.month < monthStart(range.last) : monday < mondayOf(range.last);
  const step = (by: 1 | -1) => {
    if (view === "week") return setPlace(placeAt(addKstDays(place.day, by * 7)));
    const month = shiftCalendarMonths(place.month, by);
    setPlace({ month, day: firstDayOfMonth(events, month, today) });
  };

  const friday = week.at(-1)!;
  const title = view === "month" ? `${monthNumber(place.month)}월` : `${dateLabel(monday)} ~ ${monthStart(monday) === monthStart(friday) ? `${dayNumber(friday)}일` : dateLabel(friday)}`;
  const until = next === null ? null : untilLabel(next, now);

  return (
    <div className="cal-page" data-view={view} data-testid="calendar-page">
      <PageFloat>
        <div className="cal-bar" role="group" aria-label="캘린더 보기">
          <Segmented<CalendarView> label="보는 단위" mode="pressed" size="sm" value={view} options={VIEWS} onChange={changeView} />
          <div className="cal-step">
            <button type="button" className="icon-btn" aria-label={`이전 ${unit}`} disabled={!canGoBack} onClick={() => step(-1)}><ChevronLeftIcon size={14} /></button>
            <span>{view === "month" ? title : `${dateLabel(monday)} 주`}</span>
            <button type="button" className="icon-btn" aria-label={`다음 ${unit}`} disabled={!canGoOn} onClick={() => step(1)}><ChevronRightIcon size={14} /></button>
          </div>
          <button type="button" className="btn" onClick={() => pick(nextWeekday(today))}>오늘</button>
          <div className="cal-filters">
            <Segmented<CalendarFilter> label="일정 종류" mode="pressed" size="sm" value={choice.kind} options={KINDS} onChange={(kind) => setChoice({ ...choice, kind })} />
          <button type="button" className="btn" aria-pressed={choice.importantOnly} onClick={() => setChoice({ ...choice, importantOnly: !choice.importantOnly })}>중요한 것만</button>
          </div>
        </div>
      </PageFloat>
      <section className="cal-main" aria-label={title}>
        <header className="cal-head">
          <h2 className="page-frame-title">{title}<small>{yearOf(place.month)}</small></h2>
          {next !== null && (
            <button type="button" className="cal-next" onClick={() => pick(weekdayColumn(next.day))}>
              {headlineOf(next, now)}{until !== null && <span>{until}</span>}
            </button>
          )}
        </header>
        {view === "month"
          ? <MonthDrops gridRef={gridRef} month={place.month} day={place.day} today={today} events={events} choice={choice} indexChanges={kospi} onPick={pick} />
          : <WeekTimetable days={week} today={today} allEvents={events} events={events.filter((event) => isChosen(event, choice))} />}
      </section>
      {view === "month" && (
        <aside className="cal-side" aria-label="고른 날의 일정">
          <div ref={listRef} className="cal-side-scroll" key={place.day}>
            <DayList day={place.day} today={today} events={events} choice={choice} kospi={kospi.get(place.day)} kosdaq={kosdaq.get(place.day)} />
          </div>
        </aside>
      )}
      <svg className="cal-goo" width="0" height="0" aria-hidden="true">
        <filter id="calendar-goo" x="-10%" y="-30%" width="120%" height="160%" colorInterpolationFilters="sRGB">
          <feGaussianBlur stdDeviation="3" />
          <feColorMatrix values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 20 -9" />
        </filter>
      </svg>
      {createPortal(<div ref={pourRef} className="cal-pour" aria-hidden="true" />, document.body)}
    </div>
  );
}

export function CalendarPage() {
  const query = useMarketCalendar();
  const body = () => {
    if (query.data !== undefined) return query.data.events.length === 0 ? <EmptyState title="받은 일정이 없습니다" /> : <CalendarBody events={query.data.events} />;
    if (query.isError) return <ErrorState message="일정을 불러오지 못했습니다" retry={() => void query.refetch()} />;
    return <Skeleton label="일정을 불러오는 중" shape="card" minHeight={480} />;
  };
  return <PageFrame title={labelOfPage("calendar")} titleDisplay="sr-only" drop>{body()}</PageFrame>;
}
