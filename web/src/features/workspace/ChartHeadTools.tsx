import { useEffect, useId, useRef, useState } from "react";
import type { WindowId } from "../../layout/kinds";
import { MoreIcon } from "../icons";
import { ChartJumpChip } from "./ChartJumpChip";
import { ChartSettingsButton } from "./ChartSettingsButton";

export function ChartHeadTools({ cellId, variant }: { cellId: WindowId; variant: "dock" | "window" }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const listId = useId();
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || root.current?.contains(target) || target.closest("[popover]")) return;
      setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);
  return (
    <span ref={root} className="head-tools" data-open={open ? "" : undefined}>
      <button type="button" className={variant === "dock" ? "dock-chart-settings head-more phone:hidden" : "window-action head-more phone:hidden"} data-testid="chart-head-more" aria-label="차트 도구" title="창이 좁아 접은 차트 도구" aria-expanded={open} aria-controls={listId} onPointerDown={(event) => event.stopPropagation()} onClick={() => setOpen((was) => !was)}>
        <MoreIcon size={14} />
      </button>
      <span id={listId} className="head-tools-list" data-testid="chart-head-tools">
        <ChartJumpChip cellId={cellId} variant={variant} />
        <ChartSettingsButton cellId={cellId} variant={variant} />
      </span>
    </span>
  );
}
