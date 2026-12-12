import { useMemo } from "react";
import { useBookReplayDay, useBookReplayDays, useBookReplayLockAvailable } from "../../api/bookReplay";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { useBookReplayPref, useUiStore } from "../../stores/ui";
import { projectTickReplayBook } from "../tick-replay/projections";
import { useTickReplayFrame, useTickReplayMatch } from "../tick-replay/scope";
import { clearBookReplayPointing } from "../../replay/pointScheduler";
import { REPLAY_REASON, replayView, todayRefreshDelayMs, type ReplayView } from "./replay";
import { useTodayReplayRefetch } from "./useTodayReplayRefetch";
import { useBookReplayEnabled, useWorkspaceReplayCursor } from "./useWorkspaceReplayCursor";

const LIVE_VIEW: ReplayView = { kind: "live" };

export { useBookReplayEnabled };

export function disableBookReplay(): void {
  useUiStore.getState().setBookReplay(false);
  clearBookReplayPointing();
}

export function useBookReplayOrderLock(code?: SymbolCode, windowId?: WindowId): boolean {
  const pref = useBookReplayPref();
  const bookLock = useBookReplayLockAvailable(pref);
  const tickMatch = useTickReplayMatch(windowId, code);
  return bookLock || tickMatch !== null;
}

export function useBookReplay(code: SymbolCode, windowId?: WindowId): ReplayView {
  const tickMatch = useTickReplayMatch(windowId, code);
  const tickFrame = useTickReplayFrame(tickMatch?.engine ?? null);
  const cursor = useWorkspaceReplayCursor(code, windowId);
  const pointed = tickMatch === null && cursor.kind === "pointed" ? cursor : null;

  const query = useBookReplayDay(code, pointed?.date ?? null, { enabled: pointed !== null });
  const days = useBookReplayDays(code, pointed !== null).data?.days;

  useTodayReplayRefetch(pointed, query, (data, currentPointed, nowSec, updatedAtMs, nowMs, intervalMs) =>
    todayRefreshDelayMs(data, currentPointed.bar, nowSec, updatedAtMs, nowMs, intervalMs),
  );

  return useMemo<ReplayView>(() => {
    if (tickMatch !== null) return projectTickReplayBook(tickMatch, tickFrame);
    if (cursor.kind === "live") return LIVE_VIEW;
    if (cursor.kind === "in_progress") return { kind: "none", reason: REPLAY_REASON.inProgress };
    if (query.data !== undefined) return replayView(query.data, cursor.bar, cursor.bar.end, days, cursor.today);
    if (query.isPending) return { kind: "none", reason: REPLAY_REASON.loading };
    return { kind: "none", reason: REPLAY_REASON.failed };
  }, [tickMatch, tickFrame, cursor, query.isPending, query.data, days]);
}
