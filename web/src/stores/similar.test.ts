import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PatternBar } from "../api/generated/PatternBar";
import type { PatternMatchItem } from "../api/generated/PatternMatchItem";
import type { PatternSimilarResponse } from "../api/generated/PatternSimilarResponse";
import { ApiRequestError } from "../api/http";
import * as api from "../api/similarPatterns";
import { DEFAULT_SIMILAR_FILTERS } from "../features/similar/explain";
import { windowId } from "../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "./layout";
import { parsePersistedMirror, useSimilarStore, visibleMatchesOf } from "./similar";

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
      layout: { ...base, windows: [...base.windows, { id: win, link: "a", kind: "similar" }] },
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
});
