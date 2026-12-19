import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import { calendarMonthGrid, canStepNextMonth, parseKstDate, shiftCalendarMonth } from "../../chart/jumpDate";
import { ChevronIcon, ChevronLeftIcon, ChevronRightIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { TextButton } from "../ui/WindowRows";
import {
  clampPastRange,
  defaultPastRange,
  detectPastPreset,
  minPastStartFor,
  PAST_DEDUPE_NOTE,
  PAST_DEDUPE_TOOLTIP,
  type PastDateRange,
  type PastRangePreset,
} from "./pastEligibility";
import "./screenerPast.css";

const NARROW_WIDTH = 420;
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;

const PRESET_OPTIONS: readonly SegmentedOption<PastRangePreset>[] = [
  { value: "6m", label: "6개월" },
  { value: "1y", label: "1년" },
  { value: "2y", label: "2년" },
];

function monthOf(day: KstDate): { readonly year: number; readonly month: number } {
  const parts = parseKstDate(day);
  return parts ? { year: parts.year, month: parts.month } : { year: 2026, month: 1 };
}

function canStepPrevMonth(year: number, month: number, minDate: KstDate | null): boolean {
  if (minDate === null) return true;
  const parts = parseKstDate(minDate);
  if (!parts) return true;
  const prev = shiftCalendarMonth(year, month, -1);
  return prev.year > parts.year || (prev.year === parts.year && prev.month >= parts.month);
}

interface PastDateCalendarProps {
  readonly anchor: RefObject<HTMLElement | null>;
  readonly ariaLabel: string;
  readonly selectedDate: KstDate;
  readonly minDate: KstDate | null;
  readonly maxDate: KstDate;
  readonly note: string;
  readonly quickLabel: string;
  readonly quickDate: KstDate;
  readonly onSelect: (date: KstDate) => void;
  readonly onClose: () => void;
}

function PastDateCalendar({
  anchor,
  ariaLabel,
  selectedDate,
  minDate,
  maxDate,
  note,
  quickLabel,
  quickDate,
  onSelect,
  onClose,
}: PastDateCalendarProps) {
  const [cursor, setCursor] = useState(() => monthOf(selectedDate));
  const grid = calendarMonthGrid(cursor.year, cursor.month, maxDate, selectedDate, { allowWeekends: true });
  const canNext = canStepNextMonth(cursor.year, cursor.month, maxDate);
  const canPrev = canStepPrevMonth(cursor.year, cursor.month, minDate);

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
            <TextButton onClick={() => onSelect(quickDate)}>{quickLabel}</TextButton>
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
            const afterMax = cell.date > maxDate;
            const cellDisabled = cell.disabled || beforeMin || afterMax;
            const title = beforeMin
              ? "최대 2년까지만 고를 수 있습니다"
              : afterMax
                ? "선택 불가"
                : cell.date;
            return (
              <button
                key={cell.date}
                type="button"
                className="chart-jump-cal-day"
                disabled={cellDisabled}
                data-date={cell.date}
                data-off={!cellDisabled && cell.reason === "weekend" ? "" : undefined}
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

function useContainerWidth(ref: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const read = () => {
      const measured = Math.round(node.getBoundingClientRect().width) || node.offsetWidth || node.clientWidth;
      setWidth(measured > 0 ? measured : null);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

export interface PastPeriodBarProps {
  readonly range: PastDateRange;
  readonly maxDay: KstDate;
  readonly searching: boolean;
  readonly disabled: boolean;
  readonly onChange: (range: PastDateRange) => void;
  readonly onSearch: () => void;
}

export function PastPeriodBar({
  range,
  maxDay,
  searching,
  disabled,
  onChange,
  onSearch,
}: PastPeriodBarProps) {
  const root = useRef<HTMLDivElement>(null);
  const fromButton = useRef<HTMLButtonElement>(null);
  const toButton = useRef<HTMLButtonElement>(null);
  const narrowTrigger = useRef<HTMLButtonElement>(null);
  const width = useContainerWidth(root);
  const narrow = width !== null && width < NARROW_WIDTH;

  const [openPicker, setOpenPicker] = useState<"from" | "to" | null>(null);
  const [narrowOpen, setNarrowOpen] = useState(false);
  const [draftFrom, setDraftFrom] = useState<KstDate>(range.from);
  const [draftTo, setDraftTo] = useState<KstDate>(range.to);
  const [draftPreset, setDraftPreset] = useState<PastRangePreset | null>(range.preset);

  const openNarrowDialog = useCallback(() => {
    setDraftFrom(range.from);
    setDraftTo(range.to);
    setDraftPreset(range.preset);
    setNarrowOpen(true);
  }, [range.from, range.to, range.preset]);

  const applyFrom = useCallback((nextFrom: KstDate) => {
    const clamped = clampPastRange(nextFrom, range.to);
    onChange({ from: clamped.from, to: clamped.to, preset: detectPastPreset(clamped.from, clamped.to) });
    setOpenPicker(null);
  }, [range.to, onChange]);

  const applyTo = useCallback((nextTo: KstDate) => {
    const boundedTo = nextTo > maxDay ? maxDay : nextTo;
    const clamped = clampPastRange(range.from, boundedTo);
    onChange({ from: clamped.from, to: clamped.to, preset: detectPastPreset(clamped.from, clamped.to) });
    setOpenPicker(null);
  }, [range.from, maxDay, onChange]);

  const applyPreset = useCallback((preset: PastRangePreset) => {
    onChange(defaultPastRange(range.to, preset));
  }, [range.to, onChange]);

  const applyNarrow = useCallback(() => {
    const boundedTo = draftTo > maxDay ? maxDay : draftTo;
    const clamped = clampPastRange(draftFrom, boundedTo);
    onChange({ from: clamped.from, to: clamped.to, preset: detectPastPreset(clamped.from, clamped.to) });
    setNarrowOpen(false);
  }, [draftFrom, draftTo, maxDay, onChange]);

  const searchDisabled = disabled || searching;

  return (
    <div
      ref={root}
      data-slot="period"
      data-narrow={narrow ? "" : undefined}
      data-chart-control
      className="scr-period flex h-[var(--win-head-h)] items-center gap-[var(--ctrl-gap-s)] border-t border-line-subtle pl-[var(--win-pad-xs)] pr-[var(--win-pad-xs)]"
    >
      <span className="scr-period-label flex-none">기간</span>
      {narrow ? (
        <>
          <span className="inline-flex min-w-0">
            <button
              ref={narrowTrigger}
              type="button"
              aria-label="기간"
              aria-haspopup="dialog"
              aria-expanded={narrowOpen}
              className="tb-btn h-[var(--ctl-m)] min-w-0 gap-1 px-[var(--ctrl-gap-s)] text-[length:var(--ctrl-fs-s)] tabular-nums"
              onClick={() => (narrowOpen ? setNarrowOpen(false) : openNarrowDialog())}
            >
              <span className="truncate">{range.from} ~ {range.to}</span>
              <ChevronIcon />
            </button>
          </span>
          {narrowOpen && (
            <Popover
              anchor={narrowTrigger}
              placement="bottom"
              role="dialog"
              aria-label="기간"
              blockChartKeys
              onClose={() => setNarrowOpen(false)}
              className="w-[272px]"
            >
              <PopoverFrame
                head={{ title: "기간", onClose: () => setNarrowOpen(false) }}
                footer={(
                  <div className="flex w-full items-center justify-end gap-2">
                    <button type="button" className="btn btn-sm flex-none" onClick={() => setNarrowOpen(false)}>취소</button>
                    <button type="button" className="btn-primary btn-sm flex-none" onClick={applyNarrow}>적용</button>
                  </div>
                )}
              >
                <div className="flex flex-col gap-2">
                  <label className="flex items-center gap-2 text-s">
                    <span className="w-8 flex-none text-text-3">시작</span>
                    <input
                      type="date"
                      aria-label="시작일"
                      min={minPastStartFor(draftTo)}
                      max={draftTo}
                      value={draftFrom}
                      onChange={(e) => {
                        const value = e.target.value;
                        if (!parseKstDate(value)) return;
                        const clamped = clampPastRange(value, draftTo);
                        setDraftFrom(clamped.from);
                        setDraftPreset(detectPastPreset(clamped.from, clamped.to));
                      }}
                      className="ui-field min-w-0 flex-1 px-2 tabular-nums"
                    />
                  </label>
                  <label className="flex items-center gap-2 text-s">
                    <span className="w-8 flex-none text-text-3">끝</span>
                    <input
                      type="date"
                      aria-label="끝일"
                      max={maxDay}
                      value={draftTo}
                      onChange={(e) => {
                        const value = e.target.value;
                        if (!parseKstDate(value)) return;
                        const boundedTo = value > maxDay ? maxDay : value;
                        const clamped = clampPastRange(draftFrom, boundedTo);
                        setDraftTo(clamped.to);
                        setDraftFrom(clamped.from);
                        setDraftPreset(detectPastPreset(clamped.from, clamped.to));
                      }}
                      className="ui-field min-w-0 flex-1 px-2 tabular-nums"
                    />
                  </label>
                  <Segmented
                    mode="radio"
                    size="xs"
                    variant="plain"
                    label="기간 빠르게 고르기"
                    value={draftPreset}
                    options={PRESET_OPTIONS}
                    onChange={(preset) => {
                      const next = defaultPastRange(draftTo, preset);
                      setDraftFrom(next.from);
                      setDraftTo(next.to);
                      setDraftPreset(preset);
                    }}
                  />
                  <p className="text-xs text-text-3">같은 종목은 처음 든 날만 나옵니다.</p>
                </div>
              </PopoverFrame>
            </Popover>
          )}
          <span className="flex min-w-0 flex-1" />
        </>
      ) : (
        <>
          <button
            ref={fromButton}
            type="button"
            aria-label="시작일"
            aria-haspopup="dialog"
            aria-expanded={openPicker === "from"}
            className="tb-btn h-[var(--ctl-m)] flex-none gap-1 px-[var(--ctrl-gap-s)] text-[length:var(--ctrl-fs-s)] tabular-nums"
            onClick={() => setOpenPicker((current) => (current === "from" ? null : "from"))}
          >
            {range.from}
            <ChevronIcon />
          </button>
          <span className="flex-none text-text-3">~</span>
          <button
            ref={toButton}
            type="button"
            aria-label="끝일"
            aria-haspopup="dialog"
            aria-expanded={openPicker === "to"}
            className="tb-btn h-[var(--ctl-m)] flex-none gap-1 px-[var(--ctrl-gap-s)] text-[length:var(--ctrl-fs-s)] tabular-nums"
            onClick={() => setOpenPicker((current) => (current === "to" ? null : "to"))}
          >
            {range.to}
            <ChevronIcon />
          </button>
          {openPicker === "from" && (
            <PastDateCalendar
              anchor={fromButton}
              ariaLabel="시작일 선택"
              selectedDate={range.from}
              minDate={minPastStartFor(range.to)}
              maxDate={range.to}
              note="끝일 기준 최대 2년"
              quickLabel="1년 전"
              quickDate={defaultPastRange(range.to, "1y").from}
              onSelect={applyFrom}
              onClose={() => setOpenPicker(null)}
            />
          )}
          {openPicker === "to" && (
            <PastDateCalendar
              anchor={toButton}
              ariaLabel="끝일 선택"
              selectedDate={range.to}
              minDate={null}
              maxDate={maxDay}
              note="최대 2년 범위"
              quickLabel="최근일"
              quickDate={maxDay}
              onSelect={applyTo}
              onClose={() => setOpenPicker(null)}
            />
          )}
          <Segmented
            mode="radio"
            size="xs"
            variant="plain"
            label="기간 빠르게 고르기"
            value={range.preset}
            options={PRESET_OPTIONS}
            onChange={applyPreset}
          />
          <span className="flex min-w-0 flex-1" />
          <span className="scr-period-note" title={PAST_DEDUPE_TOOLTIP}>{PAST_DEDUPE_NOTE}</span>
        </>
      )}
      <button
        type="button"
        className="btn-primary btn-sm flex-none disabled:text-[var(--text-off)]"
        disabled={searchDisabled}
        title="검색 (Ctrl+Enter)"
        aria-keyshortcuts="Control+Enter"
        onClick={onSearch}
      >
        {searching ? "검색 중" : "검색"}
      </button>
    </div>
  );
}
