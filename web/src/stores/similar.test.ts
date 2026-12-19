import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PatternBar } from "../api/generated/PatternBar";
import type { PatternMatchItem } from "../api/generated/PatternMatchItem";
import type { PatternSimilarResponse } from "../api/generated/PatternSimilarResponse";
import { ApiRequestError } from "../api/http";
import * as api from "../api/similarPatterns";
import { DEFAULT_SIMILAR_FILTERS } from "./similarExplain";
import { buildSimilarPatternInput } from "../features/similar/libraryStore";
import { windowId } from "../layout/kinds";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "./layout";
import {
  clearSimilarMirror,
  FILTER_SEARCH_DELAY_MS,
  isChartLinkedToSimilar,
  parsePersistedMirror,
  RATE_LIMITED_SEARCH_TEXT,
  useSimilarStore,
  visibleMatchesOf,
} from "./similar";

const bar: PatternBar = {
  date: "2026-10-05",
  open: 10_000,
  high: 10_300,
  low: 9_900,
  close: 10_200,
  volume: 100_000,
  ma5: 10_100,
  ma20: 9_800,
  ma60: 9_400,
  atr20: 300,
  vma20: 90_000,
};

function makeMatch(code: string, name: string, end: string, score: number): PatternMatchItem {
  return {
    code,
    name,
    start: "2026-08-01",
    end,
    score,
    components: { body: score, tail: score - 2, gap: score - 4, maPosition: null, volume: null },
    dtwShift: 0,
    dirMismatches: 0,
    frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
    bars: [bar, bar, bar],
    coreStartIndex: 0,
  };
}

function makeResponse(code: string, end: string, matches: PatternMatchItem[]): PatternSimilarResponse {
  return {
    generation: 7,
    lastDay: "2026-10-05",
    reference: {
      code,
      name: `종목${code}`,
      start: "2026-10-01",
      end,
      barCount: 3,
      frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
      features: [
        { body: 0.5, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0, ma5Dist: 0.2, ma20Dist: 0.5, dir: "up" },
        { body: 0.5, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0, ma5Dist: 0.2, ma20Dist: 0.5, dir: "up" },
        { body: 0.5, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0, ma5Dist: 0.2, ma20Dist: 0.5, dir: "up" },
      ],
      bars: [bar, bar, bar],
      coreStartIndex: 0,
    },
    scanned: { total: 1000, passedFrame: 120, aboveMinScore: matches.length },
    matches,
    elapsedMs: 4,
    cached: false,
  };
}

