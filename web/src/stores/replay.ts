import { create } from "zustand";
import type { LinkColor } from "../api/generated/LinkColor";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { type BarInterval, barInterval } from "../chart/crosshairSync";
import type { WindowId } from "../layout/kinds";
import type { HistoryEdge } from "../lib/historyEdge";
import {
  DEFAULT_SKIP_IDLE_MS,
  type PlaybackMode,
  type ReplayEngine,
  type ReplayEngineControlState,
  TICK_REPLAY_RATES,
  type TickEventFilter,
  type TickReplayRate,
  WORKSPACE_TIME_SPEEDS,
  type WorkspaceTimeSpeed,
} from "../replay/replayEngine";
import { kstMidnightUnix, PREMARKET_START_MIN, type ReplaySession } from "../replay/replayModel";
import { useUiStore } from "./ui";

export type ReplayScopeKey = `link:${LinkColor}` | `cell:${WindowId}` | "phone";

export const PHONE_SCOPE_KEY: ReplayScopeKey = "phone";

export interface ReplayPlaybackPrefs {
  readonly kind: PlaybackMode["kind"];
  readonly timeSpeed: WorkspaceTimeSpeed;
  readonly skipIdleMs: number | null;
  readonly tickRateHz: TickReplayRate;
  readonly tickFilter: TickEventFilter;
}

export const DEFAULT_PLAYBACK_PREFS: ReplayPlaybackPrefs = {
  kind: "time",
  timeSpeed: 1,
  skipIdleMs: null,
  tickRateHz: 5,
  tickFilter: "all",
};

export function playbackModeFromPrefs(prefs: ReplayPlaybackPrefs): PlaybackMode {
  if (prefs.kind === "time") {
    return { kind: "time", speed: prefs.timeSpeed, skipIdleMs: prefs.skipIdleMs };
  }
  return { kind: "tick", rateHz: prefs.tickRateHz, filter: prefs.tickFilter };
}

export function canStepPlaybackSpeed(prefs: ReplayPlaybackPrefs, delta: -1 | 1): boolean {
  if (prefs.kind === "time") {
    const idx = WORKSPACE_TIME_SPEEDS.indexOf(prefs.timeSpeed);
    return delta < 0 ? idx > 0 : idx >= 0 && idx < WORKSPACE_TIME_SPEEDS.length - 1;
  }
  const idx = TICK_REPLAY_RATES.indexOf(prefs.tickRateHz);
  return delta < 0 ? idx > 0 : idx >= 0 && idx < TICK_REPLAY_RATES.length - 1;
}

export function stepPlaybackSpeed(prefs: ReplayPlaybackPrefs, delta: -1 | 1): ReplayPlaybackPrefs {
  if (prefs.kind === "time") {
    const idx = WORKSPACE_TIME_SPEEDS.indexOf(prefs.timeSpeed);
    if (idx < 0) return prefs;
    const nextIdx = Math.max(0, Math.min(WORKSPACE_TIME_SPEEDS.length - 1, idx + delta));
    if (nextIdx === idx) return prefs;
    return { ...prefs, timeSpeed: WORKSPACE_TIME_SPEEDS[nextIdx]! };
  }
  const idx = TICK_REPLAY_RATES.indexOf(prefs.tickRateHz);
  if (idx < 0) return prefs;
  const nextIdx = Math.max(0, Math.min(TICK_REPLAY_RATES.length - 1, idx + delta));
  if (nextIdx === idx) return prefs;
  return { ...prefs, tickRateHz: TICK_REPLAY_RATES[nextIdx]! };
}

