import { type RefObject, useEffect, useId, useRef, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import { jumpBadgeExtraCount, jumpBadgeLabel, jumpBadgeShortDate, jumpBadgeTooltipLines } from "../../chart/jumpBadge";
import { isIntraday } from "../../chart/time";
import type { WindowId } from "../../layout/kinds";
import { keyTitle } from "../../lib/hotkeys";
import { useJumpBadge, useJumpBadgeStore, useJumpCalendarOpen } from "../../stores/jumpBadge";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon } from "../icons";
import { exitCellJumpMode, jumpCellToDate, stepCellJumpDate } from "../jump/jumpDateAction";
import { Popover } from "../overlay/Popover";
import { JumpCalendar } from "./JumpCalendar";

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

  const activateCell = () => useSelectionStore.getState().setActiveCell(cellId);

  const renderCalendar = (anchor: RefObject<HTMLElement | null>, selectedDate: KstDate | null) =>
    calOpen ? <CellJumpCalendar cellId={cellId} anchor={anchor} selectedDate={selectedDate} /> : null;

  if (state === null) {
    if (variant !== "phone" && period !== null && isIntraday(period)) {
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
    if (!calOpen) return null;
    return (
      <>
        <span ref={fallbackAnchorRef} className="chart-jump-anchor" />
        {renderCalendar(fallbackAnchorRef, null)}
      </>
    );
  }

  const extraCount = jumpBadgeExtraCount(state);
  const lines = jumpBadgeTooltipLines(state);
  const label = jumpBadgeLabel(state);
  const hasUnadjusted = state.unadjustedDays.length > 0;
  const viewingShort = state.viewingDate && state.viewingDate !== state.date ? jumpBadgeShortDate(state.viewingDate) : null;
  const pillClassName = variant === "phone" ? "chart-jump-chip chart-jump-chip-phone" : "chart-jump-chip phone:hidden";

  return (
    <>
      <div
        ref={pillRef}
        role="group"
        className={pillClassName}
        data-size="xs"
        data-tone="warning"
        data-chart-control=""
        data-jump-chip={cellId}
        data-receiving={state.receiving ? "" : undefined}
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
          onClick={() => { activateCell(); void stepCellJumpDate(cellId, -1); }}
        >
          <ChevronLeftIcon size={12} />
        </button>
        <span aria-hidden="true" className="chart-jump-pill-sep" />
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
          onClick={() => { activateCell(); setTooltipOpen(false); toggleCalendar(cellId); }}
        >
          <span aria-hidden="true" className="chart-jump-chip-dot" />
          <CalendarIcon size={11} />
          <span className="chart-jump-chip-label">{label}</span>
          {viewingShort && <span className="chart-jump-pill-viewing" data-jump-viewing="">· {viewingShort}</span>}
          {extraCount > 0 && <span aria-hidden="true" className="chart-jump-chip-extra">+{extraCount}</span>}
        </button>
        <span aria-hidden="true" className="chart-jump-pill-sep" />
        <button
          type="button"
          className="chart-jump-pill-btn chart-jump-pill-step"
          data-jump-next=""
          aria-label="다음 거래일"
          title={keyTitle("다음 거래일", actionKeys, "jumpNextDay")}
          onClick={() => { activateCell(); void stepCellJumpDate(cellId, 1); }}
        >
          <ChevronRightIcon size={12} />
        </button>
        <span aria-hidden="true" className="chart-jump-pill-sep" />
        <button
          type="button"
          className="chart-jump-pill-btn chart-jump-pill-live"
          data-jump-live=""
          aria-label="실시간으로 복귀"
          title={keyTitle("실시간으로 복귀", actionKeys, "jumpLive")}
          onClick={() => { activateCell(); setTooltipOpen(false); exitCellJumpMode(cellId); }}
        >
          <span aria-hidden="true" className="chart-jump-live-dot" />
          <span>실시간</span>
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
            <span aria-hidden="true" className="chart-jump-chip-dot" />
            <span>과거 보기 · {state.date}</span>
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
