import { type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import { jumpBadgeWeekday } from "../../chart/jumpBadge";
import type { WindowId } from "../../layout/kinds";
import { useJumpBadge, useJumpBadgeStore, useJumpCalendarOpen } from "../../stores/jumpBadge";
import { useMatchedDay } from "../../stores/matchedDay";
import { bookReplayAvailable, useBookReplayAccess } from "../../api/bookReplay";
import { useSymbolInfo } from "../../api/queries";
import { isIndexCode, isMinutePeriod } from "../../lib/symbol";
import { useCell, useLayoutStore } from "../../stores/layout";
import { passVisitorGate, useVisitorRealtimeClosed } from "../../stores/visitorGate";
import { isReplayPlaying, useReplayStore } from "../../stores/replay";
import { useSelectionStore } from "../../stores/selection";
import { keyTitle } from "../../lib/hotkeys";
import { useActionKeys } from "../../stores/ui";
import { ClockIcon, CloseIcon, MoreIcon } from "../../ui/icons";
import { clearCellMatchedDay } from "../jump/matchedDayAction";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { registerReplayToggle } from "./windowKeyTargets";
import { closeReplay } from "../book-replay/useWindowReplayActions";
import { replayBlockedGroupSymbol, replayBlockedReason, scopeKeyOfChart } from "../tick-replay/scope";
import { useSimilarWindowForCell } from "../similar/linkedSimilar";
import { resolveChartHeadLayout } from "./chartHeadLayout";
import { CellJumpCalendar, ChartCalendarTrigger, ChartJumpChip } from "./ChartJumpChip";
import { ChartPeriodPicker } from "./ChartPeriodPicker";
import { ChartSettingsButton } from "./ChartSettingsButton";

function useWindowWidth(probe: RefObject<HTMLElement | null>, enabled = true): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!enabled) return;
    const box =
      probe.current?.closest<HTMLElement>(".window-frame, .dock-group")
      ?? probe.current?.closest<HTMLElement>(".window-surface");
    if (!box) return;
    const read = () => {
      const measured = Math.round(box.getBoundingClientRect().width) || box.offsetWidth || box.clientWidth;
      setWidth(measured > 0 ? measured : null);
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(box);
    return () => observer.disconnect();
  }, [probe, enabled]);
  return enabled ? width : null;
}

function useChartHeadLayout(probe: RefObject<HTMLElement | null>, cellId: WindowId, variant: "dock" | "window", observeWidth = true) {
  const pastView = useJumpBadge(cellId) !== null;
  const matchedDay = useMatchedDay(cellId);
  const visibleMatchedDay = pastView ? null : matchedDay;
  const hasSimilar = useSimilarWindowForCell(cellId) !== null;
  const replayNeedsLogin = useVisitorRealtimeClosed();
  const replayAvailable = bookReplayAvailable(useBookReplayAccess(!replayNeedsLogin));
  const replaySlot = replayNeedsLogin || replayAvailable;
  const width = useWindowWidth(probe, observeWidth);
  const input = {
    width,
    variant,
    pastView,
    matchedDay: visibleMatchedDay !== null,
    hasSimilar,
    hasReplaySlot: replaySlot,
  };
  return { layout: resolveChartHeadLayout(input), pastView, visibleMatchedDay, hasSimilar, replaySlot };
}

type ReplayToggleState =
  | { readonly kind: "hidden" }
  | { readonly kind: "unavailable"; readonly reason: string }
  | { readonly kind: "blocked"; readonly reason: string }
  | { readonly kind: "ready"; readonly barHere: boolean; readonly playing: boolean; readonly hasOtherBar: boolean };

function resolveReplayToggleState(args: {
  slotAvailable: boolean;
  symbol: string;
  period: Parameters<typeof isMinutePeriod>[0];
  blockedReason: string | null;
  barCellId: WindowId | null;
  cellId: WindowId;
  playing: boolean;
}): ReplayToggleState {
  if (!args.slotAvailable) return { kind: "hidden" };
  if (isIndexCode(args.symbol)) return { kind: "unavailable", reason: "종목 분봉에서 쓸 수 있습니다" };
  if (!isMinutePeriod(args.period)) return { kind: "unavailable", reason: "분봉에서 쓸 수 있습니다" };
  if (args.blockedReason !== null) return { kind: "blocked", reason: args.blockedReason };
  return {
    kind: "ready",
    barHere: args.barCellId === args.cellId,
    playing: args.playing,
    hasOtherBar: args.barCellId !== null && args.barCellId !== args.cellId,
  };
}

