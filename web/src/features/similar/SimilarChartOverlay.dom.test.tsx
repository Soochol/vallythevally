// @vitest-environment happy-dom
import { Profiler, type RefObject } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { PatternBar } from "../../api/generated/PatternBar";
import type { PatternMatchItem } from "../../api/generated/PatternMatchItem";
import type { PatternSimilarResponse } from "../../api/generated/PatternSimilarResponse";
import * as api from "../../api/similarPatterns";
import type { ChartBarsView, ChartController, ChartViewportSnapshot } from "../../chart/ChartController";
import type { ChartHost } from "../../chart/extensions";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarStore } from "../../stores/similar";
import { SimilarChartOverlay } from "./SimilarChartOverlay";
import { SimilarBandSource } from "./similarBandsPrimitive";
import { SimilarNavBar } from "./SimilarNavBar";

const SYMBOL = "005930";
const SIM = windowId("sim-chart");
const CELL = windowId("cell-0");
const SPACING = 10;
const PLOT_WIDTH = 800;
const PLOT_HEIGHT = 400;
const FIRST_VISIBLE = 140;

function dailyBars(count: number, firstDate: string): Bar[] {
  const origin = Date.parse(`${firstDate}T09:00:00+09:00`);
  return Array.from({ length: count }, (_, i) => ({
    t: Math.floor((origin + i * 86_400_000) / 1000),
    o: 1,
    h: 2,
    l: 0,
    c: 1,
    v: 1,
  }));
}

const patternBar: PatternBar = {
  date: "2026-11-06",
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

function matchItem(end: string, score: number): PatternMatchItem {
  return {
    code: SYMBOL,
    name: "삼성전자",
    start: end.slice(0, 8) + "01",
    end: end as PatternMatchItem["end"],
    score,
    components: { body: score, tail: score, gap: score, maPosition: null, volume: null },
    dtwShift: 0,
    dirMismatches: 0,
    frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
    bars: [patternBar, patternBar, patternBar],
    coreStartIndex: 0,
  };
}

const MATCH_ENDS = ["2026-09-11", "2026-08-14", "2026-07-10", "2026-06-12", "2026-05-15", "2026-04-10", "2026-03-13", "2026-02-13"];

function response(): PatternSimilarResponse {
  return {
    generation: 3,
    lastDay: "2026-11-06",
    reference: {
      code: SYMBOL,
      name: "삼성전자",
      start: "2026-11-02",
      end: "2026-11-06",
      barCount: 5,
      frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
      features: [],
      bars: [patternBar, patternBar, patternBar],
      coreStartIndex: 0,
    },
    scanned: { total: 100, passedFrame: 10, aboveMinScore: 0 },
    matches: MATCH_ENDS.map((end, i) => matchItem(end, 90 - i * 2)),
    elapsedMs: 4,
    cached: false,
  };
}

interface ChartFixture {
  readonly controller: ChartController;
  readonly host: HTMLElement;
  readonly requestUpdate: ReturnType<typeof vi.fn>;
  readonly bars: Bar[];
  state: { first: number; hasOlderBars: boolean };
  pan(): void;
  prependOlder(count: number, firstDate: string): void;
}

function makeChart(): ChartFixture {
  const listeners = new Set<() => void>();
  const host = document.createElement("div");
  host.getBoundingClientRect = () => ({ left: 0, top: 0, right: PLOT_WIDTH, bottom: PLOT_HEIGHT, width: PLOT_WIDTH, height: PLOT_HEIGHT, x: 0, y: 0, toJSON: () => ({}) });
  document.body.append(host);
  const requestUpdate = vi.fn();
  const bars = dailyBars(200, "2026-06-01");
  const state = { first: FIRST_VISIBLE, hasOlderBars: true };
  const logicalToX = (index: number) => (index - state.first) * SPACING + SPACING / 2;
  const barsView = (): ChartBarsView => ({ bars, hasOlderBars: state.hasOlderBars, symbol: SYMBOL, period: "D" });
  const snapshot = (): ChartViewportSnapshot => ({
    ...barsView(),
    venue: null,
    ready: true,
    plotRect: { left: 0, top: 0, width: PLOT_WIDTH, height: PLOT_HEIGHT },
    barSpacing: SPACING,
    xToLogical: (x) => (x - SPACING / 2) / SPACING + state.first,
    logicalToX,
  });
  const series = {
    attachPrimitive: (primitive: { attached?: (p: unknown) => void }) => primitive.attached?.({ requestUpdate }),
    detachPrimitive: (primitive: { detached?: () => void }) => primitive.detached?.(),
  };
  const chartHost = {
    el: host,
    chart: { timeScale: () => ({ options: () => ({ barSpacing: SPACING }), logicalToCoordinate: logicalToX }) },
    series: () => series,
  } as unknown as ChartHost;
  const controller = {
    subscribeViewport: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    barsView,
    viewportSnapshot: snapshot,
    attach: (factory: (host: ChartHost) => { dispose(): void }) => {
      const extension = factory(chartHost);
      return () => extension.dispose();
    },
  } as unknown as ChartController;
  return {
    controller,
    host,
    requestUpdate,
    bars,
    state,
    pan() {
      state.first += 1;
      listeners.forEach((listener) => listener());
    },
    prependOlder(count, firstDate) {
      bars.unshift(...dailyBars(count, firstDate));
      state.first += count;
      listeners.forEach((listener) => listener());
    },
  };
}

function pointer(type: string, init: { clientX: number; clientY?: number; shiftKey?: boolean }): Event {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientY: 100, ...init });
  Object.defineProperty(event, "pointerId", { value: 1 });
  return event;
}

