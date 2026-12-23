import { afterEach, describe, expect, test, vi } from "vitest";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { barInterval } from "../chart/crosshairSync";
import { windowId } from "../layout/kinds";
import { DEFAULT_UI_PREFS } from "../persist/uiState";
import { NO_SYMBOL_DATA_EDGE } from "../lib/historyEdge";
import { DEFAULT_SKIP_IDLE_MS, ReplayEngine } from "../replay/replayEngine";
import { buildReplaySession } from "../replay/replayModel";
import {
  canStepPlaybackSpeed,
  DEFAULT_PLAYBACK_PREFS,
  PHONE_SCOPE_KEY,
  playbackModeFromPrefs,
  type ReplayScopeKey,
  sameBar,
  stepPlaybackSpeed,
  syncPrefsFromMode,
  type TickReplayLoadState,
  useReplayStore,
} from "./replay";
import { useUiStore } from "./ui";

const SAMSUNG: SymbolCode = "005930";
const HYNIX: SymbolCode = "000660";
const GROUP_A: ReplayScopeKey = "link:a";
const GROUP_B: ReplayScopeKey = "link:b";
const CELL_A = windowId("cell-a");
const CELL_B = windowId("cell-b");
const CELL_A5 = windowId("cell-a5");
const NINE = Date.UTC(2026, 10, 23, 0, 0, 0) / 1000;

const store = () => useReplayStore.getState();
const replayOf = (key: ReplayScopeKey) => store().replays.get(key);

function tickPhaseOf(key: ReplayScopeKey) {
  const phase = replayOf(key)?.phase;
  if (phase === undefined || phase.kind !== "tick") throw new Error("틱 단계가 아닙니다");
  return phase;
}

