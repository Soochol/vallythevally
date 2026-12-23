import { useCallback, useEffect, useMemo, useState } from "react";
import type { JournalBar, JournalTf, JournalTrade } from "../journalTypes";
import { replayStatus, replayWindow, tradeAsOf, type ReplayStatus } from "./replayModel";

export type ReplaySpeed = "1" | "2" | "4";

const BASE_STEP_MS = 400;

export interface Replay {
  readonly available: boolean;
  readonly active: boolean;
  readonly playing: boolean;
  readonly speed: ReplaySpeed;
  readonly cutTime: number | null;
  readonly position: number;
  readonly from: number;
  readonly to: number;
  readonly shownTrade: JournalTrade | null;
  readonly status: ReplayStatus | null;
  readonly toggle: () => void;
  readonly step: (delta: number) => void;
  readonly seek: (position: number) => void;
  readonly setSpeed: (speed: ReplaySpeed) => void;
  readonly close: () => void;
}

interface ReplayState {
  readonly key: string;
  readonly position: number;
  readonly playing: boolean;
}

export function useReplay(trade: JournalTrade | null, bars: readonly JournalBar[], tf: JournalTf): Replay {
  const key = trade === null ? "" : `${trade.id}|${tf}`;
  const [state, setState] = useState<ReplayState | null>(null);
  const [speed, setSpeed] = useState<ReplaySpeed>("1");
  const window = useMemo(() => (trade === null ? null : replayWindow(trade, bars, tf)), [trade, bars, tf]);
  const current = state !== null && state.key === key && window !== null ? state : null;
  const from = window?.entry ?? 0;
  const to = window?.end ?? 0;
  const position = current === null ? to : Math.min(to, Math.max(from, current.position));
  const playing = current?.playing === true && position < to;

  useEffect(() => {
    if (state !== null && state.key !== key) setState(null);
  }, [key, state]);

  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(
      () => setState((held) => (held === null ? held : { ...held, position: held.position + 1 })),
      BASE_STEP_MS / Number(speed),
    );
    return () => clearTimeout(timer);
  }, [playing, position, speed]);

  const move = useCallback(
    (next: number) => setState({ key, position: Math.min(to, Math.max(from, next)), playing: false }),
    [key, from, to],
  );

  return {
    available: window !== null,
    active: current !== null,
    playing,
    speed,
    cutTime: current === null ? null : (bars[position]?.t ?? null),
    position,
    from,
    to,
    shownTrade: current === null || trade === null ? null : tradeAsOf(trade, bars, tf, position),
    status: current === null || trade === null ? null : replayStatus(trade, bars, tf, position),
    toggle: () => {
      if (window === null) return;
      if (playing) setState({ key, position, playing: false });
      else setState({ key, position: current === null || position >= to ? from : position, playing: true });
    },
    step: (delta) => move(position + delta),
    seek: move,
    setSpeed,
    close: () => setState(null),
  };
}
