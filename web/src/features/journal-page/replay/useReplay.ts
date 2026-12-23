import { useCallback, useEffect, useMemo, useState } from "react";
import type { JournalBar, JournalTf, JournalTrade } from "../journalTypes";
import { EVERYTHING_KNOWN, replayKnowledge, replayStatus, replayWindow, tradeAsOf, type ReplayKnowledge, type ReplayStatus } from "./replayModel";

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
  readonly known: ReplayKnowledge;
  readonly toggle: () => void;
  readonly step: (delta: number) => void;
  readonly seek: (position: number) => void;
  readonly setSpeed: (speed: ReplaySpeed) => void;
  readonly close: () => void;
}

interface ReplayState {
  readonly key: string;
  readonly cutTime: number;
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
  const heldAt = current === null ? -1 : bars.findIndex((bar) => bar.t === current.cutTime);
  const position = current === null || heldAt < 0 ? to : Math.min(to, Math.max(from, heldAt));
  const playing = current?.playing === true && position < to;

  useEffect(() => {
    if (state !== null && state.key !== key) setState(null);
  }, [key, state]);

  useEffect(() => {
    const next = bars[position + 1]?.t;
    if (!playing || next === undefined) return;
    const timer = setTimeout(
      () => setState((held) => (held === null ? held : { ...held, cutTime: next })),
      BASE_STEP_MS / Number(speed),
    );
    return () => clearTimeout(timer);
  }, [playing, position, speed, bars]);

  const hold = useCallback(
    (next: number, running: boolean) => {
      const bar = bars[Math.min(to, Math.max(from, next))];
      if (bar !== undefined) setState({ key, cutTime: bar.t, playing: running });
    },
    [bars, key, from, to],
  );
  const move = useCallback((next: number) => hold(next, false), [hold]);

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
    known: current === null || trade === null ? EVERYTHING_KNOWN : replayKnowledge(trade, bars, tf, position),
    status: window === null || trade === null ? null : replayStatus(trade, bars, tf, position),
    toggle: () => {
      if (window === null) return;
      if (playing) hold(position, false);
      else hold(current === null || position >= to ? from : position, true);
    },
    step: (delta) => move(position + delta),
    seek: move,
    setSpeed,
    close: () => setState(null),
  };
}
