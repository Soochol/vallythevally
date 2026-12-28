import { useCallback } from "react";
import type { WindowId } from "../../layout/kinds";
import { touchWindow } from "../../stores/activeWindow";
import { useCodePanel } from "../../stores/codePanel";
import { holdCodeStage } from "../../stores/customIndicatorStage";
import { ChartHeadLeadTools, ChartHeadTools } from "./ChartHeadTools";
import { WindowHeadSlotHost } from "./windowHeadSlot";
import "./codeStage.css";

function Stage({ cellId }: { cellId: WindowId }) {
  const hold = useCallback((element: HTMLDivElement | null) => (element ? holdCodeStage(cellId, element) : undefined), [cellId]);
  return (
    <div className="code-stage phone:hidden" data-code-stage={cellId} data-window-id={cellId} onPointerDownCapture={() => touchWindow(cellId)}>
      <div className="window-surface" data-kind="chart">
        <div className="window-head" data-chart-control="">
          <WindowHeadSlotHost windowId={cellId} slot="title" stage />
          <ChartHeadLeadTools cellId={cellId} variant="window" />
          <span className="window-actions">
            <ChartHeadTools cellId={cellId} variant="window" />
          </span>
        </div>
        <div ref={hold} className="code-stage-body" />
      </div>
    </div>
  );
}

export function CodeStage() {
  const cellId = useCodePanel((s) => (s.target && s.target.kind !== "strategy" ? s.target.beside : null));
  return cellId === null ? null : <Stage key={cellId} cellId={cellId} />;
}
