import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { barInterval } from "../../chart/crosshairSync";
import type { WindowId } from "../../layout/kinds";
import { kstMidnightUnix } from "../../replay/replayModel";
import { useBookReplayStore } from "../../stores/bookReplay";
import { useLayoutStore } from "../../stores/layout";
import { exitActiveReplay, useTickReplayStore } from "../../stores/tickReplay";
import { matchesTickReplayWindow } from "../tick-replay/scope";
import { useBookReplayOrderLock } from "./useBookReplay";

export interface WindowReplayActions {
  readonly exit: () => void;
  readonly jumpTo: (at: UnixSeconds) => void;
}

const SECONDS_PER_MINUTE = 60;

function jumpReplayTo(code: SymbolCode, windowId: WindowId, at: UnixSeconds): void {
  const tick = useTickReplayStore.getState().state;
  if (tick.kind === "active" && matchesTickReplayWindow(useLayoutStore.getState().layout, windowId, code, tick.target)) {
    const dayStart = tick.session?.dayStartUnix ?? kstMidnightUnix(tick.target.date);
    tick.engine?.seekSec(at - dayStart);
    return;
  }
  useBookReplayStore.getState().point(code, barInterval(at - (at % SECONDS_PER_MINUTE), "1m"), null);
}

export function useWindowReplayActions(code: SymbolCode, windowId: WindowId): WindowReplayActions | null {
  const applies = useBookReplayOrderLock(code, windowId);
  return useMemo(
    () => (applies ? { exit: exitActiveReplay, jumpTo: (at: UnixSeconds) => jumpReplayTo(code, windowId, at) } : null),
    [applies, code, windowId],
  );
}