function makeSession() {
  return buildReplaySession({
    day: {
      symbol: SAMSUNG,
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
}

function makeEngine(initialSec?: number) {
  return new ReplayEngine({ code: SAMSUNG, session: makeSession(), meta: null, initialSec });
}

afterEach(() => {
  store().closeAll();
  useReplayStore.setState({ lastPrefs: DEFAULT_PLAYBACK_PREFS });
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
});

describe("useReplayStore 그룹별 복기", () => {
  test("open은 탐색 단계로 켜고 같은 키를 다시 열어도 그대로 둔다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    const first = replayOf(GROUP_A);
    expect(first).toMatchObject({ key: GROUP_A, barCellId: CELL_A, symbol: SAMSUNG, phase: { kind: "explore", pointed: null } });

    store().open(GROUP_A, CELL_B, HYNIX);
    expect(replayOf(GROUP_A)).toBe(first);
    expect(store().replays.size).toBe(1);
  });

  test("두 그룹은 서로 독립이고 한쪽을 닫아도 다른 쪽 엔진은 이어진다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    store().open(GROUP_B, CELL_B, HYNIX);
    const runA = store().startTick(GROUP_A, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    const runB = store().startTick(GROUP_B, { date: "20261125", start: { kind: "atSec", sec: 9 * 3600 }, autoPlay: false });
    const session = makeSession();
    const engineA = makeEngine();
    const engineB = makeEngine(9 * 3600);
    const disposeA = vi.spyOn(engineA, "dispose");
    const disposeB = vi.spyOn(engineB, "dispose");
    store().attachEngine(GROUP_A, runA, { session, engine: engineA, isArchive: false });
    store().attachEngine(GROUP_B, runB, { session, engine: engineB, isArchive: false });

    store().setTimeSpeed(GROUP_A, 10);
    expect(replayOf(GROUP_A)?.prefs.timeSpeed).toBe(10);
    expect(replayOf(GROUP_B)?.prefs.timeSpeed).toBe(1);
    expect(tickPhaseOf(GROUP_B).control.activeSecond).toBe(9 * 3600);

    store().close(GROUP_A);
    expect(disposeA).toHaveBeenCalledTimes(1);
    expect(disposeB).not.toHaveBeenCalled();
    expect(replayOf(GROUP_A)).toBeUndefined();
    expect(tickPhaseOf(GROUP_B).engine).toBe(engineB);
  });

  test("한 그룹의 갱신은 다른 그룹의 GroupReplay 객체를 바꾸지 않는다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    store().open(GROUP_B, CELL_B, HYNIX);
    const untouched = replayOf(GROUP_B);
    store().point(GROUP_A, { symbol: SAMSUNG, bar: barInterval(NINE, "1m"), close: null });
    store().touch(GROUP_A);
    store().setSymbol(GROUP_A, HYNIX);
    expect(replayOf(GROUP_B)).toBe(untouched);
  });

  test("moveBar는 시각과 재생을 유지한 채 막대 차트만 옮긴다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    const pointed = { symbol: SAMSUNG, bar: barInterval(NINE, "1m"), close: 71_000 };
    store().point(GROUP_A, pointed);
    store().moveBar(GROUP_A, CELL_A5);
    expect(replayOf(GROUP_A)?.barCellId).toBe(CELL_A5);
    expect(replayOf(GROUP_A)?.phase).toEqual({ kind: "explore", pointed });

    const runId = store().startTick(GROUP_A, { date: "20261125", start: { kind: "atSec", sec: 9 * 3600 }, autoPlay: false });
    const engine = makeEngine(9 * 3600);
    const dispose = vi.spyOn(engine, "dispose");
    store().attachEngine(GROUP_A, runId, { session: makeSession(), engine, isArchive: false });
    store().moveBar(GROUP_A, CELL_A);
    expect(replayOf(GROUP_A)?.barCellId).toBe(CELL_A);
    expect(tickPhaseOf(GROUP_A).engine).toBe(engine);
    expect(dispose).not.toHaveBeenCalled();
  });

  test("point는 탐색 단계에서만 받고 같은 값이면 상태를 바꾸지 않는다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    const changes: unknown[] = [];
    const stop = useReplayStore.subscribe((state) => changes.push(state.replays));
    const bar = barInterval(NINE, "5m");
    store().point(GROUP_A, { symbol: SAMSUNG, bar, close: null });
    store().point(GROUP_A, { symbol: SAMSUNG, bar: { ...bar }, close: null });
    expect(changes).toHaveLength(1);
    expect(sameBar(bar, { ...bar })).toBe(true);
    store().point(GROUP_A, { symbol: SAMSUNG, bar, close: 71_200 });
    expect(changes).toHaveLength(2);
    store().point(GROUP_A, null);
    expect((replayOf(GROUP_A)?.phase as { pointed: unknown }).pointed).toBeNull();
    store().point(GROUP_B, { symbol: SAMSUNG, bar, close: null });
    expect(changes).toHaveLength(3);
    store().startTick(GROUP_A, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    const callsBefore = changes.length;
    store().point(GROUP_A, { symbol: SAMSUNG, bar, close: null });
    expect(changes).toHaveLength(callsBefore);
    stop();
  });

  test("setSymbol은 탐색 단계에서 종목을 바꾸고 pointed를 비운다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    store().point(GROUP_A, { symbol: SAMSUNG, bar: barInterval(NINE, "1m"), close: null });
    store().setSymbol(GROUP_A, HYNIX);
    expect(replayOf(GROUP_A)).toMatchObject({ symbol: HYNIX, phase: { kind: "explore", pointed: null } });
  });

  test("늦게 도착한 엔진은 버려지고 현재 엔진은 한 번만 dispose된다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    const firstRun = store().startTick(GROUP_A, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    const lateEngine = makeEngine();
    const lateDispose = vi.spyOn(lateEngine, "dispose");

    const secondRun = store().startTick(GROUP_A, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    store().attachEngine(GROUP_A, firstRun, { session: makeSession(), engine: lateEngine, isArchive: false });
    expect(lateDispose).toHaveBeenCalledTimes(1);
    expect(tickPhaseOf(GROUP_A).engine).toBeNull();

    const engine = makeEngine();
    const dispose = vi.spyOn(engine, "dispose");
    store().attachEngine(GROUP_A, secondRun, { session: makeSession(), engine, isArchive: false });
    store().startTick(GROUP_A, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    expect(dispose).toHaveBeenCalledTimes(1);

    const closedKeyEngine = makeEngine();
    const closedDispose = vi.spyOn(closedKeyEngine, "dispose");
    store().close(GROUP_A);
    store().attachEngine(GROUP_A, secondRun, { session: makeSession(), engine: closedKeyEngine, isArchive: false });
    expect(closedDispose).toHaveBeenCalledTimes(1);
  });

  test("closeAll은 모든 그룹의 엔진을 dispose한다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    store().open(GROUP_B, CELL_B, HYNIX);
    const runA = store().startTick(GROUP_A, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    const engine = makeEngine();
    const dispose = vi.spyOn(engine, "dispose");
    store().attachEngine(GROUP_A, runA, { session: makeSession(), engine, isArchive: false });
    store().closeAll();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(store().replays.size).toBe(0);
  });

  test("returnToExplore는 엔진을 버리고 현재 분의 1분봉을 pointed로 둔다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    const runId = store().startTick(GROUP_A, { date: "20261125", start: { kind: "atSec", sec: 9 * 3600 + 2 * 60 + 30 }, autoPlay: false });
    const session = makeSession();
    const engine = makeEngine(9 * 3600 + 2 * 60 + 30);
    const dispose = vi.spyOn(engine, "dispose");
    store().attachEngine(GROUP_A, runId, { session, engine, isArchive: false });
    store().returnToExplore(GROUP_A);

    expect(dispose).toHaveBeenCalledTimes(1);
    const phase = replayOf(GROUP_A)?.phase;
    expect(phase?.kind).toBe("explore");
    if (phase?.kind === "explore") {
      expect(phase.pointed?.symbol).toBe(SAMSUNG);
      expect(phase.pointed?.bar.start).toBe(session.dayStartUnix + (9 * 60 + 2) * 60);
      expect(phase.pointed!.bar.end - 1 - session.dayStartUnix).toBe((9 * 60 + 2) * 60 + 59);
    }
    expect(useUiStore.getState().prefs.bookReplay).toBe(false);
  });

  test("휴대폰 키만 설정 bookReplay를 쓰고 데스크톱 키는 읽지도 쓰지도 않는다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    store().startTick(GROUP_A, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    store().returnToExplore(GROUP_A);
    expect(useUiStore.getState().prefs.bookReplay).toBe(false);

    useUiStore.getState().setBookReplay(true);
    store().startTick(GROUP_A, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    expect(useUiStore.getState().prefs.bookReplay).toBe(true);
    store().closeAll();

    store().open(PHONE_SCOPE_KEY, CELL_A, SAMSUNG);
    store().startTick(PHONE_SCOPE_KEY, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    expect(useUiStore.getState().prefs.bookReplay).toBe(false);
    store().returnToExplore(PHONE_SCOPE_KEY);
    expect(useUiStore.getState().prefs.bookReplay).toBe(true);
  });

  test("updateSession은 엔진을 dispose하지 않고 세션만 바꾼다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    const runId = store().startTick(GROUP_A, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    const firstSession = makeSession();
    const enriched = { ...makeSession(), previousClose: 70_000 };
    const engine = makeEngine();
    const dispose = vi.spyOn(engine, "dispose");
    store().attachEngine(GROUP_A, runId, { session: firstSession, engine, isArchive: false });
    store().updateSession(GROUP_A, runId, enriched, false);
    expect(dispose).not.toHaveBeenCalled();
    expect(tickPhaseOf(GROUP_A).engine).toBe(engine);
    expect(tickPhaseOf(GROUP_A).session).toBe(enriched);
  });

  test("옛 runId의 setLoad·setControl은 무시한다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    const first = store().startTick(GROUP_A, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    const second = store().startTick(GROUP_A, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    const before = replayOf(GROUP_A);
    store().setLoad(GROUP_A, first, { kind: "error", message: "옛 실행" });
    expect(replayOf(GROUP_A)).toBe(before);
    store().setLoad(GROUP_A, second, { kind: "error", message: "현재" });
    expect(tickPhaseOf(GROUP_A).load).toEqual({ kind: "error", message: "현재" });
  });

  test("배속 설정은 그룹마다 따로 두고 새로 켜는 그룹의 씨앗이 된다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    store().open(GROUP_B, CELL_B, HYNIX);
    store().toggleSkipIdle(GROUP_A);
    store().stepPlaybackSpeed(GROUP_A, 1);
    expect(replayOf(GROUP_A)?.prefs).toMatchObject({ skipIdleMs: DEFAULT_SKIP_IDLE_MS, timeSpeed: 2 });
    expect(replayOf(GROUP_B)?.prefs).toEqual(DEFAULT_PLAYBACK_PREFS);

    store().close(GROUP_B);
    store().open(GROUP_B, CELL_B, HYNIX);
    expect(replayOf(GROUP_B)?.prefs).toMatchObject({ skipIdleMs: DEFAULT_SKIP_IDLE_MS, timeSpeed: 2 });
  });

  test("배속 동작은 그 그룹의 활성 엔진에만 전달된다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    store().open(GROUP_B, CELL_B, HYNIX);
    const runA = store().startTick(GROUP_A, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    const runB = store().startTick(GROUP_B, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    const engineA = makeEngine();
    const engineB = makeEngine();
    store().attachEngine(GROUP_A, runA, { session: makeSession(), engine: engineA, isArchive: false });
    store().attachEngine(GROUP_B, runB, { session: makeSession(), engine: engineB, isArchive: false });
    const setModeA = vi.spyOn(engineA, "setMode");
    const setModeB = vi.spyOn(engineB, "setMode");

    store().setTimeSpeed(GROUP_A, 10);
    expect(setModeA).toHaveBeenLastCalledWith({ kind: "time", speed: 10, skipIdleMs: null });
    expect(setModeB).not.toHaveBeenCalled();

    const callsBefore = setModeA.mock.calls.length;
    store().setTimeSpeed(GROUP_A, 10);
    store().setTickRate(GROUP_A, 30);
    expect(setModeA).toHaveBeenCalledTimes(callsBefore);
    store().togglePlaybackKind(GROUP_A);
    expect(setModeA).toHaveBeenLastCalledWith({ kind: "tick", rateHz: 30, filter: "all" });
  });

  test("setControl은 seekSeq 변경을 감지해 상태를 갱신한다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    const runId = store().startTick(GROUP_A, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    const base = tickPhaseOf(GROUP_A).control;
    const listener = vi.fn();
    const unsubscribe = useReplayStore.subscribe(listener);
    try {
      store().setControl(GROUP_A, runId, { ...base, seekSeq: 1 });
      expect(listener).toHaveBeenCalledTimes(1);
      store().setControl(GROUP_A, runId, { ...base, seekSeq: 1 });
      expect(listener).toHaveBeenCalledTimes(1);
      store().setControl(GROUP_A, runId, { ...base, seekSeq: 2 });
      expect(listener).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
    }
  });

  test("setLoad는 같은 값을 거르고 모르는 변형은 그대로 반영한다", () => {
    store().open(GROUP_A, CELL_A, SAMSUNG);
    const runId = store().startTick(GROUP_A, { date: "20261125", start: { kind: "dayStart" }, autoPlay: false });
    expect(tickPhaseOf(GROUP_A).control.buffering).toBe(false);

    const listener = vi.fn();
    const unsubscribe = useReplayStore.subscribe(listener);
    try {
      const edge = {
        kind: "before_earliest" as const,
        title: "이 날짜 이전 자료는 없습니다" as const,
        detail: "11/26부터 있습니다",
      };
      store().setLoad(GROUP_A, runId, { kind: "empty", edge, programEdge: NO_SYMBOL_DATA_EDGE });
      const afterEmpty = replayOf(GROUP_A);
      expect(listener).toHaveBeenCalledTimes(1);
      store().setLoad(GROUP_A, runId, { kind: "empty", edge: { ...edge }, programEdge: { ...NO_SYMBOL_DATA_EDGE } });
      expect(listener).toHaveBeenCalledTimes(1);
      expect(replayOf(GROUP_A)).toBe(afterEmpty);

      store().setLoad(GROUP_A, runId, { kind: "error", message: "수집 호가를 불러오지 못했습니다" });
      expect(listener).toHaveBeenCalledTimes(2);
      store().setLoad(GROUP_A, runId, { kind: "error", message: "수집 호가를 불러오지 못했습니다" });
      expect(listener).toHaveBeenCalledTimes(2);

      const unknownA = { kind: "future", version: 1 } as unknown as TickReplayLoadState;
      const unknownB = { kind: "future", version: 2 } as unknown as TickReplayLoadState;
      store().setLoad(GROUP_A, runId, unknownA);
      store().setLoad(GROUP_A, runId, unknownB);
      expect(tickPhaseOf(GROUP_A).load).toBe(unknownB);
    } finally {
      unsubscribe();
    }
  });
});

