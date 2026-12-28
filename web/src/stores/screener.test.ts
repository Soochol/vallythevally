import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Screen } from "../api/generated/Screen";
import type { ScreenerResult } from "../api/generated/ScreenerResult";
import type { ScreenerStatus } from "../api/generated/ScreenerStatus";
import { ApiRequestError } from "../api/http";
import { EMPTY_REFETCH_STATUS } from "../lib/screener";
import { useCustomIndicators } from "./customIndicators";
import { runOf, shownResult, useScreenerStore } from "./screener";

const screen: Screen = { id: "s1", name: "고가 1,000일 신고가", markets: [], exclude: [], conditions: [{ kind: "new_high", period: "D", recentBars: 20, field: "high", n: 1000 }] };
const result: ScreenerResult = { asOf: "2026-11-10", collectionStartedAt: 1, collectionCompletedAt: 2, missingSummary: 0, universe: 28, excluded: { listedTooShort: 0, historyShort: 28, unconfirmed: 0 }, rows: [] };
const store = (done: number, update: ScreenerStatus["update"] = null, lastDay = "2026-11-10", refetch = EMPTY_REFETCH_STATUS): ScreenerStatus => ({
  lastDay,
  needDay: "2026-11-10",
  todayAvailable: false,
  fullHistory: { done, total: 28 },
  unconfirmed: 0,
  update,
  refetch,
});
const backfilling = (full = false): ScreenerStatus["update"] => ({ phase: "backfill", done: 3, total: 28, error: null, full, origin: "manual" });
const recentFull: ScreenerStatus["update"] = { phase: "recent", done: 0, total: 28, error: null, full: true, origin: "manual" };

beforeEach(() => {
  useScreenerStore.setState({ runs: {}, storeVersion: 0, seen: null, autoRerunScreenId: null, autoRerunTarget: null });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(result), { status: 200 })));
});
afterEach(() => vi.unstubAllGlobals());

const see = (status: ScreenerStatus) => useScreenerStore.getState().seeStatus(status);
const storeVersion = () => useScreenerStore.getState().storeVersion;

test("저장소 판은 이력이 더 들어올 때마다 오르고 같은 상태를 다시 받으면 그대로다", () => {
  see(store(0));
  expect(storeVersion()).toBe(0);
  see(store(0));
  expect(storeVersion()).toBe(0);
  see(store(12, backfilling()));
  expect(storeVersion()).toBe(1);
  see(store(28));
  expect(storeVersion()).toBe(2);
});

test("전체 다시 받기가 끝나면 이력 수가 같아도 저장소 판이 오르고, 시작만 해서는 오르지 않는다", () => {
  see(store(28));
  see(store(28, recentFull));
  expect(storeVersion()).toBe(0);
  see(store(28));
  expect(storeVersion()).toBe(1);
});

test("새 관측일이 들어오면 저장소 판이 오른다", () => {
  see(store(28));
  see(store(28, null, "2026-11-11"));
  expect(storeVersion()).toBe(1);
});

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

const responseOf = (value: ScreenerResult) => new Response(JSON.stringify(value), { status: 200 });
const failedResponse = () => new Response(JSON.stringify({ error: { code: "screener_not_ready", reason: "data_changed", message: "자료 변경" } }), { status: 409 });
const currentRun = () => useScreenerStore.getState().runs[screen.id] ?? null;

test("실행 중과 반복 실패 뒤에도 이전 결과와 원래 수집 시각을 보존한다", async () => {
  see(store(28));
  await useScreenerStore.getState().run(screen);
  const gate = deferredResponse();
  vi.stubGlobal("fetch", vi.fn(() => gate.promise));
  const pending = useScreenerStore.getState().run(screen);
  expect(shownResult(currentRun())).toEqual(result);
  see(store(28, recentFull));
  see(store(28));
  gate.resolve(failedResponse());
  await pending;
  expect(currentRun()?.kind).toBe("failed");
  expect(shownResult(currentRun())).toEqual(result);
  await useScreenerStore.getState().run(screen);
  expect(shownResult(currentRun())).toEqual(result);
});

