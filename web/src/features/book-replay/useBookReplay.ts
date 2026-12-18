import { useMemo } from "react";
import { useBookReplayDay, useBookReplayDays, useBookReplayMeta } from "../../api/bookReplay";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { isReplayPlaying, type ReplayScopeKey, useReplayStore } from "../../stores/replay";
import { projectTickReplayBook, sameBookFrame } from "../tick-replay/projections";
import { resolveOrderLockKey, useTickReplayFrame, useTickReplayMatch } from "../tick-replay/scope";
import { isPhoneSurface, useIsPhoneSurface } from "../surface/surfacePort";
import { REPLAY_REASON, replayView, todayRefreshDelayMs, type ReplayView } from "./replay";
import { useTodayReplayRefetch } from "./useTodayReplayRefetch";
import { closeReplay } from "./useWindowReplayActions";
import { useBookReplayEnabled, useWorkspaceReplayCursor } from "./useWorkspaceReplayCursor";

const LIVE_VIEW: ReplayView = { kind: "live" };

export { useBookReplayEnabled };

function orderLockKeyNow(code: SymbolCode, windowId: WindowId): ReplayScopeKey | null {
  return resolveOrderLockKey(useLayoutStore.getState().layout, useReplayStore.getState().replays, windowId, code, isPhoneSurface());
}

function useOrderLockKey(code?: SymbolCode, windowId?: WindowId): ReplayScopeKey | null {
  const layout = useLayoutStore((s) => s.layout);
  const phone = useIsPhoneSurface();
  return useReplayStore((s) => resolveOrderLockKey(layout, s.replays, windowId, code, phone));
}

export function useBookReplayOrderLock(code?: SymbolCode, windowId?: WindowId): boolean {
  return useOrderLockKey(code, windowId) !== null;
}

export function useBookReplayOrderLockPlaying(code?: SymbolCode, windowId?: WindowId): boolean {
  const key = useOrderLockKey(code, windowId);
  return useReplayStore((s) => key !== null && isReplayPlaying(s.replays.get(key)));
}

export function isOrderLockedNow(code: SymbolCode, windowId: WindowId): boolean {
  return orderLockKeyNow(code, windowId) !== null;
}

export function exitOrderLock(code: SymbolCode, windowId: WindowId): void {
  const key = orderLockKeyNow(code, windowId);
  if (key !== null) closeReplay(key);
}

export function useBookReplay(code: SymbolCode, windowId?: WindowId, dayPricesFromMeta = false): ReplayView {
  const tickMatch = useTickReplayMatch(windowId, code);
  const tickFrame = useTickReplayFrame(tickMatch?.engine ?? null, sameBookFrame);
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
