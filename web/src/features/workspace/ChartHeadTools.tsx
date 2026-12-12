import { type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { isPastViewPeriod } from "../../chart/jumpBadge";
import type { WindowId } from "../../layout/kinds";
import { WINDOW_WIDTH_STEPS } from "../../layout/windowSteps";
import { useJumpBadge, useJumpBadgeStore, useJumpCalendarOpen } from "../../stores/jumpBadge";
import { useCell } from "../../stores/layout";
import { useChartSettingsModified } from "../chart-settings/ChartSettingsDialog";
import { MoreIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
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