function replayToggleTitle(state: Exclude<ReplayToggleState, { readonly kind: "hidden" }>): string {
  switch (state.kind) {
    case "unavailable":
    case "blocked":
      return state.reason;
    case "ready":
      if (state.barHere) return "호가 복기 끄기";
      return state.hasOtherBar ? "호가 복기 막대를 이 차트로 옮기기" : "호가 복기 켜기";
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}

function useReplayToggle(cellId: WindowId, slotAvailable: boolean): { readonly state: ReplayToggleState; press(): void } {
  const cell = useCell(cellId);
  const key = useLayoutStore((s) => scopeKeyOfChart(s.layout, cellId));
  const barCellId = useReplayStore((s) => s.replays.get(key)?.barCellId ?? null);
  const playing = useReplayStore((s) => {
    const replay = s.replays.get(key);
    return replay?.barCellId === cellId && isReplayPlaying(replay);
  });
  const eligible = slotAvailable && !isIndexCode(cell.symbol) && isMinutePeriod(cell.period);
  const blockedGroupCode = useLayoutStore((s) => replayBlockedGroupSymbol(s.layout, cellId, s.groupSymbols, s.lockedWindows));
  const blockedGroupInfo = useSymbolInfo(eligible ? blockedGroupCode : null);
  const blockedReason = blockedGroupCode === null ? null : replayBlockedReason(blockedGroupInfo.data?.name ?? blockedGroupCode);

  const state = resolveReplayToggleState({
    slotAvailable,
    symbol: cell.symbol,
    period: cell.period,
    blockedReason,
    barCellId,
    cellId,
    playing,
  });

  const toggle = (barHere: boolean) => {
    if (!passVisitorGate("replay")) return;
    const store = useReplayStore.getState();
    if (barHere) {
      closeReplay(key);
      return;
    }
    if (barCellId === null) store.open(key, cellId, cell.symbol);
    else store.moveBar(key, cellId);
    store.touch(key);
    useSelectionStore.getState().setActiveCell(cellId);
  };

  const press = () => {
    if (state.kind === "blocked" || state.kind === "unavailable") useSelectionStore.getState().showToast(state.reason);
    else if (state.kind === "ready") toggle(state.barHere);
  };

  return { state, press };
}

function ReplayToggleKey({ cellId, slotAvailable }: { cellId: WindowId; slotAvailable: boolean }) {
  const { press } = useReplayToggle(cellId, slotAvailable);
  const latest = useRef(press);
  latest.current = press;
  useEffect(() => registerReplayToggle(cellId, () => latest.current()), [cellId]);
  return null;
}

function ChartReplayToggle({ cellId, variant, slotAvailable }: { cellId: WindowId; variant: "dock" | "window"; slotAvailable: boolean }) {
  const { state, press } = useReplayToggle(cellId, slotAvailable);
  const keys = useActionKeys();
  if (state.kind === "hidden") return null;

  return (
    <button
      type="button"
      className={variant === "dock" ? "dock-chart-settings phone:hidden" : "window-action window-chart-settings phone:hidden"}
      data-testid="chart-replay-toggle"
      data-clock-spin={state.kind === "ready" && state.barHere ? (state.playing ? "playing" : "active") : undefined}
      data-head-on={state.kind === "ready" && state.barHere ? "" : undefined}
      aria-label="호가 복기"
      aria-pressed={state.kind === "ready" ? state.barHere : undefined}
      aria-disabled={state.kind === "ready" ? undefined : "true"}
      title={state.kind === "ready" ? keyTitle(replayToggleTitle(state), keys, "bookReplay") : replayToggleTitle(state)}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        if (state.kind === "unavailable") return;
        press();
        if (state.kind === "ready" && event.detail > 0) event.currentTarget.blur();
      }}
    >
      <ClockIcon size={14} />
    </button>
  );
}

function matchedDayChipLabel(date: KstDate): string {
  const weekday = jumpBadgeWeekday(date);
  return weekday ? `매칭일 ${date} ${weekday}` : `매칭일 ${date}`;
}

