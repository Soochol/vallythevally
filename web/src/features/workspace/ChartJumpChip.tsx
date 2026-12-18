import { type RefObject, useEffect, useId, useRef, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import {
  isPastViewPeriod,
  jumpBadgeDateParts,
  jumpBadgeShortDate,
  jumpBadgeTooltipLines,
  UNADJUSTED_NOTE,
} from "../../chart/jumpBadge";
import type { WindowId } from "../../layout/kinds";
import { keyTitle } from "../../lib/hotkeys";
import { useJumpBadge, useJumpBadgeStore, useJumpCalendarOpen } from "../../stores/jumpBadge";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon, Icon } from "../../ui/icons";
import { exitCellJumpMode, jumpCellToDate, stepCellJumpDate } from "../jump/jumpDateAction";
import { Popover } from "../../ui/Popover";
import { getWorkspaceSurface } from "../surface/workspaceSurface";
import { JumpCalendar } from "./JumpCalendar";

function JumpEndIcon({ size = 12 }: { size?: number }) {
  return <Icon size={size} path="M4 12h12M11 7l5 5-5 5M20 5v14" />;
}

const REWIND_PATHS = (
  <>
    <path d="M4 12a8 8 0 1 0 8-8 8.6 8.6 0 0 0-6 2.5L4 8.5" />
    <path d="M4 4v4.5h4.5" />
  </>
);

function RewindIcon({ size = 12 }: { size?: number }) {
  return (
    <Icon size={size} className="flex-none chart-jump-rewind-icon">
      {REWIND_PATHS}
    </Icon>
  );
}

function ReturnLiveIcon({ size = 12 }: { size?: number }) {
  return (
    <Icon size={size} className="flex-none chart-jump-sync-icon">
      <g transform="matrix(-1 0 0 1 24 0)">
        {REWIND_PATHS}
      </g>
    </Icon>
  );
}

export function CellJumpCalendar({ cellId, anchor, selectedDate }: { cellId: WindowId; anchor: RefObject<HTMLElement | null>; selectedDate: KstDate | null }) {
  const closeCalendar = useJumpBadgeStore((s) => s.closeCalendar);
  return <JumpCalendar anchor={anchor} selectedDate={selectedDate} onSelect={(date) => void jumpCellToDate(cellId, date)} onClose={closeCalendar} />;
}

