import { type PointerEvent, useEffect, useState } from "react";
import type { CellStatus } from "../../chart/ChartController";
import type { WindowId } from "../../layout/kinds";
import { useSelectionStore } from "../../stores/selection";
import { ChartCell } from "../grid/ChartCell";
import { IndicatorWindowSlot } from "../indicator-command/IndicatorWindowSlot";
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
  const choose = () => useSelectionStore.getState().setActiveCell(id);
  const hover = (event: PointerEvent<HTMLDivElement>) => {
    if (!visible || event.pointerType === "touch" || event.buttons !== 0 || hasBlockingLayer()) return;
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    useSelectionStore.getState().setHoveredCell(id);
  };
  const leave = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    useSelectionStore.getState().clearHoveredCell(id);
  };

  useEffect(() => {
    if (!visible) useSelectionStore.getState().clearHoveredCell(id);
  }, [id, visible]);

  useEffect(() => () => {
    useSelectionStore.getState().clearHoveredCell(id);
  }, [id]);

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onPointerDownCapture={choose}
      onFocusCapture={choose}
    >
      <div
        data-chart-overlay-host
        className="relative flex min-h-0 min-w-0 flex-1"
        onPointerMoveCapture={hover}
        onPointerLeave={leave}
      >
        <ChartCell cellId={id} status={status} onStatus={setStatus} />
        {visible && <IndicatorWindowSlot cellId={id} />}
      </div>
      {replayBarKey !== null && <ChartReplayBar replayKey={replayBarKey} />}
    </div>
  );
}
