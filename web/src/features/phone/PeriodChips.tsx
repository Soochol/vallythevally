import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Period } from "../../api/generated/Period";
import { isPastViewPeriod } from "../../chart/jumpBadge";
import type { WindowId } from "../../layout/kinds";
import { keyTitle } from "../../lib/hotkeys";
import { PHONE_QUERY, useMediaQuery } from "../../lib/media";
import {
  type CalendarPeriod,
  isMinutePeriod,
  MINUTE_PERIODS,
  type MinutePeriod,
  PERIOD_LABEL,
} from "../../lib/symbol";
import { useJumpBadge, useJumpBadgeStore, useJumpCalendarOpen } from "../../stores/jumpBadge";
import { type ChartWindowState, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { CalendarIcon, CheckIcon, ChevronIcon, IndicatorIcon } from "../icons";
import { toggleIndicatorAdd } from "../indicator-command/open";
import { Popover } from "../overlay/Popover";
import { menuIndex } from "../overlay/position";
import { CellJumpCalendar } from "../workspace/ChartJumpChip";
import "./periodBar.css";

const CALENDAR_CHIPS = ["D", "W", "M", "Q", "Y"] as const satisfies readonly CalendarPeriod[];
const COMPACT_CALENDAR_CHIPS = ["D", "W", "M"] as const satisfies readonly CalendarPeriod[];

const PHONE_PERIOD_LABEL: Readonly<Record<CalendarPeriod, string>> = {
  D: "일",
  W: "주",
  M: "월",
  Q: "분기",
  Y: "년",
};

export interface PhonePeriodBarProps {
  readonly cellId: WindowId;
  readonly period: Period;
  readonly lastMinute: MinutePeriod;
  readonly onSelectPeriod: (period: Period) => void;
  readonly onOpenIndicators: (anchor: HTMLElement) => void;
  readonly indicatorCount?: number;
  readonly compact?: boolean;
  readonly showCalendar?: boolean;
  readonly className?: string;
}

export function PhonePeriodBar({
  cellId,
  period,
  lastMinute,
  onSelectPeriod,
  onOpenIndicators,
  indicatorCount = 0,
  compact = false,
  showCalendar = true,
  className = "",
}: PhonePeriodBarProps) {
  const keys = useActionKeys();
  const isPhone = useMediaQuery(PHONE_QUERY);
  const jumpBadge = useJumpBadge(cellId);
  const calOpen = useJumpCalendarOpen(cellId);
  const toggleCalendar = useJumpBadgeStore((s) => s.toggleCalendar);
  const [minuteOpen, setMinuteOpen] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const minuteTriggerRef = useRef<HTMLButtonElement>(null);
  const calBtnRef = useRef<HTMLButtonElement>(null);

  const inMinute = isMinutePeriod(period);
  const calendarChips = compact ? COMPACT_CALENDAR_CHIPS : CALENDAR_CHIPS;
  const showCalendarTrigger = showCalendar && !compact && isPastViewPeriod(period) && jumpBadge === null;

  useLayoutEffect(() => {
    const nav = navRef.current;
    const selected = nav?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (!nav || !selected) return;
    let active = true;
    const keepSelectedVisible = () => {
      if (active && nav.clientWidth > 0) selected.scrollIntoView({ block: "nearest", inline: "center" });
    };
    keepSelectedVisible();
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(keepSelectedVisible) : null;
    if (resize) {
      resize.observe(nav);
      for (const chip of nav.children) resize.observe(chip, { box: "border-box" });
    }
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    fonts?.addEventListener("loadingdone", keepSelectedVisible);
    void fonts?.ready.then(keepSelectedVisible);
    return () => {
      active = false;
      resize?.disconnect();
      fonts?.removeEventListener("loadingdone", keepSelectedVisible);
    };
  }, [period, compact]);

  const chooseMinute = useCallback(
    (next: MinutePeriod) => {
      onSelectPeriod(next);
      setMinuteOpen(false);
      minuteTriggerRef.current?.focus();
    },
    [onSelectPeriod],
  );

  const handleMinuteClick = () => {
    if (inMinute) {
      setMinuteOpen((open) => !open);
      return;
    }
    setMinuteOpen(false);
    onSelectPeriod(lastMinute);
  };

  const handleCalendarClick = (next: CalendarPeriod) => {
    setMinuteOpen(false);
    onSelectPeriod(next);
  };

  return (
    <div
      data-testid="phone-period-bar"
      className={className ? `phone-period-bar ${className}` : "phone-period-bar"}
    >
      <nav ref={navRef} aria-label="봉 주기" className="phone-period-nav">
        <button
          ref={minuteTriggerRef}
          type="button"
          data-period-chip="minute"
          data-minute-period={inMinute ? period : lastMinute}
          aria-pressed={inMinute}
          aria-haspopup={inMinute ? "menu" : undefined}
          aria-expanded={inMinute ? minuteOpen : undefined}
          aria-label={inMinute ? `분봉 ${PERIOD_LABEL[period]}` : "분"}
          className="phone-period-chip phone-period-chip-minute"
          onClick={handleMinuteClick}
        >
          <span>{inMinute ? PERIOD_LABEL[period] : "분"}</span>
          {inMinute && <ChevronIcon size={10} />}
        </button>
        {calendarChips.map((chip) => (
          <button
            key={chip}
            type="button"
            data-period-chip={chip}
            aria-pressed={period === chip}
            className="phone-period-chip"
            onClick={() => handleCalendarClick(chip)}
          >
            {PHONE_PERIOD_LABEL[chip]}
          </button>
        ))}
      </nav>
      {showCalendarTrigger && (
        <button
          ref={calBtnRef}
          type="button"
          data-jump-cal-trigger={cellId}
          aria-label="과거 날짜 선택"
          aria-haspopup="dialog"
          aria-expanded={calOpen}
          title={keyTitle("과거 날짜 선택", keys, "jumpCalendar")}
          className="phone-period-icon-btn"
          onClick={() => toggleCalendar(cellId)}
        >
          <CalendarIcon size={16} />
        </button>
      )}
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label="지표"
        data-chart-pop-opener="add"
        title={keyTitle("지표", keys, "indicators")}
        className="phone-period-icon-btn"
        onClick={(event) => onOpenIndicators(event.currentTarget)}
      >
        <IndicatorIcon size={16} />
        {compact && indicatorCount > 0 && <span className="num phone-period-ind-count">{indicatorCount}</span>}
      </button>
      {isPhone && showCalendarTrigger && calOpen && (
        <CellJumpCalendar cellId={cellId} anchor={calBtnRef} selectedDate={null} />
      )}
      {minuteOpen && (
        <Popover
          anchor={minuteTriggerRef}
          solid
          onClose={() => setMinuteOpen(false)}
          role="menu"
          aria-label="분봉 주기"
          className="phone-minute-popover"
          onKeyDown={(event) => {
            if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role='menuitemradio']")];
            const index = buttons.findIndex((button) => button === document.activeElement);
            const direction =
              event.key === "ArrowRight" ? "ArrowDown" : event.key === "ArrowLeft" ? "ArrowUp" : event.key;
            buttons[menuIndex(buttons.map((button) => button.textContent ?? ""), index, direction)]?.focus();
          }}
        >
          <div className="phone-minute-grid">
            {MINUTE_PERIODS.map((minutePeriod) => {
              const selected = period === minutePeriod;
              return (
                <button
                  key={minutePeriod}
                  type="button"
                  role="menuitemradio"
                  data-minute-option={minutePeriod}
                  aria-checked={selected}
                  className="phone-minute-option"
                  onClick={() => chooseMinute(minutePeriod)}
                >
                  {selected && <CheckIcon size={14} />}
                  <span className="num">{PERIOD_LABEL[minutePeriod]}</span>
                </button>
              );
            })}
          </div>
          <p className="phone-minute-note">고르면 다음에 &apos;분&apos;을 누를 때 이 주기로 바로 갑니다</p>
        </Popover>
      )}
    </div>
  );
}

export function PeriodChips({ cell }: { cell: ChartWindowState }) {
  const setPeriod = useLayoutStore((s) => s.setPeriod);
  const [lastMinute, setLastMinute] = useState<MinutePeriod>(() =>
    isMinutePeriod(cell.period) ? cell.period : "5m",
  );

  const handleSelectPeriod = useCallback(
    (next: Period) => {
      if (isMinutePeriod(next)) setLastMinute(next);
      setPeriod(cell.id, next);
    },
    [cell.id, setPeriod],
  );

  const handleOpenIndicators = useCallback(
    (anchor: HTMLElement) => {
      useSelectionStore.getState().setActiveCell(cell.id);
      toggleIndicatorAdd(cell.id, anchor);
    },
    [cell.id],
  );

  return (
    <PhonePeriodBar
      cellId={cell.id}
      period={cell.period}
      lastMinute={isMinutePeriod(cell.period) ? cell.period : lastMinute}
      onSelectPeriod={handleSelectPeriod}
      onOpenIndicators={handleOpenIndicators}
      className="[grid-area:mper]"
    />
  );
}
