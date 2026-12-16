import { type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { isPastViewPeriod } from "../../chart/jumpBadge";
import type { WindowId } from "../../layout/kinds";
import { WINDOW_WIDTH_STEPS } from "../../layout/windowSteps";
import { useJumpBadge, useJumpBadgeStore, useJumpCalendarOpen } from "../../stores/jumpBadge";
import { bookReplayAvailable, useBookReplayAccess } from "../../api/bookReplay";
import { isIndexCode, isMinutePeriod } from "../../lib/symbol";
import { useCell, useLayoutStore } from "../../stores/layout";
import { useReplayStore } from "../../stores/replay";
import { useSelectionStore } from "../../stores/selection";
import { useChartSettingsModified } from "../chart-settings/ChartSettingsDialog";
import { ClockIcon, MoreIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { closeReplay } from "../book-replay/useWindowReplayActions";
import { scopeKeyOfChart } from "../tick-replay/scope";
import { useSimilarWindowForCell } from "../similar/linkedSimilar";
import { SimilarChartHeadTools } from "../similar/SimilarChartHeadTools";
import { CellJumpCalendar, ChartJumpChip } from "./ChartJumpChip";
import { ChartSettingsButton } from "./ChartSettingsButton";

const WINDOW_BOX = ".window-surface, .dock-group";

function useNarrowWindow(probe: RefObject<HTMLElement | null>): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const box = probe.current?.closest<HTMLElement>(WINDOW_BOX);
    if (!box) return;
    const read = () => setNarrow(box.clientWidth < WINDOW_WIDTH_STEPS.W2);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(box);
    return () => observer.disconnect();
  }, [probe]);
  return narrow;
}

function ChartReplayToggle({ cellId, variant }: { cellId: WindowId; variant: "dock" | "window" }) {
  const cell = useCell(cellId);
  const available = bookReplayAvailable(useBookReplayAccess());
  const key = useLayoutStore((s) => scopeKeyOfChart(s.layout, cellId));
  const barCellId = useReplayStore((s) => s.replays.get(key)?.barCellId ?? null);
  if (!available || !isMinutePeriod(cell.period) || isIndexCode(cell.symbol)) return null;
  const barHere = barCellId === cellId;
  const toggle = () => {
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
  const title = barHere ? "호가 복기 끄기" : barCellId === null ? "호가 복기 켜기" : "호가 복기 막대를 이 차트로 옮기기";
  return (
    <button
      type="button"
      className={variant === "dock" ? "dock-chart-settings phone:hidden" : "window-action window-chart-settings phone:hidden"}
      data-testid="chart-replay-toggle"
      aria-label="호가 복기"
      aria-pressed={barHere}
      title={title}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        toggle();
        if (event.detail > 0) event.currentTarget.blur();
      }}
    >
      <ClockIcon size={14} />
    </button>
  );
}

export function ChartHeadTools({ cellId, variant }: { cellId: WindowId; variant: "dock" | "window" }) {
  const root = useRef<HTMLSpanElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const cell = useCell(cellId);
  const settingsModified = useChartSettingsModified(cell);
  const pastView = useJumpBadge(cellId) !== null;
  const calendarOpen = useJumpCalendarOpen(cellId);
  const closeCalendar = useJumpBadgeStore((s) => s.closeCalendar);
  const hasSimilar = useSimilarWindowForCell(cellId) !== null;
  const narrow = useNarrowWindow(root);
  const [open, setOpen] = useState(false);
  const foldAll = narrow && !pastView && (isPastViewPeriod(cell.period) || hasSimilar);
  const foldExtras = narrow && pastView;
  const folded = foldAll || foldExtras;
  if (!folded && open) setOpen(false);
  const tools = (
    <>
      <SimilarChartHeadTools cellId={cellId} />
      <ChartReplayToggle cellId={cellId} variant={variant} />
      {!foldExtras && <ChartJumpChip cellId={cellId} variant={variant} />}
      <ChartSettingsButton cellId={cellId} variant={variant} />
    </>
  );
  if (!folded) return <span ref={root} className="head-tools">{tools}</span>;
  return (
    <span ref={root} className="head-tools">
      {foldExtras && <ChartJumpChip cellId={cellId} variant={variant} />}
      <button ref={more} type="button" className={variant === "dock" ? "dock-head-more head-more phone:hidden" : "window-action head-more phone:hidden"} data-testid="chart-head-more" data-modified={settingsModified ? "true" : undefined} aria-label="차트 도구" title="창이 좁아 접은 차트 도구" aria-haspopup="true" aria-expanded={open || (!foldExtras && calendarOpen)} aria-controls={open ? listId : undefined} onPointerDown={(event) => event.stopPropagation()} onClick={() => (!foldExtras && calendarOpen && !open ? closeCalendar() : setOpen(!open))}>
        <MoreIcon size={14} />
        <span aria-hidden="true" className="dock-chart-settings-dot" />
      </button>
      {open ? (
        <Popover id={listId} anchor={more} placement="bottom" role="group" aria-label="차트 도구" className="head-tools-list" data-testid="chart-head-tools" onPointerDown={(event) => event.stopPropagation()} onClose={() => setOpen(false)}>
          {tools}
        </Popover>
      ) : !foldExtras && calendarOpen && <CellJumpCalendar cellId={cellId} anchor={more} selectedDate={null} />}
    </span>
  );
}
