import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { BarInterval } from "../../chart/crosshairSync";
import { createPointedScheduler, POINTED_SCHEDULER_INTERVAL_MS, type PointSchedulerTimers } from "../../chart/pointedScheduler";
import type { WindowId } from "../../layout/kinds";
import { type PointedReplay, sameBar, useBookReplayStore } from "../../stores/bookReplay";

export const REPLAY_POINT_INTERVAL_MS = POINTED_SCHEDULER_INTERVAL_MS;
export type { PointSchedulerTimers };

interface ScheduledPointedReplay extends PointedReplay {
  readonly cellId?: WindowId | null;
}

const sameReplay = (a: ScheduledPointedReplay, b: ScheduledPointedReplay): boolean =>
  a.symbol === b.symbol && a.close === b.close && sameBar(a.bar, b.bar) && a.cellId === b.cellId;

export function createReplayPointScheduler(
  commit: (symbol: SymbolCode, bar: BarInterval, close: number | null, cellId?: WindowId | null) => void,
  current: () => ScheduledPointedReplay | null,
  intervalMs = REPLAY_POINT_INTERVAL_MS,
  timers?: PointSchedulerTimers,
) {
  const inner = createPointedScheduler<ScheduledPointedReplay>(
    (next) => commit(next.symbol, next.bar, next.close, next.cellId),
    current,
    sameReplay,
    intervalMs,
    timers,
  );
  return {
    push: (symbol: SymbolCode, bar: BarInterval, close: number | null = null, cellId?: WindowId | null) =>
      inner.push(cellId === undefined ? { symbol, bar, close } : { symbol, bar, close, cellId }),
    cancel: inner.cancel,
  };
}

export const replayPointScheduler = createReplayPointScheduler(
  (symbol, bar, close, cellId) => useBookReplayStore.getState().point(symbol, bar, close, cellId),
  () => {
    const { pointed, pointedCellId } = useBookReplayStore.getState();
    return pointed === null ? null : { ...pointed, cellId: pointedCellId };
  },
);

useBookReplayStore.subscribe((state, prev) => {
  if (prev.pointed !== null && state.pointed === null) replayPointScheduler.cancel();
});

export function clearBookReplayPointing(): void {
  replayPointScheduler.cancel();
  useBookReplayStore.getState().clear();
}
