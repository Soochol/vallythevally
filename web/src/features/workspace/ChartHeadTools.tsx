import { useEffect, useId, useRef, useState } from "react";
import type { WindowId } from "../../layout/kinds";
import { useJumpCalendarOpen } from "../../stores/jumpBadge";
import { MoreIcon } from "../icons";
import { ChartJumpChip } from "./ChartJumpChip";
import { ChartSettingsButton } from "./ChartSettingsButton";

export function ChartHeadTools({ cellId, variant }: { cellId: WindowId; variant: "dock" | "window" }) {
  const [open, setOpen] = useState(false);
  const calendarOpen = useJumpCalendarOpen(cellId);
  const root = useRef<HTMLSpanElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const listId = useId();
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || root.current?.contains(target) || target.closest("[popover]")) return;
      setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (root.current?.contains(document.activeElement)) more.current?.focus();
      setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);
  const shown = open || calendarOpen;
  return (
    <span ref={root} className="head-tools" data-open={shown ? "" : undefined}>
      <button ref={more} type="button" className={variant === "dock" ? "dock-chart-settings head-more phone:hidden" : "window-action head-more phone:hidden"} data-testid="chart-head-more" aria-label="차트 도구" title="창이 좁아 접은 차트 도구" aria-expanded={shown} aria-controls={listId} onPointerDown={(event) => event.stopPropagation()} onClick={() => setOpen(!shown)}>
        <MoreIcon size={14} />
      </button>
      <span id={listId} className="head-tools-list" data-testid="chart-head-tools" onPointerDown={(event) => event.stopPropagation()}>
        <ChartJumpChip cellId={cellId} variant={variant} />
        <ChartSettingsButton cellId={cellId} variant={variant} />
      </span>
    </span>
  );
}
