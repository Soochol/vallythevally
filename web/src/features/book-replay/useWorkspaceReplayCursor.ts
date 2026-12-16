import { useDeferredValue, useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { barInterval, type BarInterval } from "../../chart/crosshairSync";
import type { WindowId } from "../../layout/kinds";
import { serverNow, useServerClock } from "../../api/serverClock";
import { kstMidnightUnix } from "../../replay/replayModel";
import type { PointedReplay } from "../../stores/replay";
import { useTickReplayPrice, useWindowReplay, useWindowReplayKey } from "../tick-replay/scope";
import { secondOfDay } from "../../feed/tradeTape";
import { kstDateOf } from "./replay";

export type WorkspaceReplayCursor =
  | { readonly kind: "live" }
  | { readonly kind: "in_progress"; readonly bar: BarInterval; readonly date: string }
  | {
      readonly kind: "pointed";
      readonly symbol: SymbolCode;
      readonly bar: BarInterval;
      readonly date: string;
      readonly today: string;
      readonly at: UnixSeconds;
      readonly secondOfDay: number;
      readonly minute: number;
      readonly isToday: boolean;
      readonly close: number | null;
    };

const LIVE_CURSOR: WorkspaceReplayCursor = { kind: "live" };

export function useBookReplayEnabled(code?: SymbolCode, windowId?: WindowId): boolean {
  return useWindowReplayKey(windowId, code) !== null;
}

export function resolveWorkspaceReplayCursor(
  enabled: boolean,
  code: SymbolCode,
  pointed: PointedReplay | null,
  nowSec: UnixSeconds,
): WorkspaceReplayCursor {
  if (!enabled || pointed === null || pointed.symbol !== code) return LIVE_CURSOR;
  const at = pointed.bar.end - 1;
  const date = kstDateOf(at);
  if (nowSec < pointed.bar.end) {
    return { kind: "in_progress", bar: pointed.bar, date };
  }
  const sec = secondOfDay(at);
  const today = kstDateOf(nowSec);
  return {
    kind: "pointed",
    symbol: pointed.symbol,
    bar: pointed.bar,
    date,
    today,
    at,
    secondOfDay: sec,
    minute: Math.floor(sec / 60),
    isToday: date === today,
    close: pointed.close,
  };
}

export function useWorkspaceReplayCursor(code: SymbolCode, windowId?: WindowId): WorkspaceReplayCursor {
  const replay = useWindowReplay(windowId, code);
  const tickMatch = replay !== null && replay.phase.kind === "tick" ? replay.phase : null;
  const bookEnabled = replay !== null && replay.phase.kind === "explore";
  const tickPrice = useTickReplayPrice(tickMatch?.engine ?? null);
  const storePointed = replay !== null && replay.phase.kind === "explore" && replay.phase.pointed?.symbol === code
    ? replay.phase.pointed
    : null;
  const deferredPointed = useDeferredValue(storePointed);
  const pointed = storePointed === null ? null : deferredPointed;
  const needsClock = pointed !== null || tickMatch !== null;
  const serverTimeOrigin = useServerClock((s) => (needsClock ? s.serverTimeOrigin : null));
  const nowSec = Math.floor(serverNow(serverTimeOrigin) / 1000);
  const inProgress = pointed !== null && nowSec < pointed.bar.end;
  const todayDate = needsClock ? kstDateOf(nowSec) : "";

  const tickDayStart = tickMatch === null ? 0 : (tickMatch.session?.dayStartUnix ?? kstMidnightUnix(tickMatch.target.date));
  const tickDate = tickMatch?.target.date ?? "";
  const tickSec = tickMatch?.control.activeSecond ?? 0;

  return useMemo(() => {
    if (tickMatch !== null) {
      const minute = Math.floor(tickSec / 60);
      const at = tickDayStart + tickSec;
      return {
        kind: "pointed",
        symbol: code,
        bar: barInterval(tickDayStart + minute * 60, "1m"),
        date: tickDate,
        today: todayDate,
        at,
        secondOfDay: tickSec,
        minute,
        isToday: tickDate === todayDate,
        close: tickPrice,
      };
    }
    return resolveWorkspaceReplayCursor(bookEnabled, code, pointed, nowSec);
  }, [tickMatch !== null, tickDayStart, tickDate, tickSec, tickPrice, bookEnabled, code, pointed, inProgress, todayDate]);
}
