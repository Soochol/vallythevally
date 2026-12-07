import { afterEach, describe, expect, test, vi } from "vitest";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { barInterval } from "../chart/crosshairSync";
import { NO_SYMBOL_DATA_EDGE } from "../features/history-edge/historyEdge";
import { DEFAULT_SKIP_IDLE_MS, ReplayEngine } from "../features/replay-core/replayEngine";
import { buildReplaySession } from "../features/replay-core/replayModel";
import { windowId } from "../layout/kinds";
import { DEFAULT_UI_PREFS } from "../persist/uiState";
import { useBookReplayStore } from "./bookReplay";
import {
  canStepPlaybackSpeed,
  DEFAULT_PLAYBACK_PREFS,
  exitActiveReplay,
  playbackModeFromPrefs,
  stepPlaybackSpeed,
  syncPrefsFromMode,
  type TickReplayLoadState,
  useTickReplayStore,
} from "./tickReplay";
import { useUiStore } from "./ui";

const CODE: SymbolCode = "005930";

afterEach(() => {
  useTickReplayStore.getState().stop();
  useTickReplayStore.setState({ playbackPrefs: DEFAULT_PLAYBACK_PREFS });
  useBookReplayStore.getState().clear();
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
});

describe("useTickReplayStore", () => {
  test("start turns off 호가 복기 and clears pointed bar, stop returns to idle", () => {
    useUiStore.getState().setBookReplay(true);
    useBookReplayStore.getState().point(CODE, barInterval(1_700_000_000, "5m"), 71_000);
    expect(useUiStore.getState().prefs.bookReplay).toBe(true);
    expect(useBookReplayStore.getState().pointed).not.toBeNull();

    const runId = useTickReplayStore.getState().start({
      cellId: windowId("cell-0"),
      symbol: CODE,
      link: "a",
      date: "20261125",
      start: { kind: "dayStart" },
      autoPlay: true,
    });

    expect(useUiStore.getState().prefs.bookReplay).toBe(false);
    expect(useBookReplayStore.getState().pointed).toBeNull();

    const active = useTickReplayStore.getState().state;
    expect(active.kind).toBe("active");
    if (active.kind === "active") {
      expect(active.runId).toBe(runId);
      expect(active.load).toEqual({ kind: "loading" });
      expect(active.target.symbol).toBe(CODE);
    }

    useTickReplayStore.getState().stop();
    expect(useTickReplayStore.getState().state).toEqual({ kind: "idle" });
  });

  test("exitActiveReplay stops tick replay when active and disables 호가 복기 otherwise", () => {
    useTickReplayStore.getState().start({
      cellId: windowId("cell-0"),
      symbol: CODE,
      link: "a",
      date: "20261125",
      start: { kind: "atSec", sec: 9 * 3600 },
      autoPlay: false,
    });
    expect(useTickReplayStore.getState().state.kind).toBe("active");

    exitActiveReplay();
    expect(useTickReplayStore.getState().state).toEqual({ kind: "idle" });

    useUiStore.getState().setBookReplay(true);
    useBookReplayStore.getState().point(CODE, barInterval(1_700_000_000, "5m"), 71_000);
    exitActiveReplay();
    expect(useUiStore.getState().prefs.bookReplay).toBe(false);
    expect(useBookReplayStore.getState().pointed).toBeNull();
  });

  test("updateSession replaces session metadata without disposing the attached engine", () => {
    const runId = useTickReplayStore.getState().start({
      cellId: windowId("cell-0"),
      symbol: CODE,
      link: "a",
      date: "20261125",
      start: { kind: "dayStart" },
      autoPlay: false,
    });
    const baseDay = {
      symbol: CODE,
      date: "20261125",
      coverage: "collected" as const,
      previousClose: null,
      covered: [[540, 545]] as [number, number][],
      books: [],
      trades: [],
    };
    const firstSession = buildReplaySession({
      day: baseDay,
      bars1m: [],
      quoteTotals: [],
      programPoints: [],
      previousClose: null,
      symbolKind: "common",
    });
    const enrichedSession = buildReplaySession({
      day: baseDay,
      bars1m: [],
      quoteTotals: [],
      programPoints: [],
      previousClose: 70_000,
      symbolKind: "common",
    });
    const engine = new ReplayEngine({ code: CODE, session: firstSession, meta: null });
    const disposeSpy = vi.spyOn(engine, "dispose");

    useTickReplayStore.getState().attachEngine(runId, {
      session: firstSession,
      engine,
      isArchive: false,
    });
    useTickReplayStore.getState().updateSession(runId, enrichedSession, false);

    const active = useTickReplayStore.getState().state;
    expect(disposeSpy).not.toHaveBeenCalled();
    expect(active.kind).toBe("active");
    if (active.kind === "active") {
      expect(active.engine).toBe(engine);
      expect(active.session).toBe(enrichedSession);
      expect(active.session?.previousClose).toBe(70_000);
    }
  });

  test("returnToExplore disposes engine, keeps replay active in explore mode, and seeds pointed bar", () => {
    const runId = useTickReplayStore.getState().start({
      cellId: windowId("cell-0"),
      symbol: CODE,
      link: "a",
      date: "20261125",
      start: { kind: "atSec", sec: 9 * 3600 + 2 * 60 + 30 },
      autoPlay: false,
    });
    const baseDay = {
      symbol: CODE,
      date: "20261125",
      coverage: "collected" as const,
      previousClose: 70_000,
      covered: [[540, 545]] as [number, number][],
      books: [],
      trades: [],
    };
    const session = buildReplaySession({
      day: baseDay,
      bars1m: [],
      quoteTotals: [],
      programPoints: [],
      previousClose: 70_000,
      symbolKind: "common",
    });
    const engine = new ReplayEngine({ code: CODE, session, meta: null, initialSec: 9 * 3600 + 2 * 60 + 30 });
    const disposeSpy = vi.spyOn(engine, "dispose");

    useTickReplayStore.getState().attachEngine(runId, { session, engine, isArchive: false });
    useTickReplayStore.getState().returnToExplore();

    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(useTickReplayStore.getState().state).toEqual({ kind: "idle" });
    expect(useUiStore.getState().prefs.bookReplay).toBe(true);
    expect(useBookReplayStore.getState().pointed?.symbol).toBe(CODE);
    expect(useBookReplayStore.getState().pointed?.bar.start).toBe(session.dayStartUnix + (9 * 60 + 2) * 60);
    expect(useBookReplayStore.getState().pointedCellId).toBe(windowId("cell-0"));
  });

  test("playbackPrefs helpers step speeds with 0.5x..30x and 1..60 tick rates and sync from mode", () => {
    expect(playbackModeFromPrefs(DEFAULT_PLAYBACK_PREFS)).toEqual({
      kind: "time",
      speed: 1,
      skipIdleMs: null,
    });
    expect(canStepPlaybackSpeed(DEFAULT_PLAYBACK_PREFS, -1)).toBe(true);
    expect(canStepPlaybackSpeed(DEFAULT_PLAYBACK_PREFS, 1)).toBe(true);

    const slowed = stepPlaybackSpeed(DEFAULT_PLAYBACK_PREFS, -1);
    expect(slowed.timeSpeed).toBe(0.5);
    expect(canStepPlaybackSpeed(slowed, -1)).toBe(false);
    expect(stepPlaybackSpeed(slowed, -1)).toBe(slowed);

    let fastest = slowed;
    for (let i = 0; i < 6; i++) fastest = stepPlaybackSpeed(fastest, 1);
    expect(fastest.timeSpeed).toBe(30);
    expect(canStepPlaybackSpeed(fastest, 1)).toBe(false);

    const tickPrefs = { ...DEFAULT_PLAYBACK_PREFS, kind: "tick" as const, tickRateHz: 1 as const };
    expect(canStepPlaybackSpeed(tickPrefs, -1)).toBe(false);
    expect(stepPlaybackSpeed(tickPrefs, 1).tickRateHz).toBe(2);

    const synced = syncPrefsFromMode(DEFAULT_PLAYBACK_PREFS, {
      kind: "tick",
      rateHz: 30,
      filter: "trade",
    });
    expect(synced).toEqual({
      ...DEFAULT_PLAYBACK_PREFS,
      kind: "tick",
      tickRateHz: 30,
      tickFilter: "trade",
    });
  });

  test("playbackPrefs actions seed new tick runs and forward changes to the active engine", () => {
    useTickReplayStore.getState().toggleSkipIdle();
    useTickReplayStore.getState().stepPlaybackSpeed(1);
    useTickReplayStore.getState().setPlaybackKind("tick");
    useTickReplayStore.getState().setTickFilter("book");
    useTickReplayStore.getState().stepPlaybackSpeed(1);

    const runId = useTickReplayStore.getState().start({
      cellId: windowId("cell-0"),
      symbol: CODE,
      link: "a",
      date: "20261125",
      start: { kind: "dayStart" },
      autoPlay: false,
    });

    const loadingState = useTickReplayStore.getState().state;
    expect(loadingState.kind).toBe("active");
    if (loadingState.kind === "active") {
      expect(loadingState.control.mode).toEqual({ kind: "tick", rateHz: 15, filter: "book" });
    }

    const session = buildReplaySession({
      day: {
        symbol: CODE,
        date: "20261125",
        coverage: "collected",
        previousClose: 70_000,
        covered: [[540, 545]],
        books: [],
        trades: [],
      },
      bars1m: [],
      quoteTotals: [],
      programPoints: [],
      previousClose: 70_000,
      symbolKind: "common",
    });
    const engine = new ReplayEngine({ code: CODE, session, meta: null });
    engine.setMode(playbackModeFromPrefs(useTickReplayStore.getState().playbackPrefs));
    const setModeSpy = vi.spyOn(engine, "setMode");
    useTickReplayStore.getState().attachEngine(runId, { session, engine, isArchive: false });

    useTickReplayStore.getState().togglePlaybackKind();
    expect(setModeSpy).toHaveBeenLastCalledWith({
      kind: "time",
      speed: 2,
      skipIdleMs: DEFAULT_SKIP_IDLE_MS,
    });

    useTickReplayStore.getState().toggleSkipIdle();
    expect(setModeSpy).toHaveBeenLastCalledWith({
      kind: "time",
      speed: 2,
      skipIdleMs: null,
    });

    const callsBeforeNoopTime = setModeSpy.mock.calls.length;
    useTickReplayStore.getState().setTimeSpeed(2);
    expect(setModeSpy).toHaveBeenCalledTimes(callsBeforeNoopTime);
    const stateBeforeInactiveRate = useTickReplayStore.getState().state;
    useTickReplayStore.getState().setTickRate(30);
    expect(setModeSpy).toHaveBeenCalledTimes(callsBeforeNoopTime);
    expect(useTickReplayStore.getState().state).toBe(stateBeforeInactiveRate);
    expect(useTickReplayStore.getState().playbackPrefs.tickRateHz).toBe(30);

    useTickReplayStore.getState().setTimeSpeed(10);
    expect(setModeSpy).toHaveBeenLastCalledWith({
      kind: "time",
      speed: 10,
      skipIdleMs: null,
    });

    useTickReplayStore.getState().setPlaybackKind("tick");
    const callsBeforeNoopRate = setModeSpy.mock.calls.length;
    useTickReplayStore.getState().setTickRate(30);
    expect(setModeSpy).toHaveBeenCalledTimes(callsBeforeNoopRate);
    const stateBeforeInactiveSpeed = useTickReplayStore.getState().state;
    useTickReplayStore.getState().setTimeSpeed(5);
    expect(setModeSpy).toHaveBeenCalledTimes(callsBeforeNoopRate);
    expect(useTickReplayStore.getState().state).toBe(stateBeforeInactiveSpeed);
    expect(useTickReplayStore.getState().playbackPrefs.timeSpeed).toBe(5);
    useTickReplayStore.getState().setTickRate(15);
    expect(setModeSpy).toHaveBeenLastCalledWith({
      kind: "tick",
      rateHz: 15,
      filter: "book",
    });
  });

  test("F17·F20: start initializes buffering=false, setLoad deduplicates known variants and never silently drops unknown variants", () => {
    const runId = useTickReplayStore.getState().start({
      cellId: windowId("cell-0"),
      symbol: CODE,
      link: "a",
      date: "20261125",
      start: { kind: "dayStart" },
      autoPlay: false,
    });
    const initial = useTickReplayStore.getState().state;
    expect(initial.kind === "active" && initial.control.buffering).toBe(false);

    const listener = vi.fn();
    const unsubscribe = useTickReplayStore.subscribe(listener);
    try {
      const edge = {
        kind: "before_earliest" as const,
        title: "이 날짜 이전 자료는 없습니다" as const,
        detail: "11/26부터 있습니다",
      };
      useTickReplayStore.getState().setLoad(runId, { kind: "empty", edge, programEdge: NO_SYMBOL_DATA_EDGE });
      const afterEmpty = useTickReplayStore.getState().state;
      expect(listener).toHaveBeenCalledTimes(1);
      expect(afterEmpty.kind === "active" && afterEmpty.control.buffering).toBe(false);

      useTickReplayStore.getState().setLoad(runId, {
        kind: "empty",
        edge: { ...edge },
        programEdge: { ...NO_SYMBOL_DATA_EDGE },
      });
      expect(listener).toHaveBeenCalledTimes(1);
      expect(useTickReplayStore.getState().state).toBe(afterEmpty);

      useTickReplayStore.getState().setLoad(runId, { kind: "error", message: "수집 호가를 불러오지 못했습니다" });
      const afterError = useTickReplayStore.getState().state;
      expect(listener).toHaveBeenCalledTimes(2);
      expect(afterError.kind === "active" && afterError.control.buffering).toBe(false);

      useTickReplayStore.getState().setLoad(runId, { kind: "error", message: "수집 호가를 불러오지 못했습니다" });
      expect(listener).toHaveBeenCalledTimes(2);
      expect(useTickReplayStore.getState().state).toBe(afterError);

      const unknownA = { kind: "future", version: 1 } as unknown as TickReplayLoadState;
      const unknownB = { kind: "future", version: 2 } as unknown as TickReplayLoadState;
      useTickReplayStore.getState().setLoad(runId, unknownA);
      useTickReplayStore.getState().setLoad(runId, unknownB);
      const afterUnknown = useTickReplayStore.getState().state;
      expect(afterUnknown.kind === "active" && afterUnknown.load).toBe(unknownB);
    } finally {
      unsubscribe();
    }
  });
});
