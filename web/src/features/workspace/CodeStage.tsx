import { useCallback } from "react";
import type { WindowId } from "../../layout/kinds";
import { touchWindow } from "../../stores/activeWindow";
import { useCodePanel } from "../../stores/codePanel";
import { holdCodeStage } from "../../stores/customIndicatorStage";
import { useLayoutStore, type WindowState } from "../../stores/layout";
import { ChartHeadLeadTools, ChartHeadTools } from "./ChartHeadTools";
import { WindowNameBadges } from "./windowHead";
import { WindowHeadSlotHost } from "./windowHeadSlot";
import "./codeStage.css";

function StageHead({ window }: { window: WindowState }) {
  if (window.kind === "chart") return (
    <div className="window-head" data-chart-control="">
      <WindowHeadSlotHost windowId={window.id} slot="title" stage />
      <ChartHeadLeadTools cellId={window.id} variant="window" />
      <span className="window-actions">
        <ChartHeadTools cellId={window.id} variant="window" />
      </span>
    </div>
  );
  return (
    <div className="window-head">
      <WindowHeadSlotHost windowId={window.id} slot="title" stage />
      <WindowNameBadges window={window} host="window" />
      <span className="window-actions" data-icon-tooltips="">
        <WindowHeadSlotHost windowId={window.id} slot="tools" stage />
      </span>
    </div>
  );
}

function Stage({ window }: { window: WindowState }) {
  const cellId: WindowId = window.id;
  const hold = useCallback((element: HTMLDivElement | null) => (element ? holdCodeStage(cellId, element) : undefined), [cellId]);
  return (
    <div className="code-stage phone:hidden" data-code-stage={cellId} data-window-id={cellId} onPointerDownCapture={() => touchWindow(cellId)}>
      <div className="window-surface" data-kind={window.kind}>
        <StageHead window={window} />
        <div ref={hold} className="code-stage-body" />
      </div>
    </div>
  );
}

export function CodeStage() {
  const beside = useCodePanel((s) => (s.target && s.target.kind !== "strategy" ? s.target.beside : null));
  const window = useLayoutStore((s) => s.layout.windows.find((held) => held.id === beside));
  return window ? <Stage key={window.id} window={window} /> : null;
}