describe("재생 설정 도우미", () => {
  test("배속은 0.5x~20x와 1~60 틱으로 단계를 오가고 모드에서 설정을 되읽는다", () => {
    expect(playbackModeFromPrefs(DEFAULT_PLAYBACK_PREFS)).toEqual({ kind: "time", speed: 1, skipIdleMs: null });
    expect(canStepPlaybackSpeed(DEFAULT_PLAYBACK_PREFS, -1)).toBe(true);
    expect(canStepPlaybackSpeed(DEFAULT_PLAYBACK_PREFS, 1)).toBe(true);

    const slowed = stepPlaybackSpeed(DEFAULT_PLAYBACK_PREFS, -1);
    expect(slowed.timeSpeed).toBe(0.5);
    expect(canStepPlaybackSpeed(slowed, -1)).toBe(false);
    expect(stepPlaybackSpeed(slowed, -1)).toBe(slowed);

    let fastest = slowed;
    for (let i = 0; i < 6; i++) fastest = stepPlaybackSpeed(fastest, 1);
    expect(fastest.timeSpeed).toBe(20);
    expect(canStepPlaybackSpeed(fastest, 1)).toBe(false);

    const tickPrefs = { ...DEFAULT_PLAYBACK_PREFS, kind: "tick" as const, tickRateHz: 1 as const };
    expect(canStepPlaybackSpeed(tickPrefs, -1)).toBe(false);
    expect(stepPlaybackSpeed(tickPrefs, 1).tickRateHz).toBe(2);

    expect(syncPrefsFromMode(DEFAULT_PLAYBACK_PREFS, { kind: "tick", rateHz: 30, filter: "trade" })).toEqual({
      ...DEFAULT_PLAYBACK_PREFS,
      kind: "tick",
      tickRateHz: 30,
      tickFilter: "trade",
    });
  });
});