export function syncPrefsFromMode(prefs: ReplayPlaybackPrefs, mode: PlaybackMode): ReplayPlaybackPrefs {
  if (mode.kind === "time") {
    const nextSpeed = WORKSPACE_TIME_SPEEDS.find((speed) => speed === mode.speed) ?? prefs.timeSpeed;
    if (prefs.kind === "time" && prefs.timeSpeed === nextSpeed && prefs.skipIdleMs === mode.skipIdleMs) {
      return prefs;
    }
    return { ...prefs, kind: "time", timeSpeed: nextSpeed, skipIdleMs: mode.skipIdleMs };
  }
  if (prefs.kind === "tick" && prefs.tickRateHz === mode.rateHz && prefs.tickFilter === mode.filter) {
    return prefs;
  }
  return { ...prefs, kind: "tick", tickRateHz: mode.rateHz, tickFilter: mode.filter };
}

export type TickReplayStart =
  | { readonly kind: "dayStart" }
  | { readonly kind: "atSec"; readonly sec: number };

export interface TickReplayTarget {
  readonly date: string;
  readonly start: TickReplayStart;
  readonly autoPlay: boolean;
}

export type TickReplayLoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready" }
  | {
      readonly kind: "empty";
      readonly edge: HistoryEdge;
      readonly programEdge: HistoryEdge;
    }
  | { readonly kind: "error"; readonly message: string };

export interface PointedReplay {
  readonly symbol: SymbolCode;
  readonly bar: BarInterval;
  readonly close: number | null;
}

export interface ExploreReplayPhase {
  readonly kind: "explore";
  readonly pointed: PointedReplay | null;
}

export interface ActiveTickReplayState {
  readonly kind: "tick";
  readonly runId: number;
  readonly target: TickReplayTarget;
  readonly load: TickReplayLoadState;
  readonly session: ReplaySession | null;
  readonly engine: ReplayEngine | null;
  readonly isArchive: boolean;
  readonly control: ReplayEngineControlState;
}

export type ReplayPhase = ExploreReplayPhase | ActiveTickReplayState;

export interface GroupReplay {
  readonly key: ReplayScopeKey;
  readonly barCellId: WindowId;
  readonly symbol: SymbolCode;
  readonly prefs: ReplayPlaybackPrefs;
  readonly touched: number;
  readonly phase: ReplayPhase;
}

export interface AttachTickReplayEngineInput {
  readonly session: ReplaySession;
  readonly engine: ReplayEngine;
  readonly isArchive: boolean;
}

export type ReplayMap = ReadonlyMap<ReplayScopeKey, GroupReplay>;

export const isReplayPlaying = (replay: GroupReplay | undefined): boolean =>
  replay?.phase.kind === "tick" && replay.phase.control.playing;

interface ReplayStore {
  readonly replays: ReplayMap;
  readonly lastPrefs: ReplayPlaybackPrefs;
  open(key: ReplayScopeKey, cellId: WindowId, symbol: SymbolCode): void;
  moveBar(key: ReplayScopeKey, cellId: WindowId): void;
  close(key: ReplayScopeKey): void;
  closeAll(): void;
  touch(key: ReplayScopeKey): void;
  setSymbol(key: ReplayScopeKey, symbol: SymbolCode): void;
  point(key: ReplayScopeKey, pointed: PointedReplay | null): void;
  startTick(key: ReplayScopeKey, target: TickReplayTarget): number;
  returnToExplore(key: ReplayScopeKey): void;
  attachEngine(key: ReplayScopeKey, runId: number, input: AttachTickReplayEngineInput): void;
  updateSession(key: ReplayScopeKey, runId: number, session: ReplaySession, isArchive: boolean): void;
  setLoad(key: ReplayScopeKey, runId: number, load: TickReplayLoadState): void;
  setControl(key: ReplayScopeKey, runId: number, control: ReplayEngineControlState): void;
  setPlaybackKind(key: ReplayScopeKey, kind: PlaybackMode["kind"]): void;
  togglePlaybackKind(key: ReplayScopeKey): void;
  setTimeSpeed(key: ReplayScopeKey, speed: WorkspaceTimeSpeed): void;
  setTickRate(key: ReplayScopeKey, rateHz: TickReplayRate): void;
  stepPlaybackSpeed(key: ReplayScopeKey, delta: -1 | 1): void;
  setTickFilter(key: ReplayScopeKey, filter: TickEventFilter): void;
  toggleSkipIdle(key: ReplayScopeKey): void;
}

