import { Fragment, useMemo } from "react";
import type { PreMarketDaySeries } from "../../api/generated/PreMarketDaySeries";
import { ColHead } from "../ui/ColHead";
import {
  formatKoreanWeekday,
  formatShortDate,
  formatSignedPct,
  mondayEpochDay,
  valueTone,
  type CompareRange,
} from "./logic";

interface DateListPaneProps {
  readonly rangeDates: readonly string[];
  readonly series: readonly PreMarketDaySeries[];
  readonly focusDate: string | null;
  readonly isFocusToday: boolean;
  readonly hoveredDate: string | null;
  readonly pinnedDate: string | null;
  readonly range: CompareRange;
  readonly onHoverDate: (date: string | null) => void;
  readonly onTogglePin: (date: string) => void;
  readonly onClearPin: () => void;
}

export function DateListPane({
  rangeDates,
  series,
  focusDate,
  isFocusToday,
  hoveredDate,
  pinnedDate,
  range,
  onHoverDate,
  onTogglePin,
  onClearPin,
}: DateListPaneProps) {
  const seriesByDate = useMemo(() => {
    const map = new Map<string, PreMarketDaySeries>();
    for (const item of series) map.set(item.date, item);
    return map;
  }, [series]);

  const datesDescending = useMemo(() => [...rangeDates].reverse(), [rangeDates]);

  return (
    <aside
      className="pm-side"
      data-testid="premarket-date-list"
      aria-label="장전 비교 날짜 목록"
      onPointerLeave={() => onHoverDate(null)}
      onMouseLeave={() => onHoverDate(null)}
    >
      <ColHead className="pm-side-head">
        <span>{range === 5 ? "최근 5일" : "최근 2주"}</span>
        <span>마감</span>
      </ColHead>
      <div
        className="pm-side-list"
        role="list"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            onHoverDate(null);
          }
        }}
      >
        {datesDescending.map((date, idx) => {
          const day = seriesByDate.get(date);
          const lastPt = day?.points[day.points.length - 1] ?? null;
          const isToday = date === focusDate;
          const isPending = isToday && day?.source === "flow" && lastPt === null;
          const isHovered = !isToday && hoveredDate === date;
          const isPinned = !isToday && pinnedDate === date;
          const weekday = formatKoreanWeekday(date);
          const prevDate = idx > 0 ? datesDescending[idx - 1]! : null;
          const showWeekRule =
            !isToday &&
            prevDate !== null &&
            prevDate !== focusDate &&
            mondayEpochDay(prevDate) !== mondayEpochDay(date);
          const pctLabel = isPending ? "대기" : formatSignedPct(lastPt?.expectedReturnPct, 1);
          const pctTone = lastPt ? valueTone(lastPt.expectedReturnPct) : "flat";

          return (
            <Fragment key={date}>
              {showWeekRule && <div className="pm-week-rule" aria-hidden="true" />}
              <button
                type="button"
                className="pm-day-row"
                role="listitem"
                data-testid={`premarket-day-row-${date}`}
                data-date={date}
                data-today={isToday}
                data-pending={isPending}
                data-hovered={isHovered}
                data-pinned={isPinned}
                aria-pressed={isToday ? undefined : isPinned}
                onPointerEnter={() => onHoverDate(isToday ? null : date)}
                onMouseEnter={() => onHoverDate(isToday ? null : date)}
                onFocus={() => onHoverDate(isToday ? null : date)}
                onClick={() => {
                  if (isToday) {
                    onClearPin();
                    onHoverDate(null);
                  } else {
                    onTogglePin(date);
                  }
                }}
              >
                <span className="pm-day-left">
                  <span className="pm-day-dot" aria-hidden="true" />
                  <span className="pm-day-date">{formatShortDate(date)}</span>
                  {isPending ? (
                    <span className="ui-badge pm-day-tag" data-kind="wait" data-tone="neutral">대기</span>
                  ) : isToday ? (
                    <span className="ui-badge pm-day-tag" data-kind={isFocusToday ? "today" : "recent"} data-tone="accent">
                      {isFocusToday ? "오늘" : "최근"}
                    </span>
                  ) : (
                    <span className="pm-day-dow">{weekday}</span>
                  )}
                </span>
                <span className="pm-day-pct" data-tone={pctTone}>
                  {pctLabel}
                </span>
              </button>
            </Fragment>
          );
        })}
      </div>
      <div className="pm-side-foot">호버 비교 · 클릭 고정</div>
    </aside>
  );
}