export function ChartJumpChip({ cellId, variant = "dock" }: { cellId: WindowId; variant?: "dock" | "window" | "phone" }) {
  const state = useJumpBadge(cellId);
  const calOpen = useJumpCalendarOpen(cellId);
  const toggleCalendar = useJumpBadgeStore((s) => s.toggleCalendar);
  const actionKeys = useActionKeys();
  const period = useLayoutStore((s) => {
    const w = s.layout.windows.find((win) => win.id === cellId);
    return w?.kind === "chart" ? w.period : null;
  });

  const pillRef = useRef<HTMLDivElement>(null);
  const dateBtnRef = useRef<HTMLButtonElement>(null);
  const liveCalBtnRef = useRef<HTMLButtonElement>(null);
  const fallbackAnchorRef = useRef<HTMLSpanElement>(null);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const tooltipId = useId();

  useEffect(() => {
    if (state === null || calOpen) setTooltipOpen(false);
  }, [state, calOpen]);

  const activateCell = () => {
    if (getWorkspaceSurface().supportsWindowLayout) useSelectionStore.getState().setActiveCell(cellId);
  };

  const renderCalendar = (anchor: RefObject<HTMLElement | null>, selectedDate: KstDate | null) =>
    calOpen ? <CellJumpCalendar cellId={cellId} anchor={anchor} selectedDate={selectedDate} /> : null;

  if (state === null) {
    const supportsCalendar = period !== null && isPastViewPeriod(period);
    if (variant !== "phone" && supportsCalendar) {
      const triggerClass = variant === "dock" ? "dock-chart-settings phone:hidden" : "window-action window-chart-settings phone:hidden";
      return (
        <>
          <button
            ref={liveCalBtnRef}
            type="button"
            className={triggerClass}
            data-chart-control=""
            data-jump-cal-trigger={cellId}
            aria-label="과거 날짜 선택"
            aria-haspopup="dialog"
            aria-expanded={calOpen}
            title={keyTitle("과거 날짜 선택", actionKeys, "jumpCalendar")}
            onPointerDown={(event) => {
              event.stopPropagation();
              activateCell();
            }}
            onClick={() => {
              activateCell();
              toggleCalendar(cellId);
            }}
          >
            <CalendarIcon size={13} />
          </button>
          {renderCalendar(liveCalBtnRef, null)}
        </>
      );
    }
    if (variant === "phone") return null;
    if (!calOpen) return null;
    return (
      <>
        <span ref={fallbackAnchorRef} className="chart-jump-anchor" />
        {renderCalendar(fallbackAnchorRef, null)}
      </>
    );
  }

  const dateParts = jumpBadgeDateParts(state.date);
  const lines = jumpBadgeTooltipLines(state);
  const hasUnadjusted = state.unadjustedDays.length > 0;
  const viewingShort = state.viewingDate && state.viewingDate !== state.date ? jumpBadgeShortDate(state.viewingDate) : null;
  const pillClassName = variant === "phone" ? "chart-jump-chip chart-jump-chip-phone" : "chart-jump-chip phone:hidden";
  const tooltipHead = dateParts.weekday ? `과거 보기 · ${state.date} (${dateParts.weekday})` : `과거 보기 · ${state.date}`;

  return (
    <>
      <div
        ref={pillRef}
        role="group"
        className={pillClassName}
        data-size="xs"
        data-chart-control=""
        data-jump-chip={cellId}
        data-receiving={state.receiving ? "" : undefined}
        data-returning={state.returningToLive ? "" : undefined}
        data-compare-hidden={state.compareHidden ? "" : undefined}
        data-unadjusted={hasUnadjusted ? "" : undefined}
        aria-label={`과거 보기 ${state.date}`}
        onPointerDown={(event) => {
          event.stopPropagation();
          activateCell();
        }}
        onPointerEnter={() => { if (!calOpen) setTooltipOpen(true); }}
        onPointerLeave={() => setTooltipOpen(false)}
      >
        <button
          type="button"
          className="chart-jump-pill-btn chart-jump-pill-step"
          data-jump-prev=""
          aria-label="전 거래일"
          title={keyTitle("전 거래일", actionKeys, "jumpPrevDay")}
          onClick={() => { if (state.returningToLive) return; activateCell(); void stepCellJumpDate(cellId, -1); }}
        >
          <ChevronLeftIcon size={12} />
        </button>
        <button
          ref={dateBtnRef}
          type="button"
          className="chart-jump-pill-btn chart-jump-pill-date"
          data-jump-date=""
          aria-label={`과거 보기 ${state.date} · 날짜 선택`}
          aria-haspopup="dialog"
          aria-expanded={calOpen}
          aria-describedby={tooltipOpen && !calOpen ? tooltipId : undefined}
          title={keyTitle("날짜 선택", actionKeys, "jumpCalendar")}
          onFocus={() => { if (!calOpen) setTooltipOpen(true); }}
          onBlur={() => setTooltipOpen(false)}
          onClick={() => { if (state.returningToLive) return; activateCell(); setTooltipOpen(false); toggleCalendar(cellId); }}
        >
          <RewindIcon size={12} />
          <span className="chart-jump-date-full">{dateParts.full}</span>
          <span className="chart-jump-date-short" aria-hidden="true">{dateParts.compact}</span>
          <span className="chart-jump-date-xs" aria-hidden="true">{dateParts.narrow}</span>
          {dateParts.weekday && <span className="chart-jump-date-dow">{dateParts.weekday}</span>}
          {hasUnadjusted && <span className="chart-jump-unadjusted" data-jump-unadjusted-mark="" title={UNADJUSTED_NOTE}>*</span>}
          {viewingShort && <span className="chart-jump-pill-viewing" data-jump-viewing="">· {viewingShort}</span>}
        </button>
        <button
          type="button"
          className="chart-jump-pill-btn chart-jump-pill-step"
          data-jump-next=""
          aria-label="다음 거래일"
          title={keyTitle("다음 거래일", actionKeys, "jumpNextDay")}
          onClick={() => { if (state.returningToLive) return; activateCell(); void stepCellJumpDate(cellId, 1); }}
        >
          <ChevronRightIcon size={12} />
        </button>
        <button
          type="button"
          className="chart-jump-pill-btn chart-jump-pill-live"
          data-jump-live=""
          aria-label="실시간으로 복귀"
          title={keyTitle("실시간으로 복귀", actionKeys, "jumpLive")}
          onClick={() => { activateCell(); setTooltipOpen(false); exitCellJumpMode(cellId); }}
        >
          {state.returningToLive ? <ReturnLiveIcon size={12} /> : <JumpEndIcon size={12} />}
          <span className="chart-jump-live-label">실시간</span>
        </button>
      </div>
      {tooltipOpen && !calOpen && (
        <Popover
          anchor={pillRef}
          placement="bottom"
          role="tooltip"
          id={tooltipId}
          focus={false}
          dismiss={false}
          restoreFocus={false}
          onClose={() => setTooltipOpen(false)}
          className="ui-tooltip chart-jump-tooltip"
        >
          <div className="chart-jump-tooltip-head">
            <span>{tooltipHead}</span>
          </div>
          <ul className="chart-jump-tooltip-list">
            {lines.map((line) => (
              <li key={line.text} data-tone={line.tone}>{line.text}</li>
            ))}
          </ul>
          <div className="chart-jump-tooltip-foot">날짜 클릭: 달력 선택 · 실시간 클릭: 오늘로 복귀</div>
        </Popover>
      )}
      {renderCalendar(dateBtnRef, state.date)}
    </>
  );
}
