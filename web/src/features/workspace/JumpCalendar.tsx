import { type RefObject, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstDateOf } from "../../chart/barJump";
import { calendarMonthGrid, canStepNextMonth, parseKstDate, shiftCalendarMonth } from "../../chart/jumpDate";
import { ChevronLeftIcon, ChevronRightIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { TextButton } from "../ui/WindowRows";

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;

const nowSeconds = (): UnixSeconds => Math.floor(Date.now() / 1000);

function initialMonth(selectedDate: KstDate | null, today: KstDate): { readonly year: number; readonly month: number } {
  const parts = parseKstDate(selectedDate ?? today) ?? parseKstDate(today);
  return parts ? { year: parts.year, month: parts.month } : { year: 2026, month: 1 };
}

export function JumpCalendar({
  anchor,
  selectedDate,
  allowWeekends = false,
  ariaLabel = "과거 날짜 선택",
  note = "주말·미래 선택 불가",
  todayLabel = "오늘(실시간)",
  onSelect,
  onClose,
}: {
  anchor: RefObject<HTMLElement | null>;
  selectedDate: KstDate | null;
  allowWeekends?: boolean;
  ariaLabel?: string;
  note?: string;
  todayLabel?: string;
  onSelect(date: KstDate): void;
  onClose(): void;
}) {
  const today = kstDateOf(nowSeconds());
  const [cursor, setCursor] = useState(() => initialMonth(selectedDate, today));
  const grid = calendarMonthGrid(cursor.year, cursor.month, today, selectedDate, { allowWeekends });
  const canNext = canStepNextMonth(cursor.year, cursor.month, today);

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
            <TextButton data-jump-cal-today="" onClick={() => onSelect(today)}>
              {todayLabel}
            </TextButton>
          </>
        )}
      >
        <div className="chart-jump-cal-grid">
          {WEEKDAYS.map((weekday) => (
            <span key={weekday} className="chart-jump-cal-dow">{weekday}</span>
          ))}
          {grid.cells.map((cell, index) => (
            cell === null ? (
              <span key={`empty-${index}`} aria-hidden="true" />
            ) : (
              <button
                key={cell.date}
                type="button"
                className="chart-jump-cal-day"
                disabled={cell.disabled}
                data-date={cell.date}
                data-off={allowWeekends && !cell.disabled && cell.reason === "weekend" ? "" : undefined}
                data-selected={cell.isSelected ? "" : undefined}
                data-today={cell.isToday ? "" : undefined}
                aria-pressed={cell.isSelected || undefined}
                title={cell.reason === "weekend" ? "주말" : cell.reason === "future" ? "미래" : cell.isToday ? "오늘 (실시간)" : cell.date}
                onClick={() => onSelect(cell.date)}
              >
                {cell.day}
              </button>
            )
          ))}
        </div>
      </PopoverFrame>
    </Popover>
  );
}
