import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReplayEngine } from "../../../replay/replayEngine";
import type { JournalBar, JournalFill, JournalTf, JournalTrade } from "../journalTypes";
import type { BookRunState } from "./BookRun";
import {
  barWindowOf,
  compactDay,
  cutIndexAt,
  dayOfMoment,
  FILL_LEAD_SECONDS,
  fillsInOrder,
  momentOf,
  neighbourFill,
  openSecondOf,
  secondOfMoment,
  withinTrades,
} from "./moments";
import { loadReplayPrefs, nextSpeed, type ReplaySpeed, saveReplayPrefs } from "./replayPrefs";
import { tfStepMinutes } from "../journalEngine";

const SETTLE_MS = 250;
const BAR_STEP_MS: Readonly<Record<ReplaySpeed, number>> = { 1: 800, 5: 300, 20: 80 };

export type ReplaySource = "waiting" | "book" | "bars" | "failed";

export interface BookTarget {
  readonly code: string;
  readonly date: string;
  readonly startSecond: number;
}

export interface MomentRange {
  readonly from: number;
  readonly to: number;
}

export interface StudioReplay {
  readonly open: boolean;
  readonly source: ReplaySource;
  readonly target: BookTarget | null;
  readonly run: BookRunState | null;
  readonly onRun: (run: BookRunState | null) => void;
  readonly engine: ReplayEngine | null;
  readonly fills: readonly JournalFill[];
  readonly barAt: number | null;
  readonly range: MomentRange | null;
  readonly started: boolean;
  readonly playing: boolean;
  readonly speed: ReplaySpeed;
  readonly toggle: () => void;
  readonly seek: (at: number) => void;
  readonly scrub: (at: number) => void;
  readonly land: () => void;
  readonly seekFill: (fill: JournalFill) => void;
  readonly stepFill: (step: -1 | 1) => void;
  readonly stepBar: (step: -1 | 1) => void;
  readonly cycleSpeed: () => void;
  readonly rewind: () => void;
  readonly show: () => void;
  readonly close: () => void;
}

interface Picked {
  readonly identity: string;
  readonly day: string;
  readonly second: number;
}

interface BarRun {
  readonly identity: string;
  readonly at: number;
  readonly playing: boolean;
}

function useSettled(value: string): boolean {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (settled === value) return;
    const timer = setTimeout(() => setSettled(value), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settled, value]);
  return settled === value;
}

