import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { PatternSimilarResponse } from "../../api/generated/PatternSimilarResponse";
import * as api from "../../api/similarPatterns";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarStore } from "../../stores/similar";
import { attachController } from "../grid/controllers";
import { findSimilarWindowForCell, findTargetChartForSimilar } from "./linkedSimilar";
import {
  applyPendingFocus,
  installSimilarLayoutWatcher,
  jumpChartToRange,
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
    const base = structuredClone(DEFAULT_LAYOUT);
    const linkedLayout = {
      ...base,
      windows: base.windows.map((w) => (w.kind === "chart" ? { ...w, link: "a" as const } : w)),
    };
    useLayoutStore.setState({ layout: linkedLayout, lockedWindows: [], groupSymbols: {} });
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
    expect(chartWindows(useLayoutStore.getState().layout).find((c) => c.id === firstChart.id)?.period).toBe("W");

    expect(navigateToRef(simId, firstChart.id)).toBe(true);
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({ kind: "ref" });
    expect(chartWindows(useLayoutStore.getState().layout).find((c) => c.id === firstChart.id)?.symbol).toBe("005930");
  });

  it("turns off range selection on every linked chart when a case is opened", async () => {
    const layout = useLayoutStore.getState();
    const firstChart = chartWindows(layout.layout)[0]!;
    layout.setSymbol(firstChart.id, { code: "005930" });
    const simId = layout.openWindow("similar")!;
    await useSimilarStore.getState().searchByBars(simId, { code: "005930", start: "2026-11-02", end: "2026-11-06" });
    useSimilarStore.getState().setSelectMode(firstChart.id, true);

    expect(navigateToCase(simId, "000660@2026-09-11", firstChart.id)).toBe(true);

    expect(useSimilarStore.getState().selectModeByCell[firstChart.id]).toBe(false);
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

  it("jumps to pending.start when range straddles bars[0] with older bars, clears pendingFocus on layout switch, dismisses other free bars on navigateToRef, and respects link changes", async () => {
    const makeBar = (iso: string): Bar => ({
      t: Math.floor(Date.parse(`${iso}T09:00:00+09:00`) / 1000),
      o: 100,
      h: 110,
      l: 95,
      c: 105,
      v: 1000,
    });
    const layout = useLayoutStore.getState();
    const firstChart = chartWindows(layout.layout)[0]!;
    layout.setSymbol(firstChart.id, { code: "000660" });
    layout.setPeriod(firstChart.id, "D");

    let currentBars: Bar[] = [makeBar("2026-09-09"), makeBar("2026-09-10"), makeBar("2026-09-11")];
    let hasOlder = true;
    const focusVisibleRange = vi.fn();
    const jumpToDate = vi.fn();
    const endJumpMode = vi.fn();
    const loadDate = vi.fn(async (date: string) => {
      if (date <= "2026-09-07") {
        currentBars = [
          makeBar("2026-09-07"),
          makeBar("2026-09-08"),
          ...currentBars,
        ];
        hasOlder = false;
      }
      return "moved" as const;
    });
    const unregister = attachController(firstChart.id, {
      viewportSnapshot: () => ({
        bars: currentBars,
        hasOlderBars: hasOlder,
        venue: null,
        symbol: "000660",
        period: "D",
        ready: true,
        plotRect: { left: 0, top: 0, width: 400, height: 300 },
        barSpacing: 8,
        xToLogical: (x: number) => x / 8,
        logicalToX: (i: number) => i * 8,
      }),
      focusVisibleRange,
      jumpBadgeState: () => null,
      endJumpMode,
      loadDate,
      jumpToDate,
    } as never);
    try {
      expect(jumpChartToRange(firstChart.id, "000660", "2026-09-07", "2026-09-11", 10)).toBe(true);
      await vi.waitFor(() => {
        expect(loadDate).toHaveBeenCalledWith("2026-09-07");
        expect(jumpToDate).not.toHaveBeenCalled();
        expect(focusVisibleRange).toHaveBeenCalledTimes(1);
      });

      hasOlder = true;
      currentBars = [makeBar("2026-09-09")];
      loadDate.mockClear();
      focusVisibleRange.mockClear();
      useLayoutStore.getState().setSymbol(firstChart.id, { code: "005930" });
      jumpChartToRange(firstChart.id, "000660", "2026-09-07", "2026-09-11", 10);
      useSimilarStore.getState().switchLayout("other-layout");
      expect(applyPendingFocus(firstChart.id)).toBe(false);
    } finally {
      unregister();
    }

    const resetBase = structuredClone(DEFAULT_LAYOUT);
    useLayoutStore.setState({
      layout: {
        ...resetBase,
        windows: resetBase.windows.map((w) => (w.kind === "chart" ? { ...w, link: "a" as const } : w)),
      },
      lockedWindows: [],
      groupSymbols: {},
    });
    const sim1 = useLayoutStore.getState().openWindow("similar")!;
    const sim2 = useLayoutStore.getState().openWindow("similar")!;
    const chart0 = chartWindows(useLayoutStore.getState().layout)[0]!;
    await useSimilarStore.getState().searchByBars(sim1, { code: "005930", start: "2026-11-02", end: "2026-11-06" });
    await useSimilarStore.getState().searchByBars(sim2, { code: "005930", start: "2026-11-02", end: "2026-11-06" });
    expect(navigateToCase(sim1, "000660@2026-09-11", chart0.id)).toBe(true);
    expect(navigateToCase(sim2, "035420@2026-08-14", chart0.id)).toBe(true);
    expect(navigateToRef(sim2, chart0.id)).toBe(true);
    expect(useSimilarStore.getState().windows[sim1]?.nav).toMatchObject({ kind: "free", dismissed: true });

    const curLayout = useLayoutStore.getState().layout;
    useLayoutStore.setState({
      layout: {
        ...curLayout,
        windows: curLayout.windows.map((w) =>
          w.id === sim1 ? { ...w, link: "a" } : w.kind === "chart" ? { ...w, link: "b" } : w,
        ),
      },
    });
    expect(findTargetChartForSimilar(sim1)).toBeNull();
    expect(findTargetChartForSimilar(sim1, chart0.id)).toBeNull();
    expect(useSimilarStore.getState().windows[sim1]?.nav).toEqual({ kind: "ref" });

    const symbolBefore = chartWindows(useLayoutStore.getState().layout).find((c) => c.id === chart0.id)?.symbol;
    expect(navigateToCase(sim1, "035420@2026-08-14", chart0.id)).toBe(true);
    expect(chartWindows(useLayoutStore.getState().layout).find((c) => c.id === chart0.id)?.symbol).toBe(symbolBefore);
    expect(useSimilarStore.getState().windows[sim1]?.nav).toEqual({ kind: "ref" });
  });

  it("does not target or link any chart when similar window link is turned off (null)", async () => {
    const base = structuredClone(DEFAULT_LAYOUT);
    const chartTemplate = base.windows.find((w) => w.kind === "chart")!;
    const chartAId = chartTemplate.id;
    const chartBId = `${chartAId}-b` as typeof chartAId;
    const chartOffId = `${chartAId}-off` as typeof chartAId;
    useLayoutStore.setState({
      layout: {
        ...base,
        windows: [
          { ...chartTemplate, id: chartAId, link: "a" as const, symbol: "005930" },
          { ...chartTemplate, id: chartBId, link: "b" as const, symbol: "005930" },
          { ...chartTemplate, id: chartOffId, link: null, symbol: "005930" },
        ],
      },
      lockedWindows: [],
      groupSymbols: {},
    });
    useSelectionStore.getState().setActiveCell(chartAId);
    const simId = useLayoutStore.getState().openWindow("similar")!;
    await useSimilarStore.getState().searchByBars(simId, {
      code: "005930",
      start: "2026-11-02",
      end: "2026-11-06",
    });
    expect(navigateToCase(simId, "000660@2026-09-11", chartAId)).toBe(true);
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({
      kind: "case",
      key: "000660@2026-09-11",
      cellId: chartAId,
    });

    useLayoutStore.setState((s) => ({
      layout: {
        ...s.layout,
        windows: s.layout.windows.map((w) => (w.id === simId ? { ...w, link: null } : w)),
      },
    }));

    const layoutAfterOff = useLayoutStore.getState().layout;
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({ kind: "ref" });
    expect(findSimilarWindowForCell(layoutAfterOff, chartAId)).toBeNull();
    expect(findSimilarWindowForCell(layoutAfterOff, chartBId)).toBeNull();
    expect(findSimilarWindowForCell(layoutAfterOff, chartOffId)).toBeNull();
    expect(findTargetChartForSimilar(simId)).toBeNull();
    expect(findTargetChartForSimilar(simId, chartAId)).toBeNull();
    expect(findTargetChartForSimilar(simId, chartOffId)).toBeNull();

    const symbolABefore = chartWindows(layoutAfterOff).find((c) => c.id === chartAId)?.symbol;
    const symbolBBefore = chartWindows(layoutAfterOff).find((c) => c.id === chartBId)?.symbol;
    const symbolOffBefore = chartWindows(layoutAfterOff).find((c) => c.id === chartOffId)?.symbol;
    expect(navigateToCase(simId, "035420@2026-08-14")).toBe(true);
    const layoutAfterClick = useLayoutStore.getState().layout;
    expect(chartWindows(layoutAfterClick).find((c) => c.id === chartAId)?.symbol).toBe(symbolABefore);
    expect(chartWindows(layoutAfterClick).find((c) => c.id === chartBId)?.symbol).toBe(symbolBBefore);
    expect(chartWindows(layoutAfterClick).find((c) => c.id === chartOffId)?.symbol).toBe(symbolOffBefore);
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({ kind: "ref" });
    expect(useSimilarStore.getState().windows[simId]?.session?.cursorKey).toBe("035420@2026-08-14");
  });

  it("exits active past-view cutoff before focusing similar range and loads older daily pages via loadDate without jumpToDate", async () => {
    const makeBar = (iso: string): Bar => ({
      t: Math.floor(Date.parse(`${iso}T09:00:00+09:00`) / 1000),
      o: 100,
      h: 110,
      l: 95,
      c: 105,
      v: 1000,
    });
    const layout = useLayoutStore.getState();
    const firstChart = chartWindows(layout.layout)[0]!;
    layout.setSymbol(firstChart.id, { code: "000660" });
    layout.setPeriod(firstChart.id, "D");

    let activeCutoff = true;
    const cutBars = [makeBar("2026-09-07"), makeBar("2026-09-08"), makeBar("2026-09-11")];
    const fullBars = [
      ...cutBars,
      makeBar("2026-09-14"),
      makeBar("2026-09-15"),
      makeBar("2026-09-16"),
    ];
    let barsAfterExit = fullBars;
    let hasOlder = false;
    const focusVisibleRange = vi.fn();
    const jumpToDate = vi.fn();
    const endJumpMode = vi.fn(() => {
      activeCutoff = false;
    });
    const loadDate = vi.fn(async (date: string) => {
      if (date === "2026-09-20") {
        barsAfterExit = [...barsAfterExit, makeBar("2026-09-18"), makeBar("2026-09-20")];
      } else if (date === "2026-08-10") {
        barsAfterExit = [makeBar("2026-08-10"), makeBar("2026-08-11"), ...barsAfterExit];
        hasOlder = false;
      }
      return "moved" as const;
    });

    const unregister = attachController(firstChart.id, {
      viewportSnapshot: () => ({
        bars: activeCutoff ? cutBars : barsAfterExit,
        hasOlderBars: hasOlder,
        venue: null,
        symbol: "000660",
        period: "D",
        ready: true,
        plotRect: { left: 0, top: 0, width: 400, height: 300 },
        barSpacing: 8,
        xToLogical: (x: number) => x / 8,
        logicalToX: (i: number) => i * 8,
      }),
      focusVisibleRange,
      jumpBadgeState: () =>
        activeCutoff
          ? { date: "2026-09-11", viewingDate: "2026-09-11", receiving: false, returningToLive: false, unadjustedDays: [], compareHidden: false }
          : null,
      endJumpMode,
      loadDate,
      jumpToDate,
    } as never);

    try {
      expect(jumpChartToRange(firstChart.id, "000660", "2026-09-07", "2026-09-11", 10)).toBe(true);
      expect(endJumpMode).toHaveBeenCalledTimes(1);
      expect(activeCutoff).toBe(false);
      expect(focusVisibleRange).toHaveBeenCalledTimes(1);
      expect(jumpToDate).not.toHaveBeenCalled();

      focusVisibleRange.mockClear();
      hasOlder = true;
      expect(jumpChartToRange(firstChart.id, "000660", "2026-08-10", "2026-09-20", 10)).toBe(true);
      await vi.waitFor(() => {
        expect(loadDate.mock.calls).toEqual([["2026-09-20"], ["2026-08-10"]]);
        expect(focusVisibleRange).toHaveBeenCalledTimes(1);
      });
      expect(jumpToDate).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });
});