export const sameBar = (a: BarInterval, b: BarInterval): boolean =>
  a.start === b.start && a.end === b.end && a.period === b.period;

const samePointed = (a: PointedReplay | null, b: PointedReplay | null): boolean => {
  if (a === null || b === null) return a === b;
  return a.symbol === b.symbol && a.close === b.close && sameBar(a.bar, b.bar);
};

let nextRunId = 0;
let touchCounter = 0;

function initialControl(start: TickReplayTarget["start"], prefs: ReplayPlaybackPrefs): ReplayEngineControlState {
  const activeSecond = start.kind === "atSec" ? Math.max(0, Math.floor(start.sec)) : PREMARKET_START_MIN * 60;
  return {
    playing: false,
    buffering: false,
    mode: playbackModeFromPrefs(prefs),
    activeSecond,
    loadedSpanCount: 0,
  };
}

function samePlaybackMode(a: PlaybackMode, b: PlaybackMode): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "time" && b.kind === "time") {
    return a.speed === b.speed && a.skipIdleMs === b.skipIdleMs;
  }
  if (a.kind === "tick" && b.kind === "tick") {
    return a.rateHz === b.rateHz && a.filter === b.filter;
  }
  return false;
}

function sameHistoryEdge(a: HistoryEdge, b: HistoryEdge): boolean {
  return a.kind === b.kind && a.title === b.title && a.detail === b.detail;
}

function sameLoad(a: TickReplayLoadState, b: TickReplayLoadState): boolean {
  switch (a.kind) {
    case "loading":
      return b.kind === "loading";
    case "ready":
      return b.kind === "ready";
    case "empty":
      return (
        b.kind === "empty"
        && sameHistoryEdge(a.edge, b.edge)
        && sameHistoryEdge(a.programEdge, b.programEdge)
      );
    case "error":
      return b.kind === "error" && a.message === b.message;
    default: {
      const _exhaustive: never = a;
      void _exhaustive;
      return false;
    }
  }
}

function sameControl(a: ReplayEngineControlState, b: ReplayEngineControlState): boolean {
  if (
    a.playing !== b.playing
    || a.buffering !== b.buffering
    || a.activeSecond !== b.activeSecond
    || a.loadedSpanCount !== b.loadedSpanCount
    || (a.seekSeq ?? 0) !== (b.seekSeq ?? 0)
  ) {
    return false;
  }
  return samePlaybackMode(a.mode, b.mode);
}

function disposeEngineOf(replay: GroupReplay): void {
  if (replay.phase.kind === "tick" && replay.phase.engine !== null) {
    replay.phase.engine.dispose();
  }
}

function withReplay(replays: ReplayMap, replay: GroupReplay): ReplayMap {
  return new Map(replays).set(replay.key, replay);
}

function withoutReplay(replays: ReplayMap, key: ReplayScopeKey): ReplayMap {
  const next = new Map(replays);
  next.delete(key);
  return next;
}

