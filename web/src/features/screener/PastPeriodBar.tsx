import { type RefObject, useCallback, useRef, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import { parseKstDate } from "../../chart/jumpDate";
import { SpinnerIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import {
  clampPastRange,
  defaultPastRange,
  detectPastPreset,
  minPastStartFor,
  type PastDateRange,
  type PastRangePreset,
} from "./pastEligibility";

const PRESET_OPTIONS: readonly SegmentedOption<PastRangePreset>[] = [
  { value: "6m", label: "6개월" },
  { value: "1y", label: "1년" },
  { value: "2y", label: "2년" },
];

function boundPastRange(from: KstDate, to: KstDate, maxDay: KstDate): PastDateRange {
  const boundedTo = to > maxDay ? maxDay : to;
  const clamped = clampPastRange(from, boundedTo);
  return { from: clamped.from, to: clamped.to, preset: detectPastPreset(clamped.from, clamped.to, maxDay) };
}

interface CustomPeriodPopoverProps {
  readonly anchor: RefObject<HTMLElement | null>;
  readonly focusTarget: RefObject<HTMLElement | null>;
  readonly initialRange: PastDateRange;
  readonly maxDay: KstDate;
  readonly onApply: (range: PastDateRange) => void;
  readonly onClose: () => void;
}

function CustomPeriodPopover({
  anchor,
  focusTarget,
  initialRange,
  maxDay,
  onApply,
  onClose,
}: CustomPeriodPopoverProps) {
  const [draft, setDraft] = useState<PastDateRange>(() => initialRange);

  const commitDraft = useCallback((nextFrom: KstDate, nextTo: KstDate) => {
    setDraft(boundPastRange(nextFrom, nextTo, maxDay));
  }, [maxDay]);

  return (
    <Popover
      anchor={anchor}
      focusTarget={focusTarget}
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
        </div>
      </PopoverFrame>
    </Popover>
  );
}

export interface PastPeriodBarProps {
  readonly range: PastDateRange;
  readonly maxDay: KstDate;
  readonly searching: boolean;
  readonly customOpen: boolean;
  readonly customFocusTarget: RefObject<HTMLElement | null>;
  readonly onCloseCustom: () => void;
  readonly onChange: (range: PastDateRange) => void;
}

export function PastPeriodBar({
  range,
  maxDay,
  searching,
  customOpen,
  customFocusTarget,
  onCloseCustom,
  onChange,
}: PastPeriodBarProps) {
  const root = useRef<HTMLDivElement>(null);
  const activePreset = detectPastPreset(range.from, range.to, maxDay);

  const applyPreset = useCallback((preset: PastRangePreset) => {
    onChange(defaultPastRange(maxDay, preset));
  }, [maxDay, onChange]);

  const applyCustom = useCallback((next: PastDateRange) => {
    onChange(next);
    onCloseCustom();
  }, [onChange, onCloseCustom]);

  return (
    <div
      ref={root}
      data-slot="period"
      data-chart-control
      className="scr-period flex h-[var(--win-head-h)] items-center gap-[var(--ctrl-gap-s)] border-t border-line-subtle pl-[var(--win-pad-x)] pr-[var(--win-pad-xs)]"
    >
      <Segmented
        mode="radio"
        size="sm"
        variant="plain"
        label="기간 빠르게 고르기"
        value={activePreset}
        options={PRESET_OPTIONS}
        onChange={applyPreset}
      />
      <span className="flex min-w-0 flex-1" />
      {searching && <span role="status" className="flex items-center gap-1 text-xs text-text-3"><SpinnerIcon size={10} />찾는 중</span>}
      {customOpen && (
        <CustomPeriodPopover
          anchor={root}
          focusTarget={customFocusTarget}
          initialRange={range}
          maxDay={maxDay}
          onApply={applyCustom}
          onClose={onCloseCustom}
        />
      )}
    </div>
  );
}
