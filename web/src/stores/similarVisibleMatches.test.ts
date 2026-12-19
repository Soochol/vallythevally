import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PatternBar } from "../api/generated/PatternBar";
import type { PatternMatchItem } from "../api/generated/PatternMatchItem";
import * as api from "../api/similarPatterns";
import { windowId } from "../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "./layout";
import { useSimilarStore, visibleMatchesOf } from "./similar";

const bar: PatternBar = {
  date: "2026-10-05",
  open: 1,
  high: 2,
  low: 0,
  close: 1,
  volume: 1,
  ma5: 1,
  ma20: 1,
  ma60: 1,
  atr20: 1,
  vma20: 1,
};

function match(end: string, score: number): PatternMatchItem {
  return {
    code: "000660",
    name: "SK하이닉스",
    start: "2026-08-01",
    end: end as PatternMatchItem["end"],
    score,
    components: { body: score, tail: score, gap: score, maPosition: null, volume: null },
    dtwShift: 0,
    dirMismatches: 0,
    frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
    bars: [bar, bar, bar],
    coreStartIndex: 0,
  };
}

describe("visibleMatchesOf reuse", () => {
  const win = windowId("sim-memo");
  const chart = windowId("cell-0");

  beforeEach(async () => {
    vi.restoreAllMocks();
    useSimilarStore.setState({ windows: {}, selectModeByCell: {} });
    const base = structuredClone(DEFAULT_LAYOUT);
    useLayoutStore.setState({
      layout: { ...base, windows: [...base.windows.map((w) => (w.id === chart ? { ...w, link: "a" as const } : w)), { id: win, link: "a", kind: "similar" }] },
    });
    vi.spyOn(api, "searchSimilarPatterns").mockResolvedValue({
      generation: 1,
      lastDay: "2026-10-05",
      reference: {
        code: "005930",
        name: "삼성전자",
        start: "2026-10-01",
        end: "2026-10-05",
        barCount: 3,
        frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
        features: [],
        bars: [bar, bar, bar],
        coreStartIndex: 0,
      },
      scanned: { total: 10, passedFrame: 2, aboveMinScore: 2 },
      matches: [match("2026-08-27", 80), match("2026-09-10", 90)],
      elapsedMs: 1,
      cached: false,
    });
    await useSimilarStore.getState().searchByBars(win, { code: "005930", start: "2026-10-01", end: "2026-10-05" });
  });

  const session = () => useSimilarStore.getState().windows[win]!.session!;

  it("returns the same rows when only the list scroll position changed", () => {
    const before = session();
    const rows = visibleMatchesOf(before);
    useSimilarStore.getState().setScrollTop(win, 240);
    expect(session()).not.toBe(before);
    expect(visibleMatchesOf(session())).toBe(rows);
  });

  it("recomputes when the sort, the bookmarks or the cursor change", () => {
    const rows = visibleMatchesOf(session());
    expect(rows.rows.map((r) => r.match.score)).toEqual([90, 80]);

    useSimilarStore.getState().toggleBookmark(win, "000660@2026-08-27");
    const bookmarked = visibleMatchesOf(session());
    expect(bookmarked).not.toBe(rows);
    expect(bookmarked.rows.find((r) => r.key === "000660@2026-08-27")?.bookmarked).toBe(true);

    useSimilarStore.getState().selectCase(win, "000660@2026-09-10", chart);
    expect(visibleMatchesOf(session()).cursorIndex).toBe(0);

    useSimilarStore.getState().setSort(win, "recent");
    expect(visibleMatchesOf(session()).rows.map((r) => r.match.end)).toEqual(["2026-09-10", "2026-08-27"]);
  });
});
