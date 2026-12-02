import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PatternSimilarResponse } from "../../api/generated/PatternSimilarResponse";
import * as api from "../../api/similarPatterns";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarStore } from "../../stores/similar";
import {
  installSimilarLayoutWatcher,
  navigateStepCase,
  navigateToCase,
  navigateToRef,
  resumeFromFree,
} from "./navigate";

function sampleResponse(): PatternSimilarResponse {
  return {
    generation: 21,
    lastDay: "2026-11-06",
    reference: {
      code: "005930",
      name: "삼성전자",
      start: "2026-11-02",
      end: "2026-11-06",
      barCount: 5,
      frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
      features: [],
      bars: [],
      coreStartIndex: 0,
    },
    scanned: { total: 5000, passedFrame: 120, aboveMinScore: 2 },
    matches: [
      {
        code: "000660",
        name: "SK하이닉스",
        start: "2026-09-07",
        end: "2026-09-11",
        score: 88,
        components: { body: 90, tail: 85, gap: 84, maPosition: null, volume: null },
        dtwShift: 0,
        dirMismatches: 0,
        frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
        bars: [],
        coreStartIndex: 0,
      },
      {
        code: "035420",
        name: "NAVER",
        start: "2026-08-10",
        end: "2026-08-14",
        score: 81,
        components: { body: 82, tail: 80, gap: 79, maPosition: null, volume: null },
        dtwShift: 0,
        dirMismatches: 0,
        frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
        bars: [],
        coreStartIndex: 0,
      },
    ],
    elapsedMs: 6,
    cached: false,
  };
}

describe("similar navigate state machine", () => {
  let stopWatcher: (() => void) | null = null;

  beforeEach(() => {
    useSimilarStore.setState({ windows: {}, selectModeByCell: {} });
    useLayoutStore.setState({ layout: DEFAULT_LAYOUT, lockedWindows: [], groupSymbols: {} });
    vi.restoreAllMocks();
    vi.spyOn(api, "searchSimilarPatterns").mockResolvedValue(sampleResponse());
  });

  afterEach(() => {
    stopWatcher?.();
    stopWatcher = null;
  });

  it("jumps to case without triggering markCellFree, transitions to free on user change, and resumes", async () => {
    const layout = useLayoutStore.getState();
    const firstChart = chartWindows(layout.layout)[0]!;
    layout.setSymbol(firstChart.id, { code: "005930" });
    layout.setPeriod(firstChart.id, "D");
    useSelectionStore.getState().setActiveCell(firstChart.id);
    const simId = layout.openWindow("similar")!;

    stopWatcher = installSimilarLayoutWatcher();

    await useSimilarStore.getState().searchByBars(simId, {
      code: "005930",
      start: "2026-11-02",
      end: "2026-11-06",
    });

    expect(navigateToCase(simId, "000660@2026-09-11", firstChart.id)).toBe(true);
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({
      kind: "case",
      key: "000660@2026-09-11",
      cellId: firstChart.id,
    });
    expect(chartWindows(useLayoutStore.getState().layout).find((c) => c.id === firstChart.id)?.symbol).toBe("000660");

    expect(navigateStepCase(simId, 1, firstChart.id)).toBe(true);
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({
      kind: "case",
      key: "035420@2026-08-14",
      cellId: firstChart.id,
    });

    useLayoutStore.getState().setPeriod(firstChart.id, "W");
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({
      kind: "free",
      resume: { kind: "case", key: "035420@2026-08-14" },
      cellId: firstChart.id,
    });

    expect(resumeFromFree(simId)).toBe(true);
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({
      kind: "case",
      key: "035420@2026-08-14",
      cellId: firstChart.id,
    });
    expect(chartWindows(useLayoutStore.getState().layout).find((c) => c.id === firstChart.id)?.period).toBe("D");

    expect(navigateToRef(simId, firstChart.id)).toBe(true);
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({ kind: "ref" });
    expect(chartWindows(useLayoutStore.getState().layout).find((c) => c.id === firstChart.id)?.symbol).toBe("005930");
  });

  it("refuses case jump on locked chart and preserves or transitions nav during filter refine", async () => {
    const layout = useLayoutStore.getState();
    const firstChart = chartWindows(layout.layout)[0]!;
    layout.setSymbol(firstChart.id, { code: "005930" });
    layout.setPeriod(firstChart.id, "D");
    useSelectionStore.getState().setActiveCell(firstChart.id);
    const simId = layout.openWindow("similar")!;

    await useSimilarStore.getState().searchByBars(simId, {
      code: "005930",
      start: "2026-11-02",
      end: "2026-11-06",
    });

    useLayoutStore.setState({ lockedWindows: [firstChart.id] });
    expect(navigateToCase(simId, "000660@2026-09-11", firstChart.id)).toBe(false);
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({ kind: "ref" });
    expect(chartWindows(useLayoutStore.getState().layout).find((c) => c.id === firstChart.id)?.symbol).toBe("005930");

    useLayoutStore.setState({ lockedWindows: [] });
    expect(navigateToCase(simId, "000660@2026-09-11", firstChart.id)).toBe(true);

    await useSimilarStore.getState().updateFilters(simId, { pos: true });
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({
      kind: "case",
      key: "000660@2026-09-11",
      cellId: firstChart.id,
    });

    vi.spyOn(api, "searchSimilarPatterns").mockResolvedValueOnce({
      ...sampleResponse(),
      matches: [sampleResponse().matches[1]!],
    });
    await useSimilarStore.getState().updateFilters(simId, { dtw: true });
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({
      kind: "free",
      resume: { kind: "ref" },
      cellId: firstChart.id,
    });
  });
});
