import { create } from "zustand";
import type { LinkColor } from "../api/generated/LinkColor";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { barInterval } from "../chart/crosshairSync";
import type { WindowId } from "../layout/kinds";
import { clearBookReplayPointing } from "../features/book-replay/pointScheduler";
import type { HistoryEdge } from "../features/history-edge/historyEdge";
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
} from "../features/replay-core/replayEngine";
import { kstMidnightUnix, PREMARKET_START_MIN, type ReplaySession } from "../features/replay-core/replayModel";
import { useBookReplayStore } from "./bookReplay";
import { useUiStore } from "./ui";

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
  readonly cellId: WindowId;
  readonly symbol: SymbolCode;
  readonly link: LinkColor | null;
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

export interface ActiveTickReplayState {
  readonly kind: "active";
  readonly runId: number;
  readonly target: TickReplayTarget;
  readonly load: TickReplayLoadState;
  readonly session: ReplaySession | null;
  readonly engine: ReplayEngine | null;
  readonly isArchive: boolean;
  readonly control: ReplayEngineControlState;
}

export type TickReplayState =
  | { readonly kind: "idle" }
  | ActiveTickReplayState;

export interface AttachTickReplayEngineInput {
  readonly session: ReplaySession;
  readonly engine: ReplayEngine;
  readonly isArchive: boolean;
}

interface TickReplayStore {
  readonly state: TickReplayState;
  readonly playbackPrefs: ReplayPlaybackPrefs;
  start(target: TickReplayTarget): number;
  attachEngine(runId: number, input: AttachTickReplayEngineInput): void;
  updateSession(runId: number, session: ReplaySession, isArchive: boolean): void;
  setLoad(runId: number, load: TickReplayLoadState): void;
  setControl(runId: number, control: ReplayEngineControlState): void;
  setPlaybackKind(kind: PlaybackMode["kind"]): void;
  togglePlaybackKind(): void;
  setTimeSpeed(speed: WorkspaceTimeSpeed): void;
  setTickRate(rateHz: TickReplayRate): void;
  stepPlaybackSpeed(delta: -1 | 1): void;
  setTickFilter(filter: TickEventFilter): void;
  toggleSkipIdle(): void;
  stop(): void;
  returnToExplore(): void;
}

const IDLE_STATE: TickReplayState = { kind: "idle" };

let nextRunId = 0;

