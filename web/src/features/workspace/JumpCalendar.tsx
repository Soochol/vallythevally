import { type RefObject, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstDateOf } from "../../chart/barJump";
import { calendarMonthGrid, canStepNextMonth, canStepPrevMonth, parseKstDate, shiftCalendarMonth } from "../../chart/jumpDate";
import { ChevronLeftIcon, ChevronRightIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { TextButton } from "../ui/WindowRows";

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;

const nowSeconds = (): UnixSeconds => Math.floor(Date.now() / 1000);

function initialMonth(selectedDate: KstDate | null, fallbackDate: KstDate): { readonly year: number; readonly month: number } {
  const parts = parseKstDate(selectedDate ?? fallbackDate) ?? parseKstDate(fallbackDate);
  return parts ? { year: parts.year, month: parts.month } : { year: 2026, month: 1 };
}

export function JumpCalendar({
  anchor,
  selectedDate,
  allowWeekends = false,
  minDate = null,
  maxDate,
  ariaLabel = "과거 날짜 선택",
  note = "주말·미래 선택 불가",
  todayLabel = "오늘(실시간)",
  quickDate,
  onSelect,
  onClose,
}: {
  anchor: RefObject<HTMLElement | null>;
  selectedDate: KstDate | null;
  allowWeekends?: boolean;
  minDate?: KstDate | null;
  maxDate?: KstDate;
  ariaLabel?: string;
  note?: string;
  todayLabel?: string;
  quickDate?: KstDate;
  onSelect(date: KstDate): void;
  onClose(): void;
}) {
  const today = kstDateOf(nowSeconds());
  const upperDate = maxDate ?? today;
  const quickTarget = quickDate ?? upperDate;
  const [cursor, setCursor] = useState(() => initialMonth(selectedDate, upperDate));
  const grid = calendarMonthGrid(cursor.year, cursor.month, upperDate, selectedDate, { allowWeekends });
  const canPrev = canStepPrevMonth(cursor.year, cursor.month, minDate);
  const canNext = canStepNextMonth(cursor.year, cursor.month, upperDate);

  return (
    <Popover
      anchor={anchor}
      placement="bottom"
      role="dialog"
      aria-label={ariaLabel}
      blockChartKeys
      onClose={onClose}
      className="chart-jump-cal"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <PopoverFrame
        head={{
          title: `${cursor.year}년 ${cursor.month}월`,
          aside: (
            <span className="chart-jump-cal-nav-group">
              <button
                type="button"
                className="chart-jump-cal-nav"
                aria-label="이전 달"
                disabled={!canPrev}
                onClick={() => setCursor((current) => shiftCalendarMonth(current.year, current.month, -1))}
              >
                <ChevronLeftIcon size={12} />
              </button>
              <button
                type="button"
                className="chart-jump-cal-nav"
                aria-label="다음 달"
                disabled={!canNext}
                onClick={() => setCursor((current) => shiftCalendarMonth(current.year, current.month, 1))}
              >
                <ChevronRightIcon size={12} />
              </button>
            </span>
          ),
        }}
        footer={(
          <>
            <span className="chart-jump-cal-note">{note}</span>
            <TextButton data-jump-cal-today="" onClick={() => onSelect(quickTarget)}>
              {todayLabel}
            </TextButton>
          </>
        )}
      >
        <div className="chart-jump-cal-grid">
          {WEEKDAYS.map((weekday) => (
            <span key={weekday} className="chart-jump-cal-dow">{weekday}</span>
          ))}
          {grid.cells.map((cell, index) => {
            if (cell === null) return <span key={`empty-${index}`} aria-hidden="true" />;
            const beforeMin = minDate !== null && cell.date < minDate;
            const cellDisabled = cell.disabled || beforeMin;
            const title = beforeMin
              ? "선택 불가"
              : cell.reason === "future"
                ? (maxDate !== undefined ? "선택 불가" : "미래")
                : cell.reason === "weekend"
                  ? "주말"
                  : cell.isToday && maxDate === undefined
                    ? "오늘 (실시간)"
                    : cell.date;
            return (
              <button
                key={cell.date}
                type="button"
                className="chart-jump-cal-day"
                disabled={cellDisabled}
                data-date={cell.date}
                data-off={allowWeekends && !cellDisabled && cell.reason === "weekend" ? "" : undefined}
                data-selected={cell.isSelected ? "" : undefined}
                data-today={cell.isToday ? "" : undefined}
                aria-pressed={cell.isSelected || undefined}
                title={title}
                onClick={() => onSelect(cell.date)}
              >
                {cell.day}
              </button>
            );
          })}
        </div>
      </PopoverFrame>
    </Popover>
  );
}