class FrameQueue {
  private queue = new Map<number, FrameRequestCallback>();
  private next = 1;
  install() {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const id = this.next++;
      this.queue.set(id, callback);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => void this.queue.delete(id));
  }
  get pending(): number {
    return this.queue.size;
  }
  flush() {
    const callbacks = [...this.queue.values()];
    this.queue.clear();
    act(() => callbacks.forEach((callback) => callback(0)));
  }
}

function resetStores() {
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.localStorage.clear();
  const base = structuredClone(DEFAULT_LAYOUT);
  const chartTemplate = base.windows.find((w) => w.kind === "chart")!;
  useLayoutStore.setState({
    layout: {
      ...base,
      id: "lay-similar-chart",
      windows: [
        { ...chartTemplate, id: CELL, link: "a" as const, symbol: SYMBOL, period: "D" as const },
        { id: SIM, link: "a" as const, kind: "similar" as const },
      ],
    },
    lockedWindows: [],
    groupSymbols: {},
  });
  useSelectionStore.setState({ activeCell: CELL, hoveredCell: null, dialog: null, chartPop: null, toast: null });
  useSimilarStore.setState({ windows: {} });
}

async function searchReference() {
  vi.spyOn(api, "searchSimilarPatterns").mockResolvedValue(response());
  await useSimilarStore.getState().searchByBars(SIM, { code: SYMBOL, start: "2026-11-02", end: "2026-11-06" });
}

function mountOverlay(chart: ChartFixture) {
  const commits = { overlay: 0, nav: 0 };
  const hostRef: RefObject<HTMLElement | null> = { current: chart.host };
  const controllerRef: RefObject<ChartController | null> = { current: chart.controller };
  const view = render(
    <>
      <Profiler id="overlay" onRender={() => void (commits.overlay += 1)}>
        <SimilarChartOverlay cellId={CELL} controllerRef={controllerRef} hostRef={hostRef} />
      </Profiler>
      <Profiler id="nav" onRender={() => void (commits.nav += 1)}>
        <SimilarNavBar cellId={CELL} />
      </Profiler>
    </>,
  );
  return { commits, view };
}

const overlayRoot = () => screen.getByTestId("similar-chart-overlay");
const sceneOf = () => ({
  case: overlayRoot().getAttribute("data-scene-case"),
  after: overlayRoot().getAttribute("data-scene-after-end"),
  selection: overlayRoot().getAttribute("data-scene-selection"),
  draft: overlayRoot().getAttribute("data-scene-draft"),
});

