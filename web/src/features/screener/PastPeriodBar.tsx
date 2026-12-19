import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import { parseKstDate } from "../../chart/jumpDate";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { JumpCalendar } from "../workspace/JumpCalendar";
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

const PRESET_OPTIONS: readonly SegmentedOption<PastRangePreset>[] = [
  { value: "6m", label: "6개월" },
  { value: "1y", label: "1년" },
  { value: "2y", label: "2년" },
];

function boundPastRange(from: KstDate, to: KstDate, maxDay: KstDate): PastDateRange {
  const boundedTo = to > maxDay ? maxDay : to;
  const clamped = clampPastRange(from, boundedTo);
  return { from: clamped.from, to: clamped.to, preset: detectPastPreset(clamped.from, clamped.to) };
}

interface NarrowPeriodPopoverProps {
  readonly anchor: RefObject<HTMLElement | null>;
  readonly initialRange: PastDateRange;
  readonly maxDay: KstDate;
  readonly onApply: (range: PastDateRange) => void;
  readonly onClose: () => void;
}

function NarrowPeriodPopover({
  anchor,
  initialRange,
  maxDay,
  onApply,
  onClose,
}: NarrowPeriodPopoverProps) {
  const [draft, setDraft] = useState<PastDateRange>(() => initialRange);

  const commitDraft = useCallback((nextFrom: KstDate, nextTo: KstDate) => {
    setDraft(boundPastRange(nextFrom, nextTo, maxDay));
  }, [maxDay]);

  return (
    <Popover
      anchor={anchor}
      placement="bottom"
      role="dialog"
      aria-label="기간"
      blockChartKeys
      onClose={onClose}
      className="w-[272px]"
    >
      <PopoverFrame
        head={{ title: "기간", onClose }}
        footer={(
          <div className="flex w-full items-center justify-end gap-2">
            <button type="button" className="btn btn-sm flex-none" onClick={onClose}>취소</button>
            <button
              type="button"
              className="btn-primary btn-sm flex-none"
              onClick={() => onApply(boundPastRange(draft.from, draft.to, maxDay))}
            >
              적용
            </button>
          </div>
        )}
      >
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2 text-s">
            <span className="w-8 flex-none text-text-3">시작</span>
            <input
              type="date"
              aria-label="시작일"
              min={minPastStartFor(draft.to)}
              max={draft.to}
              value={draft.from}
              onChange={(e) => {
                if (parseKstDate(e.target.value)) commitDraft(e.target.value, draft.to);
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
              value={draft.to}
              onChange={(e) => {
                if (parseKstDate(e.target.value)) commitDraft(draft.from, e.target.value);
              }}
              className="ui-field min-w-0 flex-1 px-2 tabular-nums"
            />
          </label>
          <Segmented
            mode="radio"
            size="xs"
            variant="plain"
            label="기간 빠르게 고르기"
            value={draft.preset}
            options={PRESET_OPTIONS}
            onChange={(preset) => setDraft(defaultPastRange(draft.to, preset))}
          />
          <p className="text-xs text-text-3">같은 종목은 처음 든 날만 나옵니다.</p>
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

  const applyFrom = useCallback((nextFrom: KstDate) => {
    const clamped = clampPastRange(nextFrom, range.to);
    onChange({ from: clamped.from, to: clamped.to, preset: detectPastPreset(clamped.from, clamped.to) });
    setOpenPicker(null);
  }, [range.to, onChange]);

  const applyTo = useCallback((nextTo: KstDate) => {
    onChange(boundPastRange(range.from, nextTo, maxDay));
    setOpenPicker(null);
  }, [range.from, maxDay, onChange]);

  const applyPreset = useCallback((preset: PastRangePreset) => {
    onChange(defaultPastRange(range.to, preset));
  }, [range.to, onChange]);

  const applyNarrow = useCallback((next: PastDateRange) => {
    onChange(next);
    setNarrowOpen(false);
  }, [onChange]);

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
              onClick={() => setNarrowOpen((was) => !was)}
            >
              <span className="truncate">{range.from} ~ {range.to}</span>
              <ChevronIcon />
            </button>
          </span>
          {narrowOpen && (
            <NarrowPeriodPopover
              anchor={narrowTrigger}
              initialRange={range}
              maxDay={maxDay}
              onApply={applyNarrow}
              onClose={() => setNarrowOpen(false)}
            />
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
            <JumpCalendar
              anchor={fromButton}
              ariaLabel="시작일 선택"
              selectedDate={range.from}
              allowWeekends
              minDate={minPastStartFor(range.to)}
              maxDate={range.to}
              note="끝일 기준 최대 2년"
              todayLabel="1년 전"
              quickDate={defaultPastRange(range.to, "1y").from}
              onSelect={applyFrom}
              onClose={() => setOpenPicker(null)}
            />
          )}
          {openPicker === "to" && (
            <JumpCalendar
              anchor={toButton}
              ariaLabel="끝일 선택"
              selectedDate={range.to}
              allowWeekends
              minDate={null}
              maxDate={maxDay}
              note="최대 2년 범위"
              todayLabel="최근일"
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
