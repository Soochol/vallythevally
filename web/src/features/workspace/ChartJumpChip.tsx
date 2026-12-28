import { type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import {
  isPastViewPeriod,
  jumpBadgeDateParts,
  jumpBadgeShortDate,
  jumpBadgeTooltipLines,
  type JumpBadgeState,
  UNADJUSTED_NOTE,
} from "../../chart/jumpBadge";
import type { WindowId } from "../../layout/kinds";
import { keyTitle } from "../../lib/hotkeys";
import { reducesMotion } from "../../lib/motion";
import { useJumpBadge, useJumpBadgeStore, useJumpCalendarOpen } from "../../stores/jumpBadge";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon, Icon } from "../../ui/icons";
import { useSlidingPlate } from "../overlay/slidingPlate";
import { exitCellJumpMode, jumpCellToDate, stepCellJumpDate } from "../jump/jumpDateAction";
import { Popover } from "../../ui/Popover";
import { getWorkspaceSurface } from "../surface/workspaceSurface";
import { JumpCalendar } from "./JumpCalendar";

function JumpEndIcon({ size = 12, className }: { size?: number; className?: string }) {
  return <Icon size={size} className={className} path="M4 12h12M11 7l5 5-5 5M20 5v14" />;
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

type CalendarTriggerState =
  | { readonly kind: "disabled"; readonly title: string }
  | { readonly kind: "ready"; readonly pressed: boolean; readonly expanded: boolean; readonly title: string };

function activateChartCell(cellId: WindowId) {
  if (getWorkspaceSurface().supportsWindowLayout) useSelectionStore.getState().setActiveCell(cellId);
}

export function CellJumpCalendar({ cellId, anchor, selectedDate }: { cellId: WindowId; anchor: RefObject<HTMLElement | null>; selectedDate: KstDate | null }) {
  const closeCalendar = useJumpBadgeStore((s) => s.closeCalendar);
  return <JumpCalendar anchor={anchor} selectedDate={selectedDate} onSelect={(date) => void jumpCellToDate(cellId, date)} onClose={closeCalendar} />;
}

export function ChartCalendarTrigger({ cellId, variant }: { cellId: WindowId; variant: "dock" | "window" }) {
  const state = useJumpBadge(cellId);
  const calOpen = useJumpCalendarOpen(cellId);
  const toggleCalendar = useJumpBadgeStore((s) => s.toggleCalendar);
  const actionKeys = useActionKeys();
  const period = useLayoutStore((s) => {
    const w = s.layout.windows.find((win) => win.id === cellId);
    return w?.kind === "chart" ? w.period : null;
  });
  const btnRef = useRef<HTMLButtonElement>(null);

  const triggerState: CalendarTriggerState =
    period === null || !isPastViewPeriod(period)
      ? { kind: "disabled", title: "분·일봉에서 쓸 수 있습니다" }
      : { kind: "ready", pressed: state !== null, expanded: calOpen, title: keyTitle("과거 날짜 선택", actionKeys, "jumpCalendar") };

  const triggerClass = variant === "dock" ? "dock-chart-settings phone:hidden" : "window-action window-chart-settings phone:hidden";
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={triggerClass}
        data-chart-control=""
        data-jump-cal-trigger={cellId}
        aria-label="과거 날짜 선택"
        aria-disabled={triggerState.kind === "disabled" ? "true" : undefined}
        aria-pressed={triggerState.kind === "ready" ? triggerState.pressed : undefined}
        aria-haspopup={triggerState.kind === "ready" ? "dialog" : undefined}
        aria-expanded={triggerState.kind === "ready" ? triggerState.expanded : undefined}
        title={triggerState.title}
        onPointerDown={(event) => {
          event.stopPropagation();
          if (triggerState.kind === "ready") activateChartCell(cellId);
        }}
        onClick={() => {
          if (triggerState.kind !== "ready" || state?.returningToLive) return;
          activateChartCell(cellId);
          toggleCalendar(cellId);
        }}
      >
        <CalendarIcon size={13} />
      </button>
      {calOpen && state === null && <CellJumpCalendar cellId={cellId} anchor={btnRef} selectedDate={null} />}
    </>
  );
}

type JumpChipVariant = "dock" | "window" | "phone";

const LEAVE_MS = 340;

const shownSide = (chip: HTMLElement) => chip.querySelector<HTMLElement>("[data-shown]");

interface HeldBadge {
  readonly cellId: WindowId;
  readonly state: JumpBadgeState;
}

export function ChartJumpChip({ cellId, variant = "dock" }: { cellId: WindowId; variant?: JumpChipVariant }) {
  const state = useJumpBadge(cellId);
  const [held, setHeld] = useState<HeldBadge | null>(null);
  if (state !== null && (held?.state !== state || held.cellId !== cellId)) setHeld({ cellId, state });
  const leaving = state === null && held !== null;
  const slidesAway = leaving && held.cellId === cellId && variant !== "phone";

  useLayoutEffect(() => {
    if (!leaving) return;
    if (!slidesAway || reducesMotion()) {
      setHeld(null);
      return;
    }
    const gone = setTimeout(() => setHeld(null), LEAVE_MS);
    return () => clearTimeout(gone);
  }, [leaving, slidesAway]);

  if (state !== null) return <JumpPill cellId={cellId} variant={variant} state={state} leaving={false} />;
  return slidesAway ? <JumpPill cellId={cellId} variant={variant} state={held.state} leaving /> : null;
}

