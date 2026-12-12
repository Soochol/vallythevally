// @vitest-environment happy-dom
import { StrictMode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PatternBar } from "../../api/generated/PatternBar";
import type { PatternMatchItem } from "../../api/generated/PatternMatchItem";
import type { PatternSimilarResponse } from "../../api/generated/PatternSimilarResponse";
import { ApiRequestError } from "../../api/http";
import * as api from "../../api/similarPatterns";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarStore } from "../../stores/similar";
import { DEFAULT_SIMILAR_FILTERS } from "../../stores/similarExplain";
import { SimilarChartHeadTools } from "./SimilarChartHeadTools";
import { SimilarNavBar } from "./SimilarNavBar";
import { SimilarWindow } from "./SimilarWindow";
import { useSimilarHotkeys } from "./useSimilarHotkeys";

const sampleBar: PatternBar = {
  date: "2026-11-06",
  open: 59000,
  high: 60500,
  low: 58800,
  close: 60200,
  volume: 1500000,
  ma5: 59500,
  ma20: 58000,
  ma60: 55000,
  atr20: 1100,
  vma20: 1000000,
};

function sampleResponse(): PatternSimilarResponse {
  return {
    generation: 3,
    lastDay: "2026-11-06",
    reference: {
      code: "005930",
      name: "삼성전자",
      start: "2026-11-02",
      end: "2026-11-06",
      barCount: 3,
      frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
      features: [
        { body: 0.5, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0, ma5Dist: 0.2, ma20Dist: 0.5, dir: "up" },
        { body: 0.5, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0, ma5Dist: 0.2, ma20Dist: 0.5, dir: "up" },
        { body: 0.5, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0, ma5Dist: 0.2, ma20Dist: 0.5, dir: "up" },
      ],
      bars: [sampleBar, sampleBar, sampleBar],
      coreStartIndex: 0,
    },
    scanned: { total: 100, passedFrame: 10, aboveMinScore: 0 },
    matches: [],
    elapsedMs: 4,
    cached: false,
  };
}

describe("SimilarWindow lastRef auto-restore retry", () => {
  const simId = windowId("sim-restore");

  beforeEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    const base = structuredClone(DEFAULT_LAYOUT);
    useLayoutStore.setState({
      layout: {
        ...base,
        id: "lay-restore-test",
        windows: [
          ...base.windows,
          {
            id: simId,
            link: "a",
            kind: "similar",
            lastRef: { code: "005930", start: "2026-11-02", end: "2026-11-06" },
            filters: DEFAULT_SIMILAR_FILTERS,
          },
        ],
      },
    });
    useSimilarStore.setState({ windows: {}, selectModeByCell: {} });
  });

  afterEach(() => {
    cleanup();
  });

  it("retries lastRef auto-restore after an initial 409 conflict without self-cancelling", async () => {
    vi.spyOn(api, "fetchSimilarPatterns").mockResolvedValue([]);
    const searchSpy = vi
      .spyOn(api, "searchSimilarPatterns")
      .mockRejectedValueOnce(new ApiRequestError("conflict", "취소됨"))
      .mockResolvedValueOnce(sampleResponse());

    render(<SimilarWindow id={simId} />);

    await waitFor(
      () => {
        expect(searchSpy).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId("similar-ref-card")).toBeTruthy();
      },
      { timeout: 2000 },
    );
  });

  it("does not cancel a manual search started during the 409 backoff window", async () => {
    vi.spyOn(api, "fetchSimilarPatterns").mockResolvedValue([]);
    let resolveManual!: (v: PatternSimilarResponse) => void;
    const searchSpy = vi
      .spyOn(api, "searchSimilarPatterns")
      .mockRejectedValueOnce(new ApiRequestError("conflict", "취소됨"))
      .mockImplementationOnce(() => new Promise((r) => { resolveManual = r; }));

    render(<SimilarWindow id={simId} />);
    await waitFor(() => expect(searchSpy).toHaveBeenCalledTimes(1));

    const manual = useSimilarStore.getState().searchByBars(simId, {
      code: "000660",
      start: "2026-11-02",
      end: "2026-11-06",
    });
    await new Promise((r) => setTimeout(r, 380));
    expect(searchSpy).toHaveBeenCalledTimes(2);
    resolveManual(sampleResponse());
    await manual;
    expect(useSimilarStore.getState().windows[simId]?.session).not.toBeNull();
  });

  it("recovers from an initial 409 conflict under StrictMode double-mount", async () => {
    vi.spyOn(api, "fetchSimilarPatterns").mockResolvedValue([]);
    const strictSpy = vi
      .spyOn(api, "searchSimilarPatterns")
      .mockRejectedValueOnce(new ApiRequestError("conflict", "취소됨"))
      .mockResolvedValueOnce(sampleResponse());

    render(
      <StrictMode>
        <SimilarWindow id={simId} />
      </StrictMode>,
    );
    await waitFor(
      () => {
        expect(strictSpy).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId("similar-ref-card")).toBeTruthy();
      },
      { timeout: 2000 },
    );
  });
});

