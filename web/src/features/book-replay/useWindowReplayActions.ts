import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { barInterval } from "../../chart/crosshairSync";
import type { WindowId } from "../../layout/kinds";
import { kstMidnightUnix } from "../../replay/replayModel";
import { PHONE_SCOPE_KEY, type ReplayScopeKey, useReplayStore } from "../../stores/replay";
import { useUiStore } from "../../stores/ui";
import { useWindowReplayKey } from "../tick-replay/scope";
import { kstDateOf } from "./replay";

export interface WindowReplayActions {
  readonly exit: () => void;
  readonly jumpTo: (at: UnixSeconds) => void;
}

export function closeReplay(key: ReplayScopeKey): void {
  useReplayStore.getState().close(key);
  if (key === PHONE_SCOPE_KEY) useUiStore.getState().setBookReplay(false);
}

export function jumpReplayTo(key: ReplayScopeKey, at: UnixSeconds): void {
  const store = useReplayStore.getState();
  const replay = store.replays.get(key);
  if (replay === undefined) return;
  const date = kstDateOf(at);
  const dayStart = kstMidnightUnix(date);
  const secondOfDay = at - dayStart;
  if (replay.phase.kind === "tick") {
    if (replay.phase.target.date === date) replay.phase.engine?.seekSec(secondOfDay);
    return;
  }
  const minuteStart = dayStart + Math.floor(secondOfDay / 60) * 60;
  store.point(key, { symbol: replay.symbol, bar: barInterval(minuteStart as UnixSeconds, "1m"), close: replay.phase.pointed?.close ?? null });
}

export function useWindowReplayActions(code: SymbolCode | undefined, windowId: WindowId | undefined): WindowReplayActions | null {
  const key = useWindowReplayKey(windowId, code);
  return useMemo(
    () => (key === null ? null : { exit: () => closeReplay(key), jumpTo: (at: UnixSeconds) => jumpReplayTo(key, at) }),
    [key],
  );
}