describe("SimilarChartOverlay scene on the chart canvas", () => {
  beforeEach(resetStores);
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("puts the case band and the after-flow end into the scene without any DOM band or label", async () => {
    await searchReference();
    useSimilarStore.getState().selectCase(SIM, "005930@2026-09-11", CELL);
    const chart = makeChart();
    mountOverlay(chart);

    expect(sceneOf()).toEqual({ case: "92-102", after: "112", selection: null, draft: null });
    expect(overlayRoot().textContent).toBe("");
    expect(screen.queryByTestId("similar-case-tag")).toBeNull();
    expect(screen.queryByTestId("similar-after-flow")).toBeNull();
    expect(screen.queryByTestId("similar-case-band")).toBeNull();
    expect(chart.requestUpdate).toHaveBeenCalled();
  });

  it("shows the reference box in the scene when browsing the reference, with no tag until it is dragged", async () => {
    await searchReference();
    const chart = makeChart();
    mountOverlay(chart);

    expect(sceneOf()).toEqual({ case: null, after: null, selection: "154-158", draft: null });
    expect(screen.queryByTestId("similar-sel-tag")).toBeNull();
    expect(screen.queryByTestId("similar-ref-box")).toBeNull();
    expect(screen.queryByTestId("similar-handle-left")).toBeNull();
  });

  it("does not render again while the visible range changes 30 times", async () => {
    await searchReference();
    useSimilarStore.getState().selectCase(SIM, "005930@2026-09-11", CELL);
    const chart = makeChart();
    const { commits } = mountOverlay(chart);
    const rendered = commits.overlay;
    const before = sceneOf();
    const redraws = chart.requestUpdate.mock.calls.length;

    for (let i = 0; i < 30; i += 1) act(() => chart.pan());

    expect(commits.overlay).toBe(rendered);
    expect(sceneOf()).toEqual(before);
    expect(chart.requestUpdate.mock.calls.length).toBe(redraws);
  });

  it("hands the canvas the new indices inside the same notify when older bars are prepended", async () => {
    await searchReference();
    useSimilarStore.getState().selectCase(SIM, "005930@2026-09-11", CELL);
    const chart = makeChart();
    mountOverlay(chart);
    const setResolved = vi.spyOn(SimilarBandSource.prototype, "setResolved");

    act(() => {
      chart.prependOlder(10, "2026-05-22");
      expect(setResolved).toHaveBeenCalledTimes(1);
      expect(setResolved.mock.calls[0]![0]).toMatchObject({ caseRange: { startIdx: 102, endIdx: 112 }, afterEndIdx: 122 });
    });

    expect(sceneOf()).toMatchObject({ case: "102-112", after: "122" });
  });

  it("does not render the overlay or the nav bar again when the match list is scrolled", async () => {
    await searchReference();
    useSimilarStore.getState().selectCase(SIM, "005930@2026-09-11", CELL);
    const chart = makeChart();
    const { commits } = mountOverlay(chart);
    const sessionBefore = useSimilarStore.getState().windows[SIM]?.session;
    const rendered = { ...commits };

    for (const scrollTop of [40, 80, 120, 160]) act(() => useSimilarStore.getState().setScrollTop(SIM, scrollTop));

    expect(useSimilarStore.getState().windows[SIM]?.session).not.toBe(sessionBefore);
    expect(useSimilarStore.getState().windows[SIM]?.session?.scrollTop).toBe(160);
    expect(commits).toEqual(rendered);
  });
});

