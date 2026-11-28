import { useEffect, useId, useRef, useState } from "react";
import { jumpBadgeExtraCount, jumpBadgeLabel, jumpBadgeTooltipLines } from "../../chart/jumpBadge";
import type { WindowId } from "../../layout/kinds";
import { useJumpBadge } from "../../stores/jumpBadge";
import { controllerFor } from "../grid/controllers";
import { Popover } from "../overlay/Popover";

export function ChartJumpChip({ cellId, variant = "dock" }: { cellId: WindowId; variant?: "dock" | "window" | "phone" }) {
  const state = useJumpBadge(cellId);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const tooltipId = useId();

  useEffect(() => {
    if (state === null) setOpen(false);
  }, [state]);

  if (state === null) return null;

  const extraCount = jumpBadgeExtraCount(state);
  const lines = jumpBadgeTooltipLines(state);
  const label = jumpBadgeLabel(state);
  const hasUnadjusted = state.unadjustedDays.length > 0;
  const className = variant === "phone" ? "ui-chip chart-jump-chip chart-jump-chip-phone" : "ui-chip chart-jump-chip max-md:hidden";

  const exit = () => {
    setOpen(false);
    controllerFor(cellId)?.endJumpMode();
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={className}
        data-size="xs"
        data-tone="warning"
        data-chart-control=""
        data-jump-chip={cellId}
        data-receiving={state.receiving ? "" : undefined}
        data-compare-hidden={state.compareHidden ? "" : undefined}
        data-unadjusted={hasUnadjusted ? "" : undefined}
        aria-label={`과거 보기 ${state.date} · 실시간으로 복귀`}
        aria-describedby={open ? tooltipId : undefined}
        onPointerDown={(event) => event.stopPropagation()}
        onPointerEnter={() => setOpen(true)}
        onPointerLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={exit}
      >
        <span aria-hidden="true" className="chart-jump-chip-dot" />
        <span className="chart-jump-chip-label">{label}</span>
        {extraCount > 0 && <span aria-hidden="true" className="chart-jump-chip-extra">+{extraCount}</span>}
        <span aria-hidden="true" className="chart-jump-chip-close">×</span>
      </button>
      {open && (
        <Popover
          anchor={buttonRef}
          placement="bottom"
          role="tooltip"
          id={tooltipId}
          focus={false}
          dismiss={false}
          restoreFocus={false}
          onClose={() => setOpen(false)}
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
          <div className="chart-jump-tooltip-foot">클릭하여 오늘(실시간)으로 복귀</div>
        </Popover>
      )}
    </>
  );
}