function JumpPill({ cellId, variant, state, leaving }: { cellId: WindowId; variant: JumpChipVariant; state: JumpBadgeState; leaving: boolean }) {
  const calOpen = useJumpCalendarOpen(cellId);
  const toggleCalendar = useJumpBadgeStore((s) => s.toggleCalendar);
  const actionKeys = useActionKeys();

  const { box: pillRef, plate } = useSlidingPlate<HTMLDivElement>("x", shownSide);
  const dateBtnRef = useRef<HTMLButtonElement>(null);
  const pointerFocusRef = useRef(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const tooltipId = useId();

  const [turned, setTurned] = useState<{ readonly date: KstDate; readonly toward?: "earlier" | "later" }>({ date: state.date });
  if (turned.date !== state.date) setTurned({ date: state.date, toward: state.date > turned.date ? "later" : "earlier" });

  useEffect(() => {
    if (leaving || calOpen) setTooltipOpen(false);
  }, [leaving, calOpen]);

  const activateCell = () => activateChartCell(cellId);

  const dateParts = jumpBadgeDateParts(state.date);
  const lines = jumpBadgeTooltipLines(state);
  const hasUnadjusted = state.unadjustedDays.length > 0;
  const viewingShort = state.viewingDate && state.viewingDate !== state.date ? jumpBadgeShortDate(state.viewingDate) : null;
  const phone = variant === "phone";
  const towardLive = leaving || state.returningToLive;
  const pillClassName = phone ? "chart-jump-chip chart-jump-chip-phone" : "chart-jump-chip phone:hidden";
  const tooltipHead = dateParts.weekday ? `과거 보기 · ${state.date} (${dateParts.weekday})` : `과거 보기 · ${state.date}`;

  return (
    <>
      <div
        ref={pillRef}
        role={leaving ? undefined : "group"}
        aria-hidden={leaving || undefined}
        inert={leaving}
        className={pillClassName}
        data-size="xs"
        data-chart-control=""
        data-jump-chip={leaving ? undefined : cellId}
        data-leaving={leaving ? "" : undefined}
        data-receiving={state.receiving ? "" : undefined}
        data-returning={state.returningToLive ? "" : undefined}
        data-compare-hidden={state.compareHidden ? "" : undefined}
        data-unadjusted={hasUnadjusted ? "" : undefined}
        aria-label={leaving ? undefined : `과거 보기 ${state.date}`}
        onPointerDown={(event) => {
          event.stopPropagation();
          activateCell();
        }}
      >
        {!phone && <span ref={plate} className="chart-jump-plate" aria-hidden="true" />}
        <span className="chart-jump-past" data-shown={towardLive ? undefined : ""}>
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
            data-own-tooltip=""
            aria-label={`과거 보기 ${state.date} · 날짜 선택`}
            aria-haspopup="dialog"
            aria-expanded={calOpen}
            aria-describedby={tooltipOpen && !calOpen ? tooltipId : undefined}
            title={keyTitle("날짜 선택", actionKeys, "jumpCalendar")}
            onPointerDown={() => { pointerFocusRef.current = true; setTooltipOpen(false); }}
            onPointerUp={() => { pointerFocusRef.current = false; }}
            onPointerCancel={() => { pointerFocusRef.current = false; }}
            onMouseDown={() => { pointerFocusRef.current = true; setTooltipOpen(false); }}
            onMouseUp={() => { pointerFocusRef.current = false; }}
            onFocus={() => {
              const fromPointer = pointerFocusRef.current;
              pointerFocusRef.current = false;
              if (!fromPointer && !calOpen) setTooltipOpen(true);
            }}
            onBlur={() => { pointerFocusRef.current = false; setTooltipOpen(false); }}
            onClick={() => { pointerFocusRef.current = false; setTooltipOpen(false); if (state.returningToLive) return; activateCell(); toggleCalendar(cellId); }}
          >
            {phone && <RewindIcon size={12} />}
            <span key={state.date} className="chart-jump-date-text" data-turn={turned.toward}>
              <span className="chart-jump-date-full">{dateParts.full}</span>
              <span className="chart-jump-date-short" aria-hidden="true">{dateParts.compact}</span>
              <span className="chart-jump-date-xs" aria-hidden="true">{dateParts.narrow}</span>
              {dateParts.weekday && <span className="chart-jump-date-dow">{dateParts.weekday}</span>}
            </span>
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
        </span>
        <button
          type="button"
          className="chart-jump-pill-btn chart-jump-pill-live"
          data-shown={towardLive ? "" : undefined}
          data-jump-live=""
          aria-label="실시간으로 복귀"
          title={keyTitle("실시간으로 복귀", actionKeys, "jumpLive")}
          onClick={() => { activateCell(); setTooltipOpen(false); exitCellJumpMode(cellId); }}
        >
          {phone && state.returningToLive ? <ReturnLiveIcon size={12} /> : <JumpEndIcon size={12} className="chart-jump-live-icon" />}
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
      {calOpen && !leaving && <CellJumpCalendar cellId={cellId} anchor={dateBtnRef} selectedDate={state.date} />}
    </>
  );
}