function makeMatchItem(code: string, name: string, end: string, score: number): PatternMatchItem {
  return {
    code,
    name,
    start: "2026-09-07",
    end,
    score,
    components: { body: score, tail: score - 2, gap: score - 4, maPosition: null, volume: null },
    dtwShift: 0,
    dirMismatches: 0,
    frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
    bars: [sampleBar, sampleBar, sampleBar],
    coreStartIndex: 0,
  };
}

function HotkeysHost() {
  useSimilarHotkeys(true);
  return null;
}

describe("similar link isolation in UI and hotkeys", () => {
  const simId = windowId("sim-link-dom");
  const chartA = windowId("cell-0");
  const chartB = windowId("cell-b");
  const chartOff = windowId("cell-off");

  beforeEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    const base = structuredClone(DEFAULT_LAYOUT);
    const chartTemplate = base.windows.find((w) => w.kind === "chart")!;
    useLayoutStore.setState({
      layout: {
        ...base,
        id: "lay-link-dom",
        windows: [
          { ...chartTemplate, id: chartA, link: "a" as const, symbol: "005930" },
          { ...chartTemplate, id: chartB, link: "b" as const, symbol: "005930" },
          { ...chartTemplate, id: chartOff, link: null, symbol: "005930" },
          { id: simId, link: "a" as const, kind: "similar" as const },
        ],
      },
      lockedWindows: [],
      groupSymbols: {},
    });
    useSelectionStore.setState({ activeCell: chartA, hoveredCell: null, dialog: null, chartPop: null, toast: null });
    useSimilarStore.setState({ windows: {}, selectModeByCell: {} });
  });

  afterEach(() => {
    cleanup();
  });

  it("clears chart head tools and nav bar and prevents spreading when similar window is switched to link=null", async () => {
    vi.spyOn(api, "searchSimilarPatterns").mockResolvedValueOnce({
      ...sampleResponse(),
      matches: [
        makeMatchItem("000660", "SK하이닉스", "2026-09-11", 88),
        makeMatchItem("035420", "NAVER", "2026-08-14", 81),
      ],
    });
    await useSimilarStore.getState().searchByBars(simId, {
      code: "005930",
      start: "2026-11-02",
      end: "2026-11-06",
    });
    useSimilarStore.getState().selectCase(simId, "000660@2026-09-11", chartA);

    render(
      <div>
        <div data-testid="cell-a">
          <SimilarChartHeadTools cellId={chartA} />
          <SimilarNavBar cellId={chartA} />
        </div>
        <div data-testid="cell-b">
          <SimilarChartHeadTools cellId={chartB} />
          <SimilarNavBar cellId={chartB} />
        </div>
        <div data-testid="cell-off">
          <SimilarChartHeadTools cellId={chartOff} />
          <SimilarNavBar cellId={chartOff} />
        </div>
      </div>,
    );

    expect(screen.getByTestId("cell-a").querySelector('[data-testid="chart-similar-select-toggle"]')).not.toBeNull();
    expect(screen.getByTestId("cell-a").querySelector('[data-testid="similar-nav-bar"]')).not.toBeNull();
    expect(screen.getByTestId("cell-b").querySelector('[data-testid="chart-similar-select-toggle"]')).toBeNull();
    expect(screen.getByTestId("cell-off").querySelector('[data-testid="chart-similar-select-toggle"]')).toBeNull();

    act(() => {
      useLayoutStore.setState((s) => ({
        layout: {
          ...s.layout,
          windows: s.layout.windows.map((w) => (w.id === simId ? { ...w, link: null } : w)),
        },
      }));
    });

    expect(screen.getByTestId("cell-a").querySelector('[data-testid="chart-similar-select-toggle"]')).toBeNull();
    expect(screen.getByTestId("cell-a").querySelector('[data-testid="similar-nav-bar"]')).toBeNull();
    expect(screen.getByTestId("cell-b").querySelector('[data-testid="chart-similar-select-toggle"]')).toBeNull();
    expect(screen.getByTestId("cell-b").querySelector('[data-testid="similar-nav-bar"]')).toBeNull();
    expect(screen.getByTestId("cell-off").querySelector('[data-testid="chart-similar-select-toggle"]')).toBeNull();
    expect(screen.getByTestId("cell-off").querySelector('[data-testid="similar-nav-bar"]')).toBeNull();
  });

  it("does not intercept [, ], B, or Escape hotkeys for stale nav on unlinked or different-color charts", async () => {
    vi.spyOn(api, "searchSimilarPatterns").mockResolvedValueOnce({
      ...sampleResponse(),
      matches: [
        makeMatchItem("000660", "SK하이닉스", "2026-09-11", 88),
        makeMatchItem("035420", "NAVER", "2026-08-14", 81),
      ],
    });
    await useSimilarStore.getState().searchByBars(simId, {
      code: "005930",
      start: "2026-11-02",
      end: "2026-11-06",
    });

    render(<HotkeysHost />);

    const dispatchKey = (key: string) => {
      const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      window.dispatchEvent(ev);
      return ev;
    };

    const session = useSimilarStore.getState().windows[simId]!.session!;
    useSelectionStore.setState({ activeCell: chartB });
    useSimilarStore.setState({
      windows: {
        [simId]: {
          session: { ...session, cursorKey: "000660@2026-09-11" },
          history: [],
          nav: { kind: "case", key: "000660@2026-09-11", cellId: chartB },
          status: "idle",
          error: null,
        },
      },
    });

    expect(dispatchKey("]").defaultPrevented).toBe(false);
    expect(dispatchKey("[").defaultPrevented).toBe(false);
    expect(dispatchKey("b").defaultPrevented).toBe(false);
    expect(dispatchKey("Escape").defaultPrevented).toBe(false);
    expect(useSimilarStore.getState().windows[simId]?.session?.bookmarks).toEqual([]);
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({
      kind: "case",
      key: "000660@2026-09-11",
      cellId: chartB,
    });

    useSelectionStore.setState({ activeCell: chartOff });
    useSimilarStore.setState({
      windows: {
        [simId]: {
          session: { ...session, cursorKey: "000660@2026-09-11" },
          history: [],
          nav: { kind: "free", resume: { kind: "case", key: "000660@2026-09-11" }, cellId: chartOff },
          status: "idle",
          error: null,
        },
      },
    });
    expect(dispatchKey("Escape").defaultPrevented).toBe(false);

    useSelectionStore.setState({ activeCell: chartA });
    useSimilarStore.setState({
      windows: {
        [simId]: {
          session: { ...session, cursorKey: "000660@2026-09-11" },
          history: [],
          nav: { kind: "case", key: "000660@2026-09-11", cellId: chartA },
          status: "idle",
          error: null,
        },
      },
    });
    expect(dispatchKey("]").defaultPrevented).toBe(true);
    expect(useSimilarStore.getState().windows[simId]?.session?.cursorKey).toBe("035420@2026-08-14");
    expect(dispatchKey("b").defaultPrevented).toBe(true);
    expect(useSimilarStore.getState().windows[simId]?.session?.bookmarks).toEqual(["035420@2026-08-14"]);
    expect(dispatchKey("Escape").defaultPrevented).toBe(true);
    expect(useSimilarStore.getState().windows[simId]?.nav).toEqual({ kind: "ref" });
  });
});