test("저절로 다시 시도하는 동안에는 실패 표시와 이전 결과를 그대로 두고 새 결과가 오면 지운다", async () => {
  await useScreenerStore.getState().run(screen);
  const { beginLivePoll, recordLiveError, recordLiveResult } = useScreenerStore.getState();
  recordLiveError(screen, new ApiRequestError("internal", "자료를 받지 못했습니다"));
  const failed = currentRun();
  expect(failed?.kind).toBe("failed");
  beginLivePoll(screen);
  expect(currentRun()).toBe(failed);
  expect(shownResult(currentRun())).toEqual(result);
  recordLiveResult(screen, result);
  expect(currentRun()?.kind).toBe("done");
});

test("처음 실패하면 이전 결과를 만들지 않는다", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => failedResponse()));
  await useScreenerStore.getState().run(screen);
  expect(currentRun()?.kind).toBe("failed");
  expect(shownResult(currentRun())).toBeNull();
});

for (const olderFails of [false, true]) {
  for (const newerFails of [false, true]) {
    test(`같은 id의 범위 변경 실행은 늦은 ${olderFails ? "실패" : "성공"}이 최신 ${newerFails ? "실패" : "성공"}을 덮지 않는다`, async () => {
      const first = deferredResponse();
      const second = deferredResponse();
      vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise));
      const changed: Screen = { ...screen, conditions: [{ kind: "new_high", period: "W", field: "high", n: 60, recentBars: 2 }] };
      const older = useScreenerStore.getState().run(screen);
      const newer = useScreenerStore.getState().run(changed);
      const fresh = { ...result, collectionStartedAt: 100, collectionCompletedAt: 101 };
      second.resolve(newerFails ? failedResponse() : responseOf(fresh));
      await newer;
      const expected = currentRun();
      first.resolve(olderFails ? failedResponse() : responseOf(result));
      await older;
      expect(currentRun()).toEqual(expected);
      expect(runOf(useScreenerStore.getState().runs, screen)).toBeNull();
      expect(shownResult(runOf(useScreenerStore.getState().runs, changed))).toEqual(newerFails ? null : fresh);
    });
  }
}

for (const olderFails of [false, true]) {
  test(`이전 ${olderFails ? "실패" : "성공"}가 먼저 끝나도 더 최신 요청이 진행 중인 상태와 이전 결과를 유지한다`, async () => {
    await useScreenerStore.getState().run(screen);
    const first = deferredResponse();
    const second = deferredResponse();
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise));
    const older = useScreenerStore.getState().run(screen);
    const newer = useScreenerStore.getState().run(screen);
    first.resolve(olderFails ? failedResponse() : responseOf({ ...result, collectionStartedAt: 50 }));
    await older;
    expect(currentRun()?.kind).toBe("running");
    expect(shownResult(currentRun())).toEqual(result);
    second.resolve(failedResponse());
    await newer;
    expect(currentRun()?.kind).toBe("failed");
    expect(shownResult(currentRun())).toEqual(result);
  });
}

test("실행식은 호출 경계에서 복사되어 호출자의 중첩 수정과 다른 화면 실행의 영향을 받지 않는다", async () => {
  const gate = deferredResponse();
  vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(gate.promise).mockResolvedValue(responseOf(result)));
  const mutable = structuredClone(screen);
  const pending = useScreenerStore.getState().run(mutable);
  mutable.conditions.length = 0;
  expect(runOf(useScreenerStore.getState().runs, mutable)).toBeNull();
  await useScreenerStore.getState().run({ ...screen, id: "other" });
  gate.resolve(responseOf(result));
  await pending;
  expect(runOf(useScreenerStore.getState().runs, screen)?.kind).toBe("done");
  expect(useScreenerStore.getState().runs.other?.kind).toBe("done");
});

test("필드 순서만 다른 같은 조건식은 같은 실행 결과에 속하고, 내용이 다르면 속하지 않는다", async () => {
  await useScreenerStore.getState().run(screen);
  const reordered: Screen = { conditions: [{ n: 1000, field: "high", recentBars: 20, period: "D", kind: "new_high" }], exclude: [], markets: [], name: screen.name, id: screen.id };
  expect(runOf(useScreenerStore.getState().runs, reordered)?.kind).toBe("done");
  expect(runOf(useScreenerStore.getState().runs, { ...screen, markets: ["kospi"] })).toBeNull();
});

test("조건식 이름만 바꾸면 같은 실행 결과에 속한다", async () => {
  await useScreenerStore.getState().run(screen);
  expect(runOf(useScreenerStore.getState().runs, { ...screen, name: "바꾼 이름" })?.kind).toBe("done");
});