export const useReplayStore = create<ReplayStore>()((set, get) => {
  const edit = (key: ReplayScopeKey, change: (replay: GroupReplay) => GroupReplay | null) => {
    set((store) => {
      const replay = store.replays.get(key);
      if (replay === undefined) return store;
      const next = change(replay);
      if (next === null || next === replay) return store;
      return { replays: withReplay(store.replays, next) };
    });
  };

  const editTick = (
    key: ReplayScopeKey,
    runId: number,
    change: (replay: GroupReplay, phase: ActiveTickReplayState, store: ReplayStore) => GroupReplay | null,
  ) => {
    set((store) => {
      const replay = store.replays.get(key);
      if (replay === undefined || replay.phase.kind !== "tick" || replay.phase.runId !== runId) return store;
      const next = change(replay, replay.phase, store);
      if (next === null || next === replay) return store;
      const lastPrefs = next.prefs === replay.prefs ? store.lastPrefs : next.prefs;
      return { replays: withReplay(store.replays, next), lastPrefs };
    });
  };

  const applyPrefs = (key: ReplayScopeKey, change: (prefs: ReplayPlaybackPrefs) => ReplayPlaybackPrefs) => {
    const replay = get().replays.get(key);
    if (replay === undefined) return;
    const next = change(replay.prefs);
    if (next === replay.prefs) return;
    const mode = playbackModeFromPrefs(next);
    const modeChanged = !samePlaybackMode(playbackModeFromPrefs(replay.prefs), mode);
    const phase = replay.phase;
    const nextPhase: ReplayPhase = phase.kind === "tick" && phase.engine === null && modeChanged
      ? { ...phase, control: { ...phase.control, mode } }
      : phase;
    set((store) => ({
      replays: withReplay(store.replays, { ...replay, prefs: next, phase: nextPhase }),
      lastPrefs: next,
    }));
    if (modeChanged && phase.kind === "tick" && phase.engine !== null) {
      phase.engine.setMode(mode);
    }
  };

  return {
    replays: new Map(),
    lastPrefs: DEFAULT_PLAYBACK_PREFS,
    open: (key, cellId, symbol) => {
      set((store) => {
        if (store.replays.has(key)) return store;
        const replay: GroupReplay = {
          key,
          barCellId: cellId,
          symbol,
          prefs: store.lastPrefs,
          touched: ++touchCounter,
          phase: { kind: "explore", pointed: null },
        };
        return { replays: withReplay(store.replays, replay) };
      });
    },
    moveBar: (key, cellId) => {
      edit(key, (replay) =>
        replay.barCellId === cellId ? null : { ...replay, barCellId: cellId, touched: ++touchCounter },
      );
    },
    close: (key) => {
      const replay = get().replays.get(key);
      if (replay === undefined) return;
      disposeEngineOf(replay);
      set((store) => ({ replays: withoutReplay(store.replays, key) }));
    },
    closeAll: () => {
      const { replays } = get();
      if (replays.size === 0) return;
      for (const replay of replays.values()) disposeEngineOf(replay);
      set({ replays: new Map() });
    },
    touch: (key) => {
      edit(key, (replay) => ({ ...replay, touched: ++touchCounter }));
    },
    setSymbol: (key, symbol) => {
      edit(key, (replay) => {
        if (replay.symbol === symbol) return null;
        if (replay.phase.kind !== "explore") return null;
        return { ...replay, symbol, phase: { kind: "explore", pointed: null } };
      });
    },
    point: (key, pointed) => {
      edit(key, (replay) => {
        if (replay.phase.kind !== "explore") return null;
        if (samePointed(replay.phase.pointed, pointed)) return null;
        return { ...replay, touched: ++touchCounter, phase: { kind: "explore", pointed } };
      });
    },
    startTick: (key, target) => {
      const runId = ++nextRunId;
      const replay = get().replays.get(key);
      if (replay === undefined) return runId;
      disposeEngineOf(replay);
      if (key === PHONE_SCOPE_KEY) useUiStore.getState().setBookReplay(false);
      set((store) => ({
        replays: withReplay(store.replays, {
          ...replay,
          touched: ++touchCounter,
          phase: {
            kind: "tick",
            runId,
            target,
            load: { kind: "loading" },
            session: null,
            engine: null,
            isArchive: false,
            control: initialControl(target.start, replay.prefs),
          },
        }),
      }));
      return runId;
    },
    returnToExplore: (key) => {
      const replay = get().replays.get(key);
      if (replay === undefined) return;
      const phase = replay.phase;
      if (phase.kind === "explore") {
        if (key === PHONE_SCOPE_KEY) useUiStore.getState().setBookReplay(true);
        return;
      }
      const frame = phase.engine?.getFrame() ?? null;
      const sec = frame !== null ? Math.floor(frame.cursorMs / 1_000) : phase.control.activeSecond;
      const dayStartUnix = phase.session?.dayStartUnix ?? kstMidnightUnix(phase.target.date);
      const minuteStart = dayStartUnix + Math.floor(Math.max(0, sec) / 60) * 60;
      const pointed: PointedReplay = {
        symbol: replay.symbol,
        bar: barInterval(minuteStart, "1m"),
        close: frame?.price ?? null,
      };
      disposeEngineOf(replay);
      if (key === PHONE_SCOPE_KEY) useUiStore.getState().setBookReplay(true);
      set((store) => ({
        replays: withReplay(store.replays, {
          ...replay,
          touched: ++touchCounter,
          phase: { kind: "explore", pointed },
        }),
      }));
    },
    attachEngine: (key, runId, { session, engine, isArchive }) => {
      const replay = get().replays.get(key);
      if (replay === undefined || replay.phase.kind !== "tick" || replay.phase.runId !== runId) {
        engine.dispose();
        return;
      }
      const current = replay.phase;
      if (current.engine !== null && current.engine !== engine) {
        current.engine.dispose();
      }
      const control = engine.getControlState();
      const prefs = syncPrefsFromMode(replay.prefs, control.mode);
      set((store) => ({
        replays: withReplay(store.replays, {
          ...replay,
          prefs,
          phase: { ...current, load: { kind: "ready" }, session, engine, isArchive, control },
        }),
        lastPrefs: prefs,
      }));
    },
    updateSession: (key, runId, session, isArchive) => {
      editTick(key, runId, (replay, phase) => {
        if (phase.session === session && phase.isArchive === isArchive) return null;
        return { ...replay, phase: { ...phase, session, isArchive } };
      });
    },
    setLoad: (key, runId, load) => {
      editTick(key, runId, (replay, phase) => {
        if (sameLoad(phase.load, load)) return null;
        return { ...replay, phase: { ...phase, load } };
      });
    },
    setControl: (key, runId, control) => {
      editTick(key, runId, (replay, phase) => {
        const prefs = syncPrefsFromMode(replay.prefs, control.mode);
        if (sameControl(phase.control, control) && prefs === replay.prefs) return null;
        return { ...replay, prefs, phase: { ...phase, control } };
      });
    },
    setPlaybackKind: (key, kind) => {
      applyPrefs(key, (prefs) => (prefs.kind === kind ? prefs : { ...prefs, kind }));
    },
    togglePlaybackKind: (key) => {
      applyPrefs(key, (prefs) => ({ ...prefs, kind: prefs.kind === "time" ? "tick" : "time" }));
    },
    setTimeSpeed: (key, speed) => {
      applyPrefs(key, (prefs) => (prefs.timeSpeed === speed ? prefs : { ...prefs, timeSpeed: speed }));
    },
    setTickRate: (key, rateHz) => {
      applyPrefs(key, (prefs) => (prefs.tickRateHz === rateHz ? prefs : { ...prefs, tickRateHz: rateHz }));
    },
    stepPlaybackSpeed: (key, delta) => {
      applyPrefs(key, (prefs) => stepPlaybackSpeed(prefs, delta));
    },
    setTickFilter: (key, filter) => {
      applyPrefs(key, (prefs) => (prefs.tickFilter === filter ? prefs : { ...prefs, tickFilter: filter }));
    },
    toggleSkipIdle: (key) => {
      applyPrefs(key, (prefs) => ({ ...prefs, skipIdleMs: prefs.skipIdleMs === null ? DEFAULT_SKIP_IDLE_MS : null }));
    },
  };
});
