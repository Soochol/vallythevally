import { useEffect, useMemo } from "react";
import { useBookReplayDay, useBookReplayDays, useBookReplayLockAvailable, useBookReplayMeta } from "../../api/bookReplay";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { useBookReplayPref, useUiStore } from "../../stores/ui";
import { projectTickReplayBook } from "../tick-replay/projections";
import { useTickReplayFrame, useTickReplayMatch } from "../tick-replay/scope";
import { clearBookReplayPointing } from "../../replay/pointScheduler";
import { noteBookReplayAccessDenied } from "./orderLockNow";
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
  useEffect(() => noteBookReplayAccessDenied(pref && !bookLock), [pref, bookLock]);
  const tickMatch = useTickReplayMatch(windowId, code);
  return bookLock || tickMatch !== null;
}

export function useBookReplay(code: SymbolCode, windowId?: WindowId, dayPricesFromMeta = false): ReplayView {
  const tickMatch = useTickReplayMatch(windowId, code);
  const tickFrame = useTickReplayFrame(tickMatch?.engine ?? null);
  const cursor = useWorkspaceReplayCursor(code, windowId);
  const pointed = tickMatch === null && cursor.kind === "pointed" ? cursor : null;

  const query = useBookReplayDay(code, pointed?.date ?? null, { enabled: pointed !== null });
  const days = useBookReplayDays(code, pointed !== null).data?.days;
  const meta = useBookReplayMeta(code, pointed?.date ?? null, { enabled: dayPricesFromMeta && pointed !== null, isToday: pointed?.isToday }).data ?? null;

  useTodayReplayRefetch(pointed, query, (data, currentPointed, nowSec, updatedAtMs, nowMs, intervalMs) =>
    todayRefreshDelayMs(data, currentPointed.bar, nowSec, updatedAtMs, nowMs, intervalMs),
  );

  return useMemo<ReplayView>(() => {
    if (tickMatch !== null) return projectTickReplayBook(tickMatch, tickFrame);
    if (cursor.kind === "live") return LIVE_VIEW;
    if (cursor.kind === "in_progress") return { kind: "none", reason: REPLAY_REASON.inProgress, at: cursor.bar.end - 1 };
    if (query.data !== undefined) return replayView(query.data, cursor.bar, cursor.bar.end, days, cursor.today, meta);
    if (query.isPending) return { kind: "none", reason: REPLAY_REASON.loading, at: cursor.at };
    return { kind: "none", reason: REPLAY_REASON.failed, at: cursor.at };
  }, [tickMatch, tickFrame, cursor, query.isPending, query.data, days, meta]);
}