describe("SimilarChartOverlay selecting a range", () => {
  const frames = new FrameQueue();

  beforeEach(() => {
    resetStores();
    frames.install();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  const xOfIndex = (index: number) => (index - FIRST_VISIBLE) * SPACING + SPACING / 2;

  async function startSelecting() {
    await searchReference();
    const chart = makeChart();
    const mounted = mountOverlay(chart);
    return { chart, ...mounted };
  }

  it("updates the draft at most once per frame however many pointer moves arrive", async () => {
    const { chart, commits } = await startSelecting();
    const startX = xOfIndex(170);
    act(() => void chart.host.dispatchEvent(pointer("pointerdown", { clientX: startX, shiftKey: true })));
    const rendered = commits.overlay;
    const redraws = chart.requestUpdate.mock.calls.length;

    for (let step = 1; step <= 12; step += 1) window.dispatchEvent(pointer("pointermove", { clientX: startX + step * 4 }));
    expect(frames.pending).toBe(1);
    expect(commits.overlay).toBe(rendered);
    expect(chart.requestUpdate.mock.calls.length).toBe(redraws);

    frames.flush();
    expect(commits.overlay).toBe(rendered + 1);
    expect(chart.requestUpdate.mock.calls.length).toBe(redraws + 1);
    expect(sceneOf().draft).toBe("true");
    expect(sceneOf().selection).toBe("170-175");

    for (let step = 13; step <= 20; step += 1) window.dispatchEvent(pointer("pointermove", { clientX: startX + step * 4 }));
    frames.flush();
    expect(commits.overlay).toBe(rendered + 2);
    expect(chart.requestUpdate.mock.calls.length).toBe(redraws + 2);

    frames.flush();
    expect(commits.overlay).toBe(rendered + 2);
  });

  it("shows the range tag only while dragging and searches with the dragged range on release", async () => {
    const { chart } = await startSelecting();
    const search = vi.mocked(api.searchSimilarPatterns);
    search.mockClear();
    expect(screen.queryByTestId("similar-sel-tag")).toBeNull();

    act(() => void chart.host.dispatchEvent(pointer("pointerdown", { clientX: xOfIndex(170), shiftKey: true })));
    window.dispatchEvent(pointer("pointermove", { clientX: xOfIndex(175) }));
    frames.flush();
    expect(screen.getByTestId("similar-sel-tag").textContent).toMatch(/^6봉 · \d\d\.\d\d–\d\d\.\d\d$/);

    await act(async () => void window.dispatchEvent(pointer("pointerup", { clientX: xOfIndex(175) })));
    expect(screen.queryByTestId("similar-sel-tag")).toBeNull();
    expect(sceneOf().draft).toBeNull();
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0]![0]).toMatchObject({ ref: { kind: "bars", code: SYMBOL, start: "2026-11-18", end: "2026-11-23" } });
  });

  it("resizes from the right edge of the reference box by hit test and moves from its body", async () => {
    const { chart } = await startSelecting();
    const search = vi.mocked(api.searchSimilarPatterns);
    search.mockClear();
    const rightEdge = xOfIndex(158) + SPACING * 0.45;

    act(() => void chart.host.dispatchEvent(pointer("pointerdown", { clientX: rightEdge })));
    window.dispatchEvent(pointer("pointermove", { clientX: rightEdge + 20 }));
    frames.flush();
    expect(sceneOf()).toMatchObject({ selection: "154-160", draft: "true" });
    await act(async () => void window.dispatchEvent(pointer("pointerup", { clientX: rightEdge + 20 })));
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0]![0]).toMatchObject({ ref: { start: "2026-11-02", end: "2026-11-08" } });
    search.mockClear();

    await searchReference();
    search.mockClear();
    const body = xOfIndex(156);
    act(() => void chart.host.dispatchEvent(pointer("pointerdown", { clientX: body })));
    window.dispatchEvent(pointer("pointermove", { clientX: body - 30 }));
    frames.flush();
    expect(sceneOf()).toMatchObject({ selection: "151-155", draft: "true" });
    await act(async () => void window.dispatchEvent(pointer("pointerup", { clientX: body - 30 })));
    expect(search.mock.calls[0]![0]).toMatchObject({ ref: { start: "2026-10-30", end: "2026-11-03" } });
  });

  it("reports the hover target through the host cursor attribute", async () => {
    const { chart } = await startSelecting();
    const leftEdge = xOfIndex(154) - SPACING * 0.45;
    const hover = (clientX: number) => act(() => void chart.host.dispatchEvent(pointer("pointermove", { clientX })));

    hover(leftEdge);
    expect(chart.host.dataset.similarCursor).toBe("resize");
    hover(xOfIndex(156));
    expect(chart.host.dataset.similarCursor).toBe("move");
    hover(xOfIndex(180));
    expect(chart.host.dataset.similarCursor).toBeUndefined();

    act(() => void chart.host.dispatchEvent(pointer("pointerdown", { clientX: xOfIndex(156) })));
    expect(chart.host.dataset.similarCursor).toBe("grabbing");
    await act(async () => void window.dispatchEvent(pointer("pointerup", { clientX: xOfIndex(156) })));
    expect(chart.host.dataset.similarCursor).toBeUndefined();
  });

  it("starts a new selection with Shift over the reference box", async () => {
    await searchReference();
    const chart = makeChart();
    mountOverlay(chart);
    const search = vi.mocked(api.searchSimilarPatterns);
    search.mockClear();
    const body = xOfIndex(156);

    act(() => void chart.host.dispatchEvent(pointer("pointerdown", { clientX: body, shiftKey: true })));
    window.dispatchEvent(pointer("pointermove", { clientX: body + 40 }));
    frames.flush();
    expect(sceneOf()).toMatchObject({ selection: "156-160", draft: "true" });

    await act(async () => void window.dispatchEvent(pointer("pointerup", { clientX: body + 40 })));
    expect(search.mock.calls[0]![0]).toMatchObject({ ref: { kind: "bars", start: "2026-11-04", end: "2026-11-08" } });
  });

  it("leaves a plain press outside the band to the chart", async () => {
    const { chart } = await startSelecting();
    const search = vi.mocked(api.searchSimilarPatterns);
    search.mockClear();
    const press = pointer("pointerdown", { clientX: xOfIndex(170) });
    act(() => void chart.host.dispatchEvent(press));
    window.dispatchEvent(pointer("pointermove", { clientX: xOfIndex(176) }));
    await act(async () => void window.dispatchEvent(pointer("pointerup", { clientX: xOfIndex(176) })));
    expect(press.defaultPrevented).toBe(false);
    expect(search).not.toHaveBeenCalled();
  });

  it("offers the last five bars before the first search and searches once they are dragged", async () => {
    const search = vi.spyOn(api, "searchSimilarPatterns").mockResolvedValue(response());
    const chart = makeChart();
    mountOverlay(chart);
    expect(sceneOf().selection).toBe("195-199");
    expect(overlayRoot().getAttribute("data-scene-suggested")).toBe("true");

    act(() => void chart.host.dispatchEvent(pointer("pointerdown", { clientX: xOfIndex(197) })));
    window.dispatchEvent(pointer("pointermove", { clientX: xOfIndex(195) }));
    frames.flush();
    await act(async () => void window.dispatchEvent(pointer("pointerup", { clientX: xOfIndex(195) })));
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0]![0]).toMatchObject({ ref: { start: "2026-12-11", end: "2026-12-15" } });
  });

  it("drops the draft without searching when Escape is pressed mid-drag", async () => {
    const { chart } = await startSelecting();
    const search = vi.mocked(api.searchSimilarPatterns);
    search.mockClear();
    act(() => void chart.host.dispatchEvent(pointer("pointerdown", { clientX: xOfIndex(170), shiftKey: true })));
    window.dispatchEvent(pointer("pointermove", { clientX: xOfIndex(176) }));
    frames.flush();
    expect(sceneOf().draft).toBe("true");

    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(sceneOf().draft).toBeNull();
    expect(frames.pending).toBe(0);
    expect(search).not.toHaveBeenCalled();
  });
});

