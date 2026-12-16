import { type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CellStatus } from "../../chart/ChartController";
import type { WindowId } from "../../layout/kinds";
import { hoverChartLeave, hoverChartMove } from "../../stores/chartHover";
import { useSelectionStore } from "../../stores/selection";
import { ChartCell } from "../grid/ChartCell";
import { CHART_RIGHT_PANEL_DOCK_MIN_WIDTH, ChartRightPanel } from "../indicator-command/ChartRightPanel";
import { PHONE_SCOPE_KEY, type ReplayScopeKey, useReplayStore } from "../../stores/replay";
import { hasBlockingLayer } from "../../ui/topLayer";
import { ChartReplayBar } from "../tick-replay/ChartReplayBar";
import { useWindowVisible } from "./windowVisibility";

function useReplayBarKey(cellId: WindowId): ReplayScopeKey | null {
  return useReplayStore((s) => {
    for (const replay of s.replays.values()) {
      if (replay.barCellId === cellId && replay.key !== PHONE_SCOPE_KEY) return replay.key;
    }
    return null;
  });
}

export function ChartWindow({ id }: { id: WindowId }) {
  const replayBarKey = useReplayBarKey(id);
  const [status, setStatus] = useState<CellStatus>({ kind: "loading" });
  const visible = useWindowVisible();
  const panelOpen = useSelectionStore((s) => s.chartRightPanels[id] !== undefined);
  const hostRef = useRef<HTMLDivElement>(null);
  const [hostWidth, setHostWidth] = useState(0);
  const choose = () => useSelectionStore.getState().setActiveCell(id);
  const hover = (event: PointerEvent<HTMLDivElement>) => {
    if (!visible || event.pointerType === "touch" || event.buttons !== 0 || hasBlockingLayer()) return;
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    hoverChartMove(id, event.clientY);
  };
  const leave = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    hoverChartLeave(id);
  };

  useEffect(() => {
    if (!visible) {
      hoverChartLeave(id);
      useSelectionStore.getState().clearHoveredCell(id);
    }
  }, [id, visible]);

  useEffect(() => () => {
    hoverChartLeave(id);
    useSelectionStore.getState().clearHoveredCell(id);
  }, [id]);

  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el || !panelOpen) return;
    const measure = () => setHostWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [panelOpen]);

  const panelOverlay = hostWidth > 0 && hostWidth < CHART_RIGHT_PANEL_DOCK_MIN_WIDTH;

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onPointerDownCapture={choose}
      onFocusCapture={choose}
    >
      <div
        ref={hostRef}
        data-chart-overlay-host
        className="relative flex min-h-0 min-w-0 flex-1"
        onPointerMoveCapture={hover}
        onPointerLeave={leave}
      >
        <ChartCell cellId={id} status={status} onStatus={setStatus} />
        <ChartRightPanel cellId={id} overlay={panelOverlay} />
      </div>
      {replayBarKey !== null && <ChartReplayBar replayKey={replayBarKey} />}
    </div>
  );
}