function ChartMatchedDayChip({ cellId, date }: { cellId: WindowId; date: KstDate }) {
  const label = matchedDayChipLabel(date);
  return (
    <span
      className="inline-flex flex-none items-center gap-1 h-[var(--ctl-s)] pl-2 pr-0 rounded-m bg-raised text-text-2 text-xs font-medium leading-none whitespace-nowrap tabular-nums phone:hidden"
      data-chart-control=""
      data-matched-day={date}
      data-matched-day-chip={cellId}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <span>{label}</span>
      <button
        type="button"
        className="inline-flex flex-none items-center justify-center h-full px-1 rounded-m text-text-3 hover:bg-hover hover:text-text"
        data-matched-day-close={cellId}
        aria-label="매칭일 표시 닫기"
        title="매칭일 표시 닫기"
        onClick={() => clearCellMatchedDay(cellId, { returnToLatest: true })}
      >
        <CloseIcon size={12} />
      </button>
    </span>
  );
}

export function ChartHeadLeadTools({ cellId, variant }: { cellId: WindowId; variant: "dock" | "window" }) {
  const root = useRef<HTMLSpanElement>(null);
  const { visibleMatchedDay } = useChartHeadLayout(root, cellId, variant, false);
  return (
    <span ref={root} className="head-lead-tools">
      <ChartJumpChip cellId={cellId} variant={variant} />
      {visibleMatchedDay !== null && <ChartMatchedDayChip cellId={cellId} date={visibleMatchedDay} />}
    </span>
  );
}

export function ChartHeadTools({ cellId, variant }: { cellId: WindowId; variant: "dock" | "window" }) {
  const root = useRef<HTMLSpanElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const calendarOpen = useJumpCalendarOpen(cellId);
  const closeCalendar = useJumpBadgeStore((s) => s.closeCalendar);
  const { layout, pastView, replaySlot } = useChartHeadLayout(root, cellId, variant);
  const { state: replay } = useReplayToggle(cellId, replaySlot);
  const replayHere = replay.kind === "ready" && replay.barHere;
  const [open, setOpen] = useState(false);
  const folded = layout.tools !== "inline";
  const menuOpen = folded && open;
  const calendarFolded = folded && !pastView;
  useEffect(() => {
    if (!folded) setOpen(false);
  }, [folded]);
  return (
    <span ref={root} className="head-tools">
      <ChartPeriodPicker cellId={cellId} display={layout.period} />
      <ReplayToggleKey cellId={cellId} slotAvailable={replaySlot} />
      {!folded ? (
        <>
          {layout.period === "expanded" && <span aria-hidden="true" className="head-tools-sep phone:hidden" />}
          <ChartReplayToggle cellId={cellId} variant={variant} slotAvailable={replaySlot} />
          <ChartCalendarTrigger cellId={cellId} variant={variant} />
          <ChartSettingsButton cellId={cellId} variant={variant} />
        </>
      ) : (
        <>
          <button
            ref={more}
            type="button"
            className={variant === "dock" ? "dock-head-more head-more phone:hidden" : "window-action head-more phone:hidden"}
            data-testid="chart-head-more"
            data-chart-panel-more={cellId}
            data-head-on={replayHere ? "" : undefined}
            aria-label="차트 도구"
            title="창이 좁아 접은 차트 도구"
            aria-haspopup="true"
            aria-expanded={menuOpen || (calendarFolded && calendarOpen)}
            aria-controls={menuOpen ? listId : undefined}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => (calendarFolded && calendarOpen && !menuOpen ? closeCalendar() : setOpen((now) => !now))}
          >
            <MoreIcon size={14} />
          </button>
          {menuOpen ? (
            <Popover
              id={listId}
              anchor={more}
              placement="bottom"
              role="group"
              aria-label="차트 도구"
              className="head-tools-list"
              data-testid="chart-head-tools"
              onPointerDown={(event) => event.stopPropagation()}
              onClose={() => setOpen(false)}
            >
              <PopoverFrame head={{ title: "차트 도구" }}>
                <div className="head-tools-row" data-icon-tooltips="">
                  <ChartReplayToggle cellId={cellId} variant={variant} slotAvailable={replaySlot} />
                  <ChartCalendarTrigger cellId={cellId} variant={variant} />
                  <ChartSettingsButton cellId={cellId} variant={variant} onToggle={() => setOpen(false)} />
                </div>
              </PopoverFrame>
            </Popover>
          ) : calendarFolded && calendarOpen && <CellJumpCalendar cellId={cellId} anchor={more} selectedDate={null} />}
        </>
      )}
    </span>
  );
}
