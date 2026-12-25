// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DrawingBody } from "../../chart/drawings/types";
import { windowId } from "../../layout/kinds";
import { useDrawingSession } from "../../stores/drawingSession";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

const CELL = windowId("cell-0");
const EMPTY_TARGETS: readonly never[] = [];

const state = vi.hoisted(() => ({
  drawings: [] as DrawingBody[],
  frameListeners: new Set<() => void>(),
  targetListeners: new Set<() => void>(),
  el: null as HTMLElement | null,
}));

vi.mock("../../chart/drawings/DrawingSurface", () => ({
  surfaceFor: () => ({
    cellId: CELL,
    host: {
      el: state.el!,
      view: () => ({ symbol: "005930", venue: "combined", period: "D" }),
      bars: () => [],
    },
    selected: () => {
      const ids = useDrawingSession.getState().cells[CELL]?.selected ?? [];
      return state.drawings.filter((d) => ids.includes(d.id));
    },
    resolveDrawing: () => ({ kind: "shown", target: { key: "price" } }),
    selectionBounds: () => ({ x1: 100, y1: 100, x2: 200, y2: 180 }),
    selectionPaneBounds: () => ({ top: 0, height: 400, width: 800 }),
    onFrame: (cb: () => void) => {
      state.frameListeners.add(cb);
      return () => state.frameListeners.delete(cb);
    },
    onTargets: (cb: () => void) => {
      state.targetListeners.add(cb);
      return () => state.targetListeners.delete(cb);
    },
    drawingTargets: () => EMPTY_TARGETS,
    updateSelected: (update: (d: DrawingBody) => DrawingBody) => {
      const ids = new Set(useDrawingSession.getState().cells[CELL]?.selected ?? []);
      state.drawings = state.drawings.map((d) => (ids.has(d.id) ? update(d) : d));
      useDrawingSession.getState().patchCell(CELL, { selected: [...ids] });
    },
    sync: {
      loadError: () => null,
      drawings: () => state.drawings,
      subscribe: () => () => {},
      version: () => 0,
    },
    reorder: vi.fn(),
    openEditor: vi.fn(),
    clone: vi.fn(),
    remove: vi.fn(),
    focus: vi.fn(),
  }),
}));

vi.mock("../../chart/drawings/sync", () => ({
  drawingSync: () => ({
    loadError: () => null,
    drawings: () => state.drawings,
    subscribe: () => () => {},
    version: () => 0,
  }),
  useDrawingVersion: () => 0,
}));

vi.mock("../../api/bookReplay", () => ({
  bookReplayAvailable: () => false,
  useBookReplayAccess: () => ({ data: null }),
  useBookReplayDays: () => ({ data: null, isPending: false }),
}));

import { DrawingOverlay } from "./DrawingOverlay";

function makeLine(id: string, color: string): DrawingBody {
  return {
    id,
    tool: "trendline",
    symbol: "005930",
    scope: "all",
    periods: null,
    panel: "price",
    locked: false,
    points: [{ t: 1000, price: 70000 }, { t: 2000, price: 72000 }],
    style: { line: { color, width: 2, dash: "solid" }, extend: "none" },
    text: null,
  } as unknown as DrawingBody;
}

function makeRect(id: string, fill: { on: boolean; color: string; opacity: number }): DrawingBody {
  return {
    id,
    tool: "rect",
    symbol: "005930",
    scope: "all",
    periods: null,
    panel: "price",
    locked: false,
    points: [{ t: 1000, price: 70000 }, { t: 2000, price: 72000 }],
    style: { border: { color: "#4A7FE0", width: 2, dash: "solid" }, fill },
    text: null,
  } as unknown as DrawingBody;
}

beforeEach(() => {
  installDomShims();
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => Number(setTimeout(() => cb(0), 0)));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  state.el = document.createElement("div");
  Object.defineProperty(state.el, "clientHeight", { value: 400, configurable: true });
  document.body.append(state.el);
  useUiStore.getState().setDrawingPrefs({ hideAll: false });
  useDrawingSession.setState({ tool: null, mode: null, pinnedTool: null, clip: null, cells: {} });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

resetDomAfterEach();

describe("DrawingOverlay FloatingBar F8 원자 복구", () => {
  test("서로 다른 색의 다중 선택 드로잉에서 색 변경 후 Esc 시 각 드로잉의 원래 색을 개별 복구한다", () => {
    state.drawings = [makeLine("d1", "#FF6B78"), makeLine("d2", "#5FCDB8")];
    useDrawingSession.getState().patchCell(CELL, { selected: ["d1", "d2"] });
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <DrawingOverlay cellId={CELL} />
      </QueryClientProvider>,
    );
    act(() => { vi.runAllTimers(); });

    const bar = screen.getByRole("toolbar", { name: "드로잉 스타일" });
    fireEvent.click(within(bar).getByRole("button", { name: "선 색·굵기·모양" }));
    const dialog = screen.getByRole("dialog", { name: "선 색·굵기·모양" });
    fireEvent.click(within(dialog).getByRole("button", { name: "약한 파랑 #3B6DC0" }));

    expect((state.drawings[0]!.style as { line: { color: string } }).line.color).toBe("$pal-blue-soft");
    expect((state.drawings[1]!.style as { line: { color: string } }).line.color).toBe("$pal-blue-soft");

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect((state.drawings[0]!.style as { line: { color: string } }).line.color).toBe("#FF6B78");
    expect((state.drawings[1]!.style as { line: { color: string } }).line.color).toBe("#5FCDB8");
  });

  test("fill.on=false에서 불투명도 조절 후 토글을 끄고 Esc 시 fill.on=false와 원래 불투명도를 원자 복구한다", () => {
    state.drawings = [makeRect("r1", { on: false, color: "$draw", opacity: 0.25 })];
    useDrawingSession.getState().patchCell(CELL, { selected: ["r1"] });
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <DrawingOverlay cellId={CELL} />
      </QueryClientProvider>,
    );
    act(() => { vi.runAllTimers(); });

    const bar = screen.getByRole("toolbar", { name: "드로잉 스타일" });
    fireEvent.click(within(bar).getByRole("button", { name: "채움 색 선택" }));
    const dialog = screen.getByRole("dialog", { name: "채움 색" });

    fireEvent.change(within(dialog).getByRole("slider", { name: "채움 색 불투명도" }), { target: { value: "50" } });
    expect((state.drawings[0]!.style as { fill: { on: boolean; opacity: number } }).fill).toMatchObject({ on: true, opacity: 0.5 });

    fireEvent.click(within(dialog).getByRole("switch", { name: "채움 켜기" }));
    expect((state.drawings[0]!.style as { fill: { on: boolean; opacity: number } }).fill).toMatchObject({ on: false, opacity: 0.5 });

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect((state.drawings[0]!.style as { fill: { on: boolean; color: string; opacity: number } }).fill).toEqual({
      on: false,
      color: "$draw",
      opacity: 0.25,
    });
  });
});