function setFreeNav(resume: { kind: "ref" } | { kind: "case"; key: string }) {
  useSimilarStore.setState((s) => ({
    windows: { ...s.windows, [SIM]: { ...s.windows[SIM]!, nav: { kind: "free", resume: resume as never, cellId: CELL } } },
  }));
}

describe("SimilarNavBar on the chart", () => {
  beforeEach(resetStores);
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
  });

  async function openCase(key: string) {
    await searchReference();
    useSimilarStore.getState().selectCase(SIM, key as never, CELL);
  }

  it("shows only step buttons, the position, the score, the star and the return button for a case", async () => {
    await openCase("005930@2026-08-14");
    render(<SimilarNavBar cellId={CELL} />);

    const bar = screen.getByTestId("similar-nav-bar");
    expect(bar.getAttribute("data-nav-kind")).toBe("case");
    expect(screen.getByTestId("similar-nav-pos").textContent).toBe("2 / 8");
    expect(screen.getByTestId("similar-nav-score").textContent).toBe("88");
    expect(bar.textContent).toBe("‹2 / 8›88☆돌아가기");
    expect(bar.textContent).not.toContain("삼성전자");
    expect(bar.textContent).not.toContain("Esc");
    expect(bar.querySelector("kbd, .ui-kbd")).toBeNull();
    const back = screen.getByTestId("similar-nav-ref");
    expect(back.getAttribute("title")).toBe("기준으로 돌아가기 (Esc)");
    expect(back.getAttribute("aria-label")).toBe("기준으로 돌아가기 (Esc)");
  });

  it("shows the resume bar for a case as 사례 position, 기준 and close without the old sentence", async () => {
    await openCase("005930@2026-08-14");
    setFreeNav({ kind: "case", key: "005930@2026-08-14" });
    render(<SimilarNavBar cellId={CELL} />);

    const bar = screen.getByTestId("similar-nav-bar");
    expect(bar.getAttribute("data-nav-kind")).toBe("free");
    expect(screen.getByTestId("similar-nav-resume").textContent).toBe("↶ 사례 2/8");
    expect(screen.getByTestId("similar-nav-ref").textContent).toBe("기준");
    expect(screen.getByTestId("similar-nav-dismiss").textContent).toBe("×");
    expect(bar.textContent).toBe("↶ 사례 2/8기준×");
    expect(bar.textContent).not.toContain("유사 패턴 검색이 그대로 있어요");
  });
});

describe("SimilarNavBar resume bar for the reference", () => {
  beforeEach(resetStores);
  afterEach(cleanup);

  it("returns to the reference with a single 기준 button and no extra reference button", async () => {
    await searchReference();
    setFreeNav({ kind: "ref" });
    render(<SimilarNavBar cellId={CELL} />);

    expect(screen.getByTestId("similar-nav-resume").textContent).toBe("↶ 기준");
    expect(screen.queryByTestId("similar-nav-ref")).toBeNull();
    expect(screen.getByTestId("similar-nav-bar").textContent).toBe("↶ 기준×");
  });
});