describe("similar store", () => {
  const win = windowId("sim-1");
  const chart = windowId("cell-0");

  beforeEach(() => {
    vi.restoreAllMocks();
    useSimilarStore.setState({ windows: {}, selectModeByCell: {} });
    const base = structuredClone(DEFAULT_LAYOUT);
    useLayoutStore.setState({
      layout: {
        ...base,
        windows: [
          ...base.windows.map((w) => (w.id === chart ? { ...w, link: "a" as const } : w)),
          { id: win, link: "a", kind: "similar" },
        ],
      },
    });
  });

  it("keeps cursor by CaseKey across sort and starred filter toggles, and pushes new searches to history without pushing filter refinements", async () => {
    const spy = vi.spyOn(api, "searchSimilarPatterns");
    spy.mockResolvedValueOnce(
      makeResponse("005930", "2026-10-05", [
        makeMatch("000660", "SK하이닉스", "2024-07-31", 86),
        makeMatch("035420", "NAVER", "2026-08-27", 79),
      ]),
    );

    await useSimilarStore.getState().searchByBars(win, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
    useSimilarStore.getState().selectCase(win, "035420@2026-08-27", chart);
    useSimilarStore.getState().toggleBookmark(win, "035420@2026-08-27");

    let session = useSimilarStore.getState().windows[win]!.session!;
    expect(visibleMatchesOf(session).cursorIndex).toBe(1);

    useSimilarStore.getState().setSort(win, "recent");
    session = useSimilarStore.getState().windows[win]!.session!;
    expect(visibleMatchesOf(session).cursorIndex).toBe(0);
    expect(visibleMatchesOf(session).rows[0]!.key).toBe("035420@2026-08-27");

    useSimilarStore.getState().toggleStarredOnly(win);
    session = useSimilarStore.getState().windows[win]!.session!;
    expect(visibleMatchesOf(session).rows).toHaveLength(1);
    expect(visibleMatchesOf(session).cursorIndex).toBe(0);

    spy.mockResolvedValueOnce(makeResponse("005930", "2026-10-05", [makeMatch("035420", "NAVER", "2026-08-27", 81)]));
    await useSimilarStore.getState().updateFilters(win, { dtw: true });
    expect(useSimilarStore.getState().windows[win]!.history).toHaveLength(0);
    expect(useSimilarStore.getState().windows[win]!.session!.bookmarks).toEqual(["035420@2026-08-27"]);

    spy.mockResolvedValueOnce(makeResponse("000660", "2026-10-10", []));
    await useSimilarStore.getState().searchByBars(win, { code: "000660", start: "2026-10-06", end: "2026-10-10" });
    expect(useSimilarStore.getState().windows[win]!.history).toHaveLength(1);

    useSimilarStore.getState().swapWithPreviousHistory(win);
    expect(useSimilarStore.getState().windows[win]!.session!.reference.code).toBe("005930");
    expect(useSimilarStore.getState().windows[win]!.history).toHaveLength(1);
  });

  it("keeps a rate-limited search waiting until the server allows it and then sends it again", async () => {
    vi.useFakeTimers();
    try {
      const spy = vi.spyOn(api, "searchSimilarPatterns");
      const retryAt = Math.floor(Date.now() / 1000) + 30;
      spy.mockRejectedValueOnce(new ApiRequestError("internal", "서버 문구", { reason: "rate_limited", retryAt }));
      await useSimilarStore.getState().searchByBars(win, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
      const limited = useSimilarStore.getState().windows[win]!;
      expect(limited.status).toBe("error");
      expect(limited.error).toBe(RATE_LIMITED_SEARCH_TEXT);
      expect(limited.retryAt).toBe(retryAt);

      spy.mockResolvedValueOnce(makeResponse("005930", "2026-10-05", []));
      await vi.advanceTimersByTimeAsync(29_000);
      expect(spy).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(spy).toHaveBeenCalledTimes(2);
      const resumed = useSimilarStore.getState().windows[win]!;
      expect(resumed.status).toBe("idle");
      expect(resumed.error).toBeNull();
      expect(resumed.retryAt).toBeNull();

      spy.mockRejectedValueOnce(new ApiRequestError("not_found", "종목이 없습니다"));
      await useSimilarStore.getState().searchByBars(win, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
      expect(useSimilarStore.getState().windows[win]!.error).toBe("종목이 없습니다");
      expect(useSimilarStore.getState().windows[win]!.retryAt).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends one search for filter chips changed in quick succession", async () => {
    vi.useFakeTimers();
    try {
      const spy = vi.spyOn(api, "searchSimilarPatterns");
      spy.mockResolvedValueOnce(makeResponse("005930", "2026-10-05", []));
      await useSimilarStore.getState().searchByBars(win, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
      spy.mockClear();
      spy.mockResolvedValue(makeResponse("005930", "2026-10-05", []));

      useSimilarStore.getState().queueFilters(win, { dtw: true });
      await vi.advanceTimersByTimeAsync(FILTER_SEARCH_DELAY_MS - 100);
      useSimilarStore.getState().queueFilters(win, { period: "2y" });
      useSimilarStore.getState().queueFilters(win, { scope: "market" });
      expect(useSimilarStore.getState().windows[win]!.session!.filters).toMatchObject({ dtw: true, period: "2y", scope: "market" });
      expect(spy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(FILTER_SEARCH_DELAY_MS);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]![0].filters).toMatchObject({ dtw: true, period: "2y", scope: "market" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("transitions nav from case to free with resume when chart changes", async () => {
    vi.spyOn(api, "searchSimilarPatterns").mockResolvedValueOnce(
      makeResponse("005930", "2026-10-05", [makeMatch("000660", "SK하이닉스", "2024-07-31", 86)]),
    );
    await useSimilarStore.getState().searchByBars(win, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
    useSimilarStore.getState().selectCase(win, "000660@2024-07-31", chart);
    expect(useSimilarStore.getState().windows[win]!.nav).toEqual({ kind: "case", key: "000660@2024-07-31", cellId: chart });

    useSimilarStore.getState().markCellFree(chart);
    expect(useSimilarStore.getState().windows[win]!.nav).toEqual({
      kind: "free",
      resume: { kind: "case", key: "000660@2024-07-31" },
      cellId: chart,
    });
  });

  it("handles conflict reset, history cancellation, clearWindow race, sequential filter patches, corrupt mirror, and idempotent layout persistence", async () => {
    const spy = vi.spyOn(api, "searchSimilarPatterns");
    spy.mockRejectedValueOnce(new ApiRequestError("conflict", "취소됨"));
    await useSimilarStore.getState().searchByBars(win, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
    expect(useSimilarStore.getState().windows[win]!.status).toBe("idle");

    spy.mockResolvedValueOnce(makeResponse("005930", "2026-10-05", [makeMatch("000660", "SK하이닉스", "2024-07-31", 86)]));
    await useSimilarStore.getState().searchByBars(win, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
    const revAfterFirst = useLayoutStore.getState().revision;
    useLayoutStore.getState().setWindowSimilar(win, {
      lastRef: { code: "005930", start: "2026-10-01", end: "2026-10-05" },
      filters: DEFAULT_SIMILAR_FILTERS,
    });
    expect(useLayoutStore.getState().revision).toBe(revAfterFirst);

    let resolveFirst!: (v: PatternSimilarResponse) => void;
    let resolveSecond!: (v: PatternSimilarResponse) => void;
    spy.mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }));
    spy.mockImplementationOnce(() => new Promise((r) => { resolveSecond = r; }));

    const p1 = useSimilarStore.getState().updateFilters(win, { dtw: true });
    const p2 = useSimilarStore.getState().updateFilters(win, { align: false });
    expect(spy.mock.calls.at(-1)?.[0].filters).toMatchObject({ dtw: true, align: false });
    resolveFirst(makeResponse("005930", "2026-10-05", []));
    resolveSecond(makeResponse("005930", "2026-10-05", []));
    await Promise.all([p1, p2]);
    expect(useSimilarStore.getState().windows[win]!.session!.filters).toMatchObject({ dtw: true, align: false });

    let resolveLate!: (v: PatternSimilarResponse) => void;
    spy.mockImplementationOnce(() => new Promise((r) => { resolveLate = r; }));
    const late = useSimilarStore.getState().searchByBars(win, { code: "000660", start: "2026-10-01", end: "2026-10-05" });
    useSimilarStore.getState().clearWindow(win);
    resolveLate(makeResponse("000660", "2026-10-05", []));
    await late;
    expect(useSimilarStore.getState().windows[win]).toBeUndefined();

    const parsed = parsePersistedMirror(JSON.stringify({ windows: { [win]: { session: { id: "corrupt" }, history: [null], nav: { kind: "ref" } } } }));
    expect(parsed[win]).toBeUndefined();
  });

  it("isolates sessions per layout id and clears state when a similar window is removed from layout", async () => {
    const sessionMap = new Map<string, string>();
    const fakeSessionStorage: Storage = {
      get length() { return sessionMap.size; },
      clear: () => sessionMap.clear(),
      getItem: (k) => sessionMap.get(k) ?? null,
      key: (i) => [...sessionMap.keys()][i] ?? null,
      removeItem: (k) => { sessionMap.delete(k); },
      setItem: (k, v) => { sessionMap.set(k, v); },
    };
    const origWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      value: {
        sessionStorage: fakeSessionStorage,
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      configurable: true,
    });
    try {
      const spy = vi.spyOn(api, "searchSimilarPatterns");
      spy.mockResolvedValueOnce(
        makeResponse("005930", "2026-10-05", [makeMatch("000660", "SK하이닉스", "2024-07-31", 86)]),
      );
      const layoutA = {
        ...structuredClone(DEFAULT_LAYOUT),
        id: "lay-a",
        windows: [...structuredClone(DEFAULT_LAYOUT).windows, { id: win, link: "a" as const, kind: "similar" as const }],
      };
      const layoutB = {
        ...structuredClone(DEFAULT_LAYOUT),
        id: "lay-b",
        windows: [...structuredClone(DEFAULT_LAYOUT).windows, { id: win, link: "a" as const, kind: "similar" as const }],
      };
      useLayoutStore.setState({ layout: layoutA });
      useSimilarStore.getState().switchLayout("lay-a");

      await useSimilarStore.getState().searchByBars(win, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
      expect(useSimilarStore.getState().windows[win]?.session?.reference.code).toBe("005930");

      useLayoutStore.setState({ layout: layoutB });
      useSimilarStore.getState().switchLayout("lay-b");
      expect(useSimilarStore.getState().windows[win]).toBeUndefined();

      useLayoutStore.setState({ layout: layoutA });
      useSimilarStore.getState().switchLayout("lay-a");
      expect(useSimilarStore.getState().windows[win]?.session?.reference.code).toBe("005930");

      useLayoutStore.setState({
        layout: { ...layoutA, windows: layoutA.windows.filter((w) => w.id !== win) },
      });
      expect(useSimilarStore.getState().windows[win]).toBeUndefined();
    } finally {
      Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true });
    }
  });

  it("rolls back optimistic filters on conflict or error, preserves savedExtras on filter updates, validates markSaved sessionId, clears stale market, and hands off cell nav between similar windows", async () => {
    const win2 = windowId("sim-2");
    const base = structuredClone(DEFAULT_LAYOUT);
    useLayoutStore.setState({
      layout: {
        ...base,
        windows: [
          ...base.windows.map((w) => (w.id === chart ? { ...w, link: "a" as const } : w)),
          { id: win, link: "a", kind: "similar" },
          { id: win2, link: "a", kind: "similar" },
        ],
      },
    });
    const spy = vi.spyOn(api, "searchSimilarPatterns");
    spy.mockResolvedValueOnce(
      makeResponse("005930", "2026-10-05", [makeMatch("000660", "SK하이닉스", "2024-07-31", 86)]),
    );
    await useSimilarStore.getState().searchByBars(win, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
    const session1 = useSimilarStore.getState().windows[win]!.session!;
    useSimilarStore.setState((s) => ({
      windows: {
        ...s.windows,
        [win]: {
          ...s.windows[win]!,
          session: { ...session1, market: "kospi" },
        },
      },
    }));

    useSimilarStore.getState().markSaved(win, "other-session-id", "pat-wrong", "잘못된 세션", "2026-10-05");
    expect(useSimilarStore.getState().windows[win]!.session!.libId).toBeNull();
    useSimilarStore.getState().markSaved(win, session1.id, "pat-right", "저장됨", "2026-10-05");
    expect(useSimilarStore.getState().windows[win]!.session!.libId).toBe("pat-right");

    spy.mockRejectedValueOnce(new ApiRequestError("conflict", "취소됨"));
    await useSimilarStore.getState().updateFilters(win, { dtw: true });
    expect(useSimilarStore.getState().windows[win]!.session!.filters.dtw).toBe(false);
    expect(useSimilarStore.getState().windows[win]!.session!.dirty).toBe(false);

    spy.mockRejectedValueOnce(new Error("네트워크 오류"));
    await useSimilarStore.getState().updateFilters(win, { pos: true });
    expect(useSimilarStore.getState().windows[win]!.session!.filters.pos).toBe(false);
    expect(useSimilarStore.getState().windows[win]!.session!.dirty).toBe(false);

    spy.mockResolvedValueOnce(
      makeResponse("000660", "2026-10-10", [makeMatch("035420", "NAVER", "2026-08-27", 80)]),
    );
    await useSimilarStore.getState().searchByBars(win, { code: "000660", start: "2026-10-06", end: "2026-10-10" });
    expect(useSimilarStore.getState().windows[win]!.session!.market).toBeNull();

    useSimilarStore.getState().selectCase(win, "035420@2026-08-27", chart);
    spy.mockResolvedValueOnce(
      makeResponse("005930", "2026-10-05", [makeMatch("000660", "SK하이닉스", "2024-07-31", 86)]),
    );
    await useSimilarStore.getState().searchByBars(win2, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
    useSimilarStore.getState().selectCase(win2, "000660@2024-07-31", chart);
    expect(useSimilarStore.getState().windows[win]!.nav).toEqual({
      kind: "free",
      resume: { kind: "case", key: "035420@2026-08-27" },
      cellId: chart,
    });
    expect(useSimilarStore.getState().windows[win2]!.nav).toEqual({
      kind: "case",
      key: "000660@2024-07-31",
      cellId: chart,
    });

    const snapSession = {
      ...useSimilarStore.getState().windows[win2]!.session!,
      matches: [makeMatch("999999", "보존종목", "2026-08-01", 91)],
      bookmarks: ["999999@2026-08-01" as const],
    };
    const savedDoc = {
      ...buildSimilarPatternInput(snapSession, {
        id: "pat-snap",
        name: "스냅샷 패턴",
        memo: "",
        tags: [],
        revision: 1,
      }),
      updatedAt: 1000,
    };
    useSimilarStore.getState().loadSavedPattern(win, savedDoc);
    spy.mockResolvedValueOnce(
      makeResponse("005930", "2026-10-05", [makeMatch("000660", "SK하이닉스", "2024-07-31", 86)]),
    );
    await useSimilarStore.getState().updateFilters(win, { dtw: true });
    const updated = useSimilarStore.getState().windows[win]!.session!;
    expect(updated.savedExtras.map((m) => `${m.code}@${m.end}`)).toContain("999999@2026-08-01");
    expect(updated.savedExtras.find((m) => m.code === "999999")?.score).toBe(91);
  });

  it("prevents zombie mirror restore without similar windows, cancels pending mirror on delete, isolates unconfirmed filters, preserves bookmark dirty on rollback, keeps savedExtras across repeated filter changes after delete, and clears market on non-refine searchByFeatures", async () => {
    const sessionMap = new Map<string, string>();
    const fakeSessionStorage: Storage = {
      get length() { return sessionMap.size; },
      clear: () => sessionMap.clear(),
      getItem: (k) => sessionMap.get(k) ?? null,
      key: (i) => [...sessionMap.keys()][i] ?? null,
      removeItem: (k) => { sessionMap.delete(k); },
      setItem: (k, v) => { sessionMap.set(k, v); },
    };
    const origWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      value: {
        sessionStorage: fakeSessionStorage,
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      configurable: true,
    });
    try {
      const spy = vi.spyOn(api, "searchSimilarPatterns");
      const layoutA = {
        ...structuredClone(DEFAULT_LAYOUT),
        id: "lay-iso-a",
        windows: [...structuredClone(DEFAULT_LAYOUT).windows, { id: win, link: "a" as const, kind: "similar" as const }],
      };
      const layoutNoSim = {
        ...structuredClone(DEFAULT_LAYOUT),
        id: "lay-iso-nosim",
        windows: structuredClone(DEFAULT_LAYOUT).windows.filter((w) => w.kind !== "similar"),
      };
      sessionMap.set(
        "vally:similar:v1:lay-iso-nosim",
        JSON.stringify({
          windows: {
            [win]: {
              session: {
                id: "zombie",
                reference: makeResponse("005930", "2026-10-05", []).reference,
                market: null,
                filters: DEFAULT_SIMILAR_FILTERS,
                matches: [],
                scanned: { total: 1, passedFrame: 1, aboveMinScore: 0 },
                generation: 1,
                lastDay: "2026-10-05",
                elapsedMs: 1,
                cached: false,
                cursorKey: null,
                scrollTop: 0,
                bookmarks: [],
                sort: "score",
                starredOnly: false,
                libId: null,
                libName: null,
                dirty: false,
                snapshotOf: null,
                newAfterDay: null,
                savedExtras: [],
                extraMeta: {},
              },
              history: [],
              nav: { kind: "ref" },
            },
          },
        }),
      );
      useLayoutStore.setState({ layout: layoutNoSim });
      expect(useSimilarStore.getState().windows[win]).toBeUndefined();

      useLayoutStore.setState({ layout: layoutA });
      spy.mockResolvedValueOnce(
        makeResponse("005930", "2026-10-05", [makeMatch("000660", "SK하이닉스", "2024-07-31", 86)]),
      );
      await useSimilarStore.getState().searchByBars(win, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
      clearSimilarMirror("lay-iso-a");
      useSimilarStore.getState().switchLayout("lay-iso-nosim");
      expect(sessionMap.has("vally:similar:v1:lay-iso-a")).toBe(false);

      useLayoutStore.setState({ layout: layoutA });
      spy.mockResolvedValueOnce(
        makeResponse("005930", "2026-10-05", [makeMatch("000660", "SK하이닉스", "2024-07-31", 86)]),
      );
      await useSimilarStore.getState().searchByBars(win, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
      const s1 = useSimilarStore.getState().windows[win]!.session!;
      useSimilarStore.getState().markSaved(win, s1.id, "pat-dirty", "저장패턴", "2026-10-05");

      let rejectFilter!: (err: unknown) => void;
      spy.mockImplementationOnce(() => new Promise((_res, rej) => { rejectFilter = rej; }));
      const pendingFilter = useSimilarStore.getState().updateFilters(win, { dtw: true });
      useSimilarStore.getState().toggleBookmark(win, "000660@2024-07-31");
      rejectFilter(new ApiRequestError("conflict", "취소됨"));
      await pendingFilter;
      expect(useSimilarStore.getState().windows[win]!.session!.filters.dtw).toBe(false);
      expect(useSimilarStore.getState().windows[win]!.session!.dirty).toBe(true);

      let resolveIgnored!: (v: PatternSimilarResponse) => void;
      spy.mockImplementationOnce(() => new Promise((r) => { resolveIgnored = r; }));
      const pendingOpt = useSimilarStore.getState().updateFilters(win, { pos: true });
      spy.mockResolvedValueOnce(makeResponse("000660", "2026-10-10", []));
      await useSimilarStore.getState().searchByBars(win, { code: "000660", start: "2026-10-06", end: "2026-10-10" });
      resolveIgnored(makeResponse("005930", "2026-10-05", []));
      await pendingOpt;
      expect(spy.mock.calls.at(-1)?.[0]?.filters?.pos).toBe(false);
      expect(useSimilarStore.getState().windows[win]!.history[0]?.filters.pos).toBe(false);

      const snapSession = {
        ...useSimilarStore.getState().windows[win]!.session!,
        matches: [makeMatch("999999", "보존종목", "2026-08-01", 91)],
        bookmarks: ["999999@2026-08-01" as const],
      };
      const savedDoc = {
        ...buildSimilarPatternInput(snapSession, { id: "pat-del-snap", name: "삭제스냅", memo: "", tags: [], revision: 1 }),
        updatedAt: 1000,
      };
      useSimilarStore.getState().loadSavedPattern(win, savedDoc);
      useSimilarStore.getState().detachDeletedLibraryPattern("pat-del-snap");
      spy.mockResolvedValueOnce(makeResponse("000660", "2026-10-10", [makeMatch("035420", "NAVER", "2026-08-27", 80)]));
      await useSimilarStore.getState().updateFilters(win, { dtw: true });
      spy.mockResolvedValueOnce(makeResponse("000660", "2026-10-10", [makeMatch("035420", "NAVER", "2026-08-27", 80)]));
      await useSimilarStore.getState().updateFilters(win, { align: false });
      expect(useSimilarStore.getState().windows[win]!.session!.savedExtras.map((m) => m.code)).toContain("999999");

      useSimilarStore.setState((s) => ({
        windows: {
          ...s.windows,
          [win]: {
            ...s.windows[win]!,
            session: { ...s.windows[win]!.session!, market: "kosdaq" },
          },
        },
      }));
      spy.mockResolvedValueOnce(makeResponse("005930", "2026-10-05", []));
      await useSimilarStore.getState().searchByFeatures(win, {
        code: "005930",
        market: null,
        bars: makeResponse("005930", "2026-10-05", []).reference.features,
        frame: makeResponse("005930", "2026-10-05", []).reference.frame,
      });
      expect(useSimilarStore.getState().windows[win]!.session!.market).toBeNull();
    } finally {
      Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true });
    }
  });

  it("keeps in-flight bookmark toggles across updateFilters 200 and marks dirty when rolling back after mid-flight markSaved", async () => {
    const spy = vi.spyOn(api, "searchSimilarPatterns");
    spy.mockResolvedValueOnce(
      makeResponse("005930", "2026-10-05", [
        makeMatch("000660", "SK하이닉스", "2024-07-31", 86),
        makeMatch("035420", "NAVER", "2026-08-27", 79),
      ]),
    );
    await useSimilarStore.getState().searchByBars(win, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
    const s0 = useSimilarStore.getState().windows[win]!.session!;
    useSimilarStore.getState().toggleBookmark(win, "000660@2024-07-31");
    useSimilarStore.getState().markSaved(win, s0.id, "pat-live", "라이브패턴", "2026-10-05");

    let resolveFilter!: (v: PatternSimilarResponse) => void;
    spy.mockImplementationOnce(() => new Promise((r) => { resolveFilter = r; }));
    const p1 = useSimilarStore.getState().updateFilters(win, { dtw: true });
    useSimilarStore.getState().toggleBookmark(win, "000660@2024-07-31");
    useSimilarStore.getState().toggleBookmark(win, "035420@2026-08-27");
    resolveFilter(makeResponse("005930", "2026-10-05", [makeMatch("000660", "SK하이닉스", "2024-07-31", 86)]));
    await p1;
    const afterSuccess = useSimilarStore.getState().windows[win]!.session!;
    expect(afterSuccess.bookmarks).toEqual(["035420@2026-08-27"]);
    expect(afterSuccess.savedExtras.map((m) => m.code)).toContain("035420");

    let rejectFilter!: (err: unknown) => void;
    spy.mockImplementationOnce(() => new Promise((_res, rej) => { rejectFilter = rej; }));
    const p2 = useSimilarStore.getState().updateFilters(win, { pos: true });
    useSimilarStore.getState().markSaved(win, afterSuccess.id, "pat-live", "라이브패턴", "2026-10-05");
    rejectFilter(new ApiRequestError("conflict", "취소됨"));
    await p2;
    const afterRollback = useSimilarStore.getState().windows[win]!.session!;
    expect(afterRollback.filters.pos).toBe(false);
    expect(afterRollback.dirty).toBe(true);
  });

  it("treats link=null similar windows as unlinked and reconciles nav, selectMode, and markCellFree when unlinked", async () => {
    const chartB = windowId("cell-b");
    const chartOff = windowId("cell-off");
    const base = structuredClone(DEFAULT_LAYOUT);
    const chartTemplate = base.windows.find((w) => w.kind === "chart")!;
    useLayoutStore.setState({
      layout: {
        ...base,
        windows: [
          { ...chartTemplate, id: chart, link: "a" as const },
          { ...chartTemplate, id: chartB, link: "b" as const },
          { ...chartTemplate, id: chartOff, link: null },
          { id: win, link: "a", kind: "similar" },
        ],
      },
    });

    const layoutNow = useLayoutStore.getState().layout;
    const chartsNow = chartWindows(layoutNow);
    const cA = chartsNow.find((w) => w.id === chart)!;
    const cB = chartsNow.find((w) => w.id === chartB)!;
    const cOff = chartsNow.find((w) => w.id === chartOff)!;
    const simOff = { id: win, link: null, kind: "similar" as const };
    const simA = { id: win, link: "a" as const, kind: "similar" as const };
    expect(isChartLinkedToSimilar(cA, simA)).toBe(true);
    expect(isChartLinkedToSimilar(cB, simA)).toBe(false);
    expect(isChartLinkedToSimilar(cOff, simA)).toBe(false);
    expect(isChartLinkedToSimilar(cA, simOff)).toBe(false);
    expect(isChartLinkedToSimilar(cB, simOff)).toBe(false);
    expect(isChartLinkedToSimilar(cOff, simOff)).toBe(false);

    vi.spyOn(api, "searchSimilarPatterns").mockResolvedValueOnce(
      makeResponse("005930", "2026-10-05", [makeMatch("000660", "SK하이닉스", "2024-07-31", 86)]),
    );
    await useSimilarStore.getState().searchByBars(win, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
    useSimilarStore.getState().selectCase(win, "000660@2024-07-31", chart);
    useSimilarStore.getState().setSelectMode(chart, true);
    expect(useSimilarStore.getState().windows[win]!.nav).toEqual({
      kind: "case",
      key: "000660@2024-07-31",
      cellId: chart,
    });
    expect(useSimilarStore.getState().selectModeByCell[chart]).toBe(true);

    useLayoutStore.setState((s) => ({
      layout: {
        ...s.layout,
        windows: s.layout.windows.map((w) => (w.id === win ? { ...w, link: null } : w)),
      },
    }));

    expect(useSimilarStore.getState().windows[win]!.nav).toEqual({ kind: "ref" });
    expect(useSimilarStore.getState().selectModeByCell[chart]).toBe(false);

    useSimilarStore.getState().markCellFree(chart);
    useSimilarStore.getState().markCellFree(chartOff);
    useSimilarStore.getState().markCellFree(chartB);
    expect(useSimilarStore.getState().windows[win]!.nav).toEqual({ kind: "ref" });
  });

  it("reconciles stale persisted nav on switchLayout and preserves valid linked nav across boot and layout load", async () => {
    const sessionMap = new Map<string, string>();
    const fakeSessionStorage: Storage = {
      get length() { return sessionMap.size; },
      clear: () => sessionMap.clear(),
      getItem: (k) => sessionMap.get(k) ?? null,
      key: (i) => [...sessionMap.keys()][i] ?? null,
      removeItem: (k) => { sessionMap.delete(k); },
      setItem: (k, v) => { sessionMap.set(k, v); },
    };
    const origWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      value: {
        sessionStorage: fakeSessionStorage,
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      configurable: true,
    });

    const persistedSession = {
      id: "persisted-1",
      reference: makeResponse("005930", "2026-10-05", [makeMatch("000660", "SK하이닉스", "2024-07-31", 86)]).reference,
      market: null,
      filters: DEFAULT_SIMILAR_FILTERS,
      matches: [makeMatch("000660", "SK하이닉스", "2024-07-31", 86)],
      scanned: { total: 100, passedFrame: 10, aboveMinScore: 1 },
      generation: 1,
      lastDay: "2026-10-05",
      elapsedMs: 1,
      cached: false,
      cursorKey: "000660@2024-07-31",
      scrollTop: 0,
      bookmarks: [],
      sort: "score" as const,
      starredOnly: false,
      libId: null,
      libName: null,
      dirty: false,
      snapshotOf: null,
      newAfterDay: null,
      savedExtras: [],
      extraMeta: {},
    };

    const seedMirror = (layoutId: string, nav: unknown) => {
      sessionMap.set(
        `vally:similar:v1:${layoutId}`,
        JSON.stringify({
          windows: {
            [win]: {
              session: persistedSession,
              history: [],
              nav,
            },
          },
        }),
      );
    };

    try {
      const base = structuredClone(DEFAULT_LAYOUT);
      const chartTemplate = base.windows.find((w) => w.kind === "chart")!;

      seedMirror("lay-stale-color", { kind: "case", key: "000660@2024-07-31", cellId: chart });
      useLayoutStore.getState().load({
        ...base,
        id: "lay-stale-color",
        windows: [
          { ...chartTemplate, id: chart, link: "b" as const },
          { id: win, link: "a" as const, kind: "similar" as const },
        ],
      });
      expect(useSimilarStore.getState().windows[win]?.nav).toEqual({ kind: "ref" });

      seedMirror("lay-stale-unlinked-sim", {
        kind: "free",
        resume: { kind: "case", key: "000660@2024-07-31" },
        cellId: chart,
      });
      useLayoutStore.getState().load({
        ...base,
        id: "lay-stale-unlinked-sim",
        windows: [
          { ...chartTemplate, id: chart, link: "a" as const },
          { id: win, link: null, kind: "similar" as const },
        ],
      });
      expect(useSimilarStore.getState().windows[win]?.nav).toEqual({ kind: "ref" });

      seedMirror("lay-stale-missing-cell", { kind: "case", key: "000660@2024-07-31", cellId: windowId("gone-cell") });
      useLayoutStore.getState().load({
        ...base,
        id: "lay-stale-missing-cell",
        windows: [
          { ...chartTemplate, id: chart, link: "a" as const },
          { id: win, link: "a" as const, kind: "similar" as const },
        ],
      });
      expect(useSimilarStore.getState().windows[win]?.nav).toEqual({ kind: "ref" });

      seedMirror("lay-valid-linked", { kind: "case", key: "000660@2024-07-31", cellId: chart });
      useLayoutStore.getState().load({
        ...base,
        id: "lay-valid-linked",
        windows: [
          { ...chartTemplate, id: chart, link: "a" as const },
          { id: win, link: "a" as const, kind: "similar" as const },
        ],
      });
      expect(useSimilarStore.getState().windows[win]?.nav).toEqual({
        kind: "case",
        key: "000660@2024-07-31",
        cellId: chart,
      });

      vi.resetModules();
      seedMirror(DEFAULT_LAYOUT.id, { kind: "case", key: "000660@2024-07-31", cellId: chart });
      const freshLayoutMod = await import("./layout");
      freshLayoutMod.useLayoutStore.setState({
        layout: {
          ...structuredClone(freshLayoutMod.DEFAULT_LAYOUT),
          windows: [
            { ...chartTemplate, id: chart, link: "b" as const },
            { id: win, link: "a" as const, kind: "similar" as const },
          ],
        },
      });
      const freshSimilarMod = await import("./similar");
      expect(freshSimilarMod.useSimilarStore.getState().windows[win]?.nav).toEqual({ kind: "ref" });

      vi.resetModules();
      seedMirror(DEFAULT_LAYOUT.id, { kind: "case", key: "000660@2024-07-31", cellId: chart });
      const bootLayoutMod = await import("./layout");
      const bootSimilarMod = await import("./similar");
      expect(bootSimilarMod.useSimilarStore.getState().windows[win]).toBeUndefined();
      bootLayoutMod.useLayoutStore.getState().load({
        ...structuredClone(bootLayoutMod.DEFAULT_LAYOUT),
        windows: [
          { ...chartTemplate, id: chart, link: "a" as const },
          { id: win, link: "a" as const, kind: "similar" as const },
        ],
      });
      expect(bootSimilarMod.useSimilarStore.getState().windows[win]?.nav).toEqual({
        kind: "case",
        key: "000660@2024-07-31",
        cellId: chart,
      });
    } finally {
      Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true });
    }
  });
});