function initialControl(start: TickReplayStart, prefs: ReplayPlaybackPrefs): ReplayEngineControlState {
  const activeSecond = start.kind === "atSec" ? Math.max(0, Math.floor(start.sec)) : PREMARKET_START_MIN * 60;
  return {
    playing: false,
    buffering: true,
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
  if (a.kind !== b.kind) return false;
  if (a.kind === "empty" && b.kind === "empty") {
    return sameHistoryEdge(a.edge, b.edge) && sameHistoryEdge(a.programEdge, b.programEdge);
  }
  if (a.kind === "error" && b.kind === "error") {
    return a.message === b.message;
  }
  return true;
}

function sameControl(a: ReplayEngineControlState, b: ReplayEngineControlState): boolean {
  if (
    a.playing !== b.playing
    || a.buffering !== b.buffering
    || a.activeSecond !== b.activeSecond
    || a.loadedSpanCount !== b.loadedSpanCount
  ) {
    return false;
  }
  return samePlaybackMode(a.mode, b.mode);
}

function clearBookReplayForTickReplay(): void {
  useUiStore.getState().setBookReplay(false);
  clearBookReplayPointing();
}

export const useTickReplayStore = create<TickReplayStore>()((set, get) => {
  const applyPrefs = (next: ReplayPlaybackPrefs) => {
    const store = get();
    if (next === store.playbackPrefs) return;
    const prevMode = playbackModeFromPrefs(store.playbackPrefs);
    const mode = playbackModeFromPrefs(next);
    const modeChanged = !samePlaybackMode(prevMode, mode);
    if (store.state.kind === "active" && store.state.engine === null) {
      set(
        modeChanged
          ? { playbackPrefs: next, state: { ...store.state, control: { ...store.state.control, mode } } }
          : { playbackPrefs: next },
      );
      return;
    }
    set({ playbackPrefs: next });
    if (modeChanged && store.state.kind === "active" && store.state.engine !== null) {
      store.state.engine.setMode(mode);
    }
  };

  return {
    state: IDLE_STATE,
    playbackPrefs: DEFAULT_PLAYBACK_PREFS,
    start: (target) => {
      const prev = get().state;
      if (prev.kind === "active" && prev.engine !== null) {
        prev.engine.dispose();
      }
      clearBookReplayForTickReplay();
      const runId = ++nextRunId;
      const prefs = get().playbackPrefs;
      set({
        state: {
          kind: "active",
          runId,
          target,
          load: { kind: "loading" },
          session: null,
          engine: null,
          isArchive: false,
          control: initialControl(target.start, prefs),
        },
      });
      return runId;
    },
    attachEngine: (runId, { session, engine, isArchive }) => {
      const store = get();
      const current = store.state;
      if (current.kind !== "active" || current.runId !== runId) {
        engine.dispose();
        return;
      }
      if (current.engine !== null && current.engine !== engine) {
        current.engine.dispose();
      }
      const control = engine.getControlState();
      set({
        playbackPrefs: syncPrefsFromMode(store.playbackPrefs, control.mode),
        state: {
          ...current,
          load: { kind: "ready" },
          session,
          engine,
          isArchive,
          control,
        },
      });
    },
    updateSession: (runId, session, isArchive) => {
      set((store) => {
        if (store.state.kind !== "active" || store.state.runId !== runId) return store;
        if (store.state.session === session && store.state.isArchive === isArchive) return store;
        return { state: { ...store.state, session, isArchive } };
      });
    },
    setLoad: (runId, load) => {
      set((store) => {
        if (store.state.kind !== "active" || store.state.runId !== runId) return store;
        const nextControl =
          (load.kind === "empty" || load.kind === "error") && store.state.control.buffering
            ? { ...store.state.control, buffering: false }
            : store.state.control;
        if (sameLoad(store.state.load, load) && nextControl === store.state.control) return store;
        return { state: { ...store.state, load, control: nextControl } };
      });
    },
    setControl: (runId, control) => {
      set((store) => {
        if (store.state.kind !== "active" || store.state.runId !== runId) return store;
        const nextPrefs = syncPrefsFromMode(store.playbackPrefs, control.mode);
        if (sameControl(store.state.control, control) && nextPrefs === store.playbackPrefs) return store;
        return {
          playbackPrefs: nextPrefs,
          state: { ...store.state, control },
        };
      });
    },
    setPlaybackKind: (kind) => {
      const prefs = get().playbackPrefs;
      if (prefs.kind === kind) return;
      applyPrefs({ ...prefs, kind });
    },
    togglePlaybackKind: () => {
      const prefs = get().playbackPrefs;
      applyPrefs({ ...prefs, kind: prefs.kind === "time" ? "tick" : "time" });
    },
    setTimeSpeed: (speed) => {
      const prefs = get().playbackPrefs;
      if (prefs.timeSpeed === speed) return;
      applyPrefs({ ...prefs, timeSpeed: speed });
    },
    setTickRate: (rateHz) => {
      const prefs = get().playbackPrefs;
      if (prefs.tickRateHz === rateHz) return;
      applyPrefs({ ...prefs, tickRateHz: rateHz });
    },
    stepPlaybackSpeed: (delta) => {
      applyPrefs(stepPlaybackSpeed(get().playbackPrefs, delta));
    },
    setTickFilter: (filter) => {
      const prefs = get().playbackPrefs;
      if (prefs.tickFilter === filter) return;
      applyPrefs({ ...prefs, tickFilter: filter });
    },
    toggleSkipIdle: () => {
      const prefs = get().playbackPrefs;
      applyPrefs({ ...prefs, skipIdleMs: prefs.skipIdleMs === null ? DEFAULT_SKIP_IDLE_MS : null });
    },
    stop: () => {
      const prev = get().state;
      if (prev.kind === "idle") return;
      if (prev.engine !== null) {
        prev.engine.dispose();
      }
      set({ state: IDLE_STATE });
    },
    returnToExplore: () => {
      const prev = get().state;
      if (prev.kind === "idle") {
        useUiStore.getState().setBookReplay(true);
        return;
      }
      const frame = prev.engine?.getFrame() ?? null;
      const sec = frame !== null ? Math.floor(frame.cursorMs / 1_000) : prev.control.activeSecond;
      const dayStartUnix = prev.session?.dayStartUnix ?? kstMidnightUnix(prev.target.date);
      const minuteStart = dayStartUnix + Math.floor(Math.max(0, sec) / 60) * 60;
      const price = frame?.price ?? null;
      const { symbol, cellId } = prev.target;
      if (prev.engine !== null) {
        prev.engine.dispose();
      }
      set({ state: IDLE_STATE });
      useUiStore.getState().setBookReplay(true);
      useBookReplayStore.getState().point(symbol, barInterval(minuteStart, "1m"), price, cellId);
    },
  };
});

export function exitActiveReplay(): void {
  if (useTickReplayStore.getState().state.kind === "active") {
    useTickReplayStore.getState().stop();
  }
  clearBookReplayForTickReplay();
}
