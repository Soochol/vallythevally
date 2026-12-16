import { useCallback, useMemo } from "react";
import { useBookReplayDays, useBookReplayMeta } from "../../api/bookReplay";
import type { BookReplayMeta } from "../../api/generated/BookReplayMeta";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { serverNow, useServerClock } from "../../api/serverClock";
import { barInterval } from "../../chart/crosshairSync";
import { formatHistoryEdgeLine } from "../../lib/historyEdge";
import { isIndexCode } from "../../lib/symbol";
import type { ReplayEngine } from "../../replay/replayEngine";
import { kstMidnightUnix } from "../../replay/replayModel";
import { type GroupReplay, type ReplayScopeKey, useReplayStore } from "../../stores/replay";
import { kstDateOf, type ReplayGap } from "../book-replay/replay";
import {
  replayGapAt,
  secAtRatio,
  type SecondRange,
  timelineRange,
} from "./replayTimeline";

export type ReplayDayStatus = "idle" | "loading" | "error" | "empty" | "ready";

export interface ReplayDay {
  readonly symbol: SymbolCode | null;
  readonly date: string | null;
  readonly dayStartUnix: UnixSeconds;
  readonly meta: BookReplayMeta | undefined;
  readonly status: ReplayDayStatus;
  readonly hasCollectedDay: boolean;
  readonly daysPending: boolean;
}

export function useReplayDay(key: ReplayScopeKey | null): ReplayDay {
  const symbol = useReplayStore((s) => (key === null ? null : (s.replays.get(key)?.symbol ?? null)));
  const phaseDate = useReplayStore((s) => {
    const phase = key === null ? undefined : s.replays.get(key)?.phase;
    if (phase === undefined) return null;
    if (phase.kind === "tick") return phase.target.date;
    return phase.pointed === null ? null : kstDateOf(phase.pointed.bar.start);
  });
  const stock = symbol !== null && !isIndexCode(symbol);
  const daysQuery = useBookReplayDays(symbol ?? "", stock);
  const days = daysQuery.data?.days;
  const date = phaseDate ?? (days !== undefined && days.length > 0 ? days[days.length - 1]! : null);
  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);
  const today = kstDateOf(Math.floor(serverNow(serverTimeOrigin) / 1000));
  const metaQuery = useBookReplayMeta(symbol ?? "", date, { enabled: stock && date !== null, isToday: date === today });
  const hasCollectedDay = date !== null && (days?.includes(date) ?? false);

  let status: ReplayDayStatus = "idle";
  if (stock && date !== null) {
    if (metaQuery.isError) status = "error";
    else if (metaQuery.data === undefined) status = "loading";
    else status = metaQuery.data.coverage === "collected" ? "ready" : "empty";
  }
  return {
    symbol,
    date,
    dayStartUnix: date === null ? 0 : kstMidnightUnix(date),
    meta: metaQuery.data,
    status,
    hasCollectedDay,
    daysPending: daysQuery.isPending && stock,
  };
}

export interface ChartReplayModel {
  readonly replay: GroupReplay;
  readonly mode: "explore" | "tick";
  readonly day: ReplayDay;
  readonly range: SecondRange;
  readonly currentSec: number | null;
  readonly gap: ReplayGap | null;
  readonly playing: boolean;
  readonly canPlay: boolean;
  readonly engine: ReplayEngine | null;
  readonly hint: string | null;
  play(): void;
  pick(sec: number): void;
  pickRatio(ratio: number): void;
}

const EXPLORE_HINT = "시각을 고르세요";

export function useChartReplayModel(key: ReplayScopeKey): ChartReplayModel | null {
  const replay = useReplayStore((s) => s.replays.get(key) ?? null);
  const day = useReplayDay(key);
  const phase = replay?.phase ?? null;
  const tick = phase !== null && phase.kind === "tick" ? phase : null;
  const pointed = phase !== null && phase.kind === "explore" ? phase.pointed : null;
  const engine = tick?.engine ?? null;
  const session = tick?.session ?? null;

  const range = useMemo<SecondRange>(() => {
    const fromMeta = timelineRange(day.meta);
    if (session === null) return fromMeta;
    return { startSec: session.sessionStartSec, endSec: session.sessionEndSec };
  }, [day.meta, session]);

  const currentSec = tick !== null
    ? tick.control.activeSecond
    : pointed !== null
      ? pointed.bar.end - 1 - day.dayStartUnix
      : null;
  const gap = currentSec === null ? null : replayGapAt(day.meta, currentSec, tick !== null);
  const playing = tick?.control.playing ?? false;
  const dayStartUnix = day.dayStartUnix;
  const date = day.date;
  const symbol = replay?.symbol ?? null;

  const canPlay = tick !== null
    ? engine !== null && (playing || gap === null)
    : pointed !== null && day.hasCollectedDay && gap === null;

  const play = useCallback(() => {
    if (tick !== null) {
      engine?.togglePlay();
      return;
    }
    if (!canPlay || date === null || currentSec === null) return;
    useReplayStore.getState().startTick(key, {
      date,
      start: { kind: "atSec", sec: currentSec },
      autoPlay: true,
    });
  }, [tick !== null, engine, canPlay, date, currentSec, key]);

  const pick = useCallback(
    (sec: number) => {
      if (engine !== null) {
        engine.seekSec(sec);
        return;
      }
      if (tick !== null || date === null || symbol === null) return;
      const minuteStart = dayStartUnix + Math.floor(sec / 60) * 60;
      useReplayStore.getState().point(key, { symbol, bar: barInterval(minuteStart, "1m"), close: null });
    },
    [engine, tick !== null, date, symbol, dayStartUnix, key],
  );

  const pickRatio = useCallback((ratio: number) => pick(secAtRatio(ratio, range)), [pick, range]);

  if (replay === null || phase === null) return null;

  let hint: string | null = null;
  if (tick !== null) {
    if (tick.load.kind === "loading") hint = "불러오는 중";
    else if (tick.load.kind === "empty") hint = formatHistoryEdgeLine(tick.load.edge);
    else if (tick.load.kind === "error") hint = tick.load.message;
  } else if (day.daysPending && date === null) {
    hint = "불러오는 중";
  } else if (!day.hasCollectedDay && !day.daysPending) {
    hint = "수집 없음";
  } else if (pointed === null) {
    hint = EXPLORE_HINT;
  } else if (day.status === "error") {
    hint = "불러오지 못함";
  }

  return {
    replay,
    mode: tick !== null ? "tick" : "explore",
    day,
    range,
    currentSec,
    gap,
    playing,
    canPlay,
    engine,
    hint,
    play,
    pick,
    pickRatio,
  };
}