export function useStudioReplay(identity: string, trades: readonly JournalTrade[], bars: readonly JournalBar[], tf: JournalTf): StudioReplay {
  const [prefs, setPrefs] = useState(loadReplayPrefs);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [barRun, setBarRun] = useState<BarRun | null>(null);
  const [run, setRun] = useState<BookRunState | null>(null);
  const [startedOn, setStartedOn] = useState<string | null>(null);

  const fills = useMemo(() => fillsInOrder(trades), [trades]);
  const first = fills[0];
  const code = trades[0]?.code;
  const demo = trades.some((trade) => trade.demoSeed !== null);
  const chosen = picked?.identity === identity ? picked : null;
  const day = chosen?.day ?? first?.day ?? null;
  const settled = useSettled(`${identity}|${day}`);
  const startSecond = chosen?.second ?? (day === null ? 0 : openSecondOf(fills, day));
  const target = useMemo<BookTarget | null>(
    () => (!prefs.open || !settled || demo || code === undefined || day === null ? null : { code, date: compactDay(day), startSecond }),
    [prefs.open, settled, demo, code, day, startSecond],
  );
  const current = target !== null && run?.active.target.date === target.date ? run : null;
  const load = current?.active.load.kind ?? "loading";
  const engine = current?.active.engine ?? null;
  const source: ReplaySource = demo || !prefs.open ? "bars" : engine !== null ? "book" : target === null || load === "loading" || load === "ready" ? "waiting" : load === "error" ? "failed" : "bars";

  const window = useMemo(() => barWindowOf(trades, bars, tf), [trades, bars, tf]);
  const currentBar = barRun?.identity === identity && source !== "book" ? barRun : null;
  const barAt = currentBar?.at ?? null;
  const lastBarAt = window === null ? null : (bars[window.to]?.t ?? null);
  const barPlaying = currentBar?.playing === true && barAt !== null && lastBarAt !== null && barAt < lastBarAt;
  const session = current?.active.session ?? null;

  const range = useMemo<MomentRange | null>(() => {
    if (source === "book" && session !== null) return { from: session.dayStartUnix + session.sessionStartSec, to: session.dayStartUnix + session.sessionEndSec };
    const from = window === null ? undefined : bars[window.from]?.t;
    return from === undefined || lastBarAt === null ? null : { from, to: lastBarAt };
  }, [source, session, window, bars, lastBarAt]);

  useEffect(() => {
    if (!barPlaying || barAt === null) return;
    const next = bars[cutIndexAt(bars, barAt, tf) + 1]?.t;
    if (next === undefined) return;
    const timer = setTimeout(() => setBarRun({ identity, at: next, playing: true }), BAR_STEP_MS[prefs.speed]);
    return () => clearTimeout(timer);
  }, [barPlaying, barAt, bars, tf, identity, prefs.speed]);

  const remember = useCallback((change: Partial<typeof prefs>) => {
    setPrefs((held) => {
      const next = { ...held, ...change };
      saveReplayPrefs(next);
      return next;
    });
  }, []);

  const now = (): number | null => {
    if (engine !== null && session !== null) return session.dayStartUnix + engine.getFrame().cursorMs / 1000;
    return barAt ?? range?.from ?? null;
  };

  const held = trades.some((trade) => trade.held !== undefined);
  const seek = (at: number) => {
    const nextDay = dayOfMoment(at);
    if (!prefs.open || !withinTrades(fills, held, nextDay)) return;
    setStartedOn(identity);
    if (source === "book" && engine !== null && nextDay === day) {
      engine.seekSec(secondOfMoment(at));
      return;
    }
    if (nextDay !== day || source === "waiting") setPicked({ identity, day: nextDay, second: secondOfMoment(at) });
    if (window !== null) setBarRun({ identity, at, playing: false });
  };
  const scrub = (at: number) => {
    if (source === "book") seek(at);
    else {
      setStartedOn(identity);
      setBarRun({ identity, at, playing: false });
    }
  };
  const seekFill = (fill: JournalFill) => seek(source === "book" || source === "waiting" ? momentOf(fill) - FILL_LEAD_SECONDS : momentOf(fill));

  return {
    open: prefs.open,
    source,
    target,
    run: current,
    onRun: setRun,
    engine,
    fills,
    barAt,
    range,
    started: startedOn === identity,
    playing: source === "book" ? current?.active.control.playing === true : barPlaying,
    speed: prefs.speed,
    toggle: () => {
      if (!prefs.open) return;
      setStartedOn(identity);
      if (engine !== null) {
        engine.togglePlay();
        return;
      }
      if (source === "waiting" || range === null) return;
      const from = barAt === null || barAt >= range.to ? range.from : barAt;
      setBarRun({ identity, at: from, playing: !barPlaying });
    },
    seek,
    scrub,
    land: () => {
      if (barAt !== null && dayOfMoment(barAt) !== day) seek(barAt);
    },
    seekFill,
    stepFill: (step) => {
      const at = now();
      const fill = at === null ? null : neighbourFill(fills, at, step);
      if (fill !== null) seekFill(fill);
    },
    stepBar: (step) => {
      const at = now();
      if (at === null || range === null) return;
      if (source === "book") seek(Math.min(range.to, Math.max(range.from, at + step * tfStepMinutes(tf === "D" ? "1" : tf) * 60)));
      else {
        const next = bars[cutIndexAt(bars, at, tf) + step]?.t;
        if (next !== undefined && next >= range.from && next <= range.to) seek(next);
      }
    },
    cycleSpeed: () => remember({ speed: nextSpeed(prefs.speed) }),
    rewind: () => {
      setStartedOn(null);
      setBarRun(null);
      setPicked(null);
      if (engine !== null && first !== undefined && first.day === day) {
        engine.setPlaying(false);
        engine.seekSec(openSecondOf(fills, first.day));
      }
    },
    show: () => remember({ open: true }),
    close: () => {
      setStartedOn(null);
      setBarRun(null);
      if (source !== "bars") remember({ open: false });
    },
  };
}