test("refetch_started 실패 후 업데이트가 정상 완료되면 1회 자동 재실행한다", async () => {
  const refetchStarted = new Response(
    JSON.stringify({ error: { code: "screener_not_ready", reason: "refetch_started", message: "수정 이력 자동 시작", retryAt: null, manualActionRequired: false } }),
    { status: 409 },
  );
  const fetchMock = vi.fn().mockResolvedValueOnce(refetchStarted).mockResolvedValueOnce(responseOf(result));
  vi.stubGlobal("fetch", fetchMock);

  await useScreenerStore.getState().run(screen);
  expect(useScreenerStore.getState().autoRerunScreenId).toBe(screen.id);
  expect(fetchMock).toHaveBeenCalledTimes(1);

  see(store(28, { phase: "refetch", done: 0, total: 1, error: null, full: false, origin: "auto_refetch" }, "2026-11-10", { ...EMPTY_REFETCH_STATUS, pendingCount: 1, pendingSample: ["300001"] }));
  expect(fetchMock).toHaveBeenCalledTimes(1);

  see(store(28, null, "2026-11-10", EMPTY_REFETCH_STATUS));
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(currentRun()?.kind).toBe("done"));
  expect(useScreenerStore.getState().autoRerunScreenId).toBeNull();

  see(store(28, { phase: "refetch", done: 0, total: 1, error: null, full: false, origin: "auto_refetch" }));
  see(store(28, null));
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("자동 재실행 대기 중 취소하거나 업데이트가 오류로 끝나면 자동 재실행하지 않는다", async () => {
  const refetchStarted = () =>
    new Response(
      JSON.stringify({ error: { code: "screener_not_ready", reason: "refetch_started", message: "수정 이력 자동 시작", retryAt: null, manualActionRequired: false } }),
      { status: 409 },
    );
  const fetchMock = vi.fn(async () => refetchStarted());
  vi.stubGlobal("fetch", fetchMock);

  await useScreenerStore.getState().run(screen);
  expect(useScreenerStore.getState().autoRerunScreenId).toBe(screen.id);
  useScreenerStore.getState().cancelAutoRerun();
  expect(useScreenerStore.getState().autoRerunScreenId).toBeNull();

  see(store(28, { phase: "refetch", done: 0, total: 1, error: null, full: false, origin: "auto_refetch" }));
  see(store(28, null));
  expect(fetchMock).toHaveBeenCalledTimes(1);

  await useScreenerStore.getState().run(screen);
  expect(useScreenerStore.getState().autoRerunScreenId).toBe(screen.id);
  see(store(28, {
    phase: "refetch",
    done: 0,
    total: 1,
    error: { code: "kiwoom_unavailable", message: "실패", reason: "kiwoom_error", retryAt: null, manualActionRequired: false },
    full: false,
    origin: "auto_refetch",
  }));
  expect(useScreenerStore.getState().autoRerunScreenId).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("refetch_started 뒤 status 조회 전에 자동 재수집이 이미 끝났어도 즉시 1회 재실행한다", async () => {
  const refetchStarted = new Response(
    JSON.stringify({ error: { code: "screener_not_ready", reason: "refetch_started", message: "수정 이력 자동 시작", retryAt: null, manualActionRequired: false } }),
    { status: 409 },
  );
  const fetchMock = vi.fn().mockResolvedValueOnce(refetchStarted).mockResolvedValueOnce(responseOf(result));
  vi.stubGlobal("fetch", fetchMock);

  see(store(28, null, "2026-11-10", EMPTY_REFETCH_STATUS));
  await useScreenerStore.getState().run(screen);
  expect(useScreenerStore.getState().autoRerunScreenId).toBe(screen.id);
  expect(fetchMock).toHaveBeenCalledTimes(1);

  see(store(28, null, "2026-11-10", EMPTY_REFETCH_STATUS));
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(currentRun()?.kind).toBe("done"));
  expect(useScreenerStore.getState().autoRerunScreenId).toBeNull();
  expect(useScreenerStore.getState().autoRerunTarget).toBeNull();

  see(store(28, null, "2026-11-10", EMPTY_REFETCH_STATUS));
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("과거 실행 상태는 창별로 관리되고, 수동 runHistory만 API를 호출하며 422 거부와 취소를 처리한다", async () => {
  useScreenerStore.setState({ pastWindows: {}, followPastDay: true });
  expect(useScreenerStore.getState().followPastDay).toBe(true);
  useScreenerStore.getState().setFollowPastDay(false);
  expect(useScreenerStore.getState().followPastDay).toBe(false);

  useScreenerStore.getState().setWindowMode("w1", "past");
  useScreenerStore.getState().setPastRange("w1", { from: "2025-12-19", to: "2026-12-18", preset: "1y" });
  expect(useScreenerStore.getState().pastWindows["w1"]?.mode).toBe("past");
  expect(useScreenerStore.getState().pastWindows["w2"]).toBeUndefined();

  const historyResult = {
    from: "2025-12-19",
    to: "2026-12-18",
    total: 2,
    symbols: 2,
    rows: [
      { symbol: "005930", name: "삼성전자", day: "2026-11-18", close: 71000, changeRate: 2.1, tradedMillionWon: 50000 },
    ],
    truncated: false,
    excluded: { refused: [], noData: 0, listedTooShort: 0, historyShort: 0 },
    skippedExcludes: [],
  };
  const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(historyResult), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);

  await useScreenerStore.getState().runHistory("w1", {
    screen,
    from: "2025-12-19",
    to: "2026-12-18",
    sort: "day_desc",
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(useScreenerStore.getState().pastWindows["w1"]?.run.kind).toBe("done");

  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
    error: { code: "bad_request", reason: "unsupported", message: "과거 실행 불가", retryAt: null, manualActionRequired: false },
    refused: [{ target: { kind: "condition", index: 0 }, reason: "순위 조건은 지난 날짜에는 실행할 수 없습니다" }],
  }), { status: 422 }));
  await useScreenerStore.getState().runHistory("w1", {
    screen,
    from: "2025-12-19",
    to: "2026-12-18",
    sort: "day_desc",
  });
  const refusedRun = useScreenerStore.getState().pastWindows["w1"]?.run;
  expect(refusedRun?.kind).toBe("refused");
  if (refusedRun?.kind === "refused") {
    expect(refusedRun.refused).toHaveLength(1);
    expect(refusedRun.shown?.result).toEqual(historyResult);
  }
});

const customScreen: Screen = { id: "custom", name: "내 지표", markets: [], exclude: [], conditions: [{ kind: "custom_indicator", period: "D", recentBars: 1, indicatorId: "breakout", output: { from: "variable", name: "매수신호" }, test: { kind: "holds" } }] };
const holdIndicator = (source: string) => useCustomIndicators.setState({
  status: "ready",
  entries: [{ id: "breakout", name: "돌파", source, look: { place: null, plots: [] }, revision: 1, definition: { choices: [{ from: "variable", name: "매수신호", boolean: true }], params: [], unscreenable: null } as never }],
});
const emptyHistory = { from: "2025-12-19", to: "2026-12-18", total: 0, symbols: 0, rows: [], truncated: false, excluded: { refused: [], noData: 0, listedTooShort: 0, historyShort: 0 }, skippedExcludes: [] };
const searchPast = () => useScreenerStore.getState().runHistory("w1", { screen: customScreen, from: "2025-12-19", to: "2026-12-18", sort: "day_desc" });
const pastRun = () => useScreenerStore.getState().pastWindows["w1"]?.run;

test("지운 내 지표를 쓰는 조건식은 과거 검색 요청을 보내지 않는다", async () => {
  useScreenerStore.setState({ pastWindows: {} });
  useCustomIndicators.setState({ status: "ready", entries: [] });
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  await searchPast();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(pastRun()).toBeUndefined();
});

test("과거 결과는 찾을 때의 지표 코드를 지니고, 코드가 바뀐 뒤의 검색은 옛 코드의 결과를 이어 보이지 않는다", async () => {
  useScreenerStore.setState({ pastWindows: {} });
  holdIndicator("매수신호 = close > open");
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(emptyHistory), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  await searchPast();
  expect(pastRun()).toMatchObject({ kind: "done", stamp: JSON.stringify(["매수신호 = close > open"]) });

  fetchMock.mockReturnValue(new Promise(() => {}));
  void searchPast();
  expect(pastRun()).toMatchObject({ kind: "running", shown: { result: emptyHistory } });

  holdIndicator("매수신호 = close < open");
  void searchPast();
  expect(pastRun()).toMatchObject({ kind: "running", shown: null, stamp: JSON.stringify(["매수신호 = close < open"]) });
  useScreenerStore.getState().clearPastRun("w1");
});
