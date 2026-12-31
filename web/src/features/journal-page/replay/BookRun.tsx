import { useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../../api/generated/SymbolCode";
import { resolveHistoryEdge } from "../../../lib/historyEdge";
import { relayControl } from "../../../replay/controlRelay";
import { ReplayEngine, type ReplayEngineControlState } from "../../../replay/replayEngine";
import type { ActiveTickReplayState, TickReplayLoadState } from "../../../stores/replay";
import { filterProgramDays, programAbsenceOf, REPLAY_REASON } from "../../book-replay/replay";
import { useReplayData } from "../../replay-core/useReplayData";
import type { ReplaySpeed } from "./replayPrefs";

export interface BookRunState {
  readonly active: ActiveTickReplayState;
  readonly retry: () => void;
}

interface Props {
  readonly code: SymbolCode;
  readonly date: string;
  readonly startSecond: number;
  readonly speed: ReplaySpeed;
  readonly onChange: (run: BookRunState | null) => void;
}

const LOADING: TickReplayLoadState = { kind: "loading" };
const READY: TickReplayLoadState = { kind: "ready" };
const FAILED: TickReplayLoadState = { kind: "error", message: REPLAY_REASON.failed };

function loadOf(data: ReturnType<typeof useReplayData>, date: string): TickReplayLoadState {
  if (data.activeDate === date && data.session !== null) return READY;
  const empty = (absence: "day_not_collected" | "symbol_not_collected" | "empty"): TickReplayLoadState => {
    const days = data.daysLoaded ? data.days : undefined;
    const programDays = data.daysLoaded ? filterProgramDays(data.days, data.archiveDays) : undefined;
    const base = { requestedDate: date, today: data.today };
    return {
      kind: "empty",
      edge: resolveHistoryEdge({ ...base, availableDays: days, absence }),
      programEdge: resolveHistoryEdge({ ...base, availableDays: programDays, absence: absence === "empty" ? absence : programAbsenceOf(absence, days, programDays) }),
    };
  };
  if (data.isIndex) return empty("symbol_not_collected");
  if (data.accessFailed || data.replayFailed) return FAILED;
  if (!data.accessPending && !data.available) return empty("day_not_collected");
  if (data.uncollectedPastDay) return empty(data.days.length === 0 ? "symbol_not_collected" : "day_not_collected");
  if (data.replayMeta !== null && data.replayMeta.coverage !== "collected") return empty(data.replayMeta.coverage);
  if (data.needsMinuteFallback && !data.replayDayFetching && data.replayDay !== null && data.replayDay.coverage !== "collected") {
    return empty(data.replayDay.coverage);
  }
  return LOADING;
}

const onlySecondMoved = (a: ReplayEngineControlState, b: ReplayEngineControlState): boolean =>
  a.playing === b.playing && a.buffering === b.buffering && a.mode === b.mode;

export function BookRun({ code, date, startSecond, speed, onChange }: Props) {
  const data = useReplayData(code, date);
  const load = loadOf(data, date);
  const ready = load.kind === "ready";
  const [engine, setEngine] = useState<ReplayEngine | null>(null);
  const [control, setControl] = useState<ReplayEngineControlState>(() => ({
    playing: false,
    buffering: false,
    mode: { kind: "time", speed, skipIdleMs: null },
    activeSecond: startSecond,
    loadedSpanCount: 0,
  }));
  const latest = useRef({ data, startSecond, speed });
  latest.current = { data, startSecond, speed };

  useEffect(() => {
    const { session, replayMeta } = latest.current.data;
    if (!ready || session === null) return;
    const next = new ReplayEngine({ code, session, meta: replayMeta, initialSec: latest.current.startSecond, snapToFirstTick: false });
    next.setMode({ kind: "time", speed: latest.current.speed, skipIdleMs: null });
    const stop = relayControl(next, (state) => setControl((held) => (onlySecondMoved(held, state) ? held : state)));
    setEngine(next);
    return () => {
      stop();
      next.dispose();
      setEngine(null);
    };
  }, [ready, code]);

  useEffect(() => {
    engine?.setMode({ kind: "time", speed, skipIdleMs: null });
  }, [engine, speed]);

  const loadKey = JSON.stringify(load);
  const session = data.session;
  const isArchive = data.isArchive;
  const active = useMemo<ActiveTickReplayState>(
    () => ({
      kind: "tick",
      runId: 0,
      target: { date, start: { kind: "atSec", sec: latest.current.startSecond }, autoPlay: false },
      load,
      session,
      engine,
      isArchive,
      control,
    }),
    [date, loadKey, session, engine, isArchive, control],
  );

  useEffect(() => {
    onChange({ active, retry: () => latest.current.data.retryReplay() });
  }, [active, onChange]);
  useEffect(() => () => onChange(null), [onChange]);

  return null;
}
