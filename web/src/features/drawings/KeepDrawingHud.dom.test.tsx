// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DrawingSurface } from "../../chart/drawings/DrawingSurface";
import { drawingSync } from "../../chart/drawings/sync";
import { hlineDefaults } from "../../chart/drawings/tools/hline";
import type { DrawingBody } from "../../chart/drawings/types";
import type { ChartHost } from "../../chart/extensions";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { DESKTOP_QUERY } from "../../lib/media";
import { layoutReceipt } from "../../persist/layoutReceipt";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { cellDrawing, useDrawingSession } from "../../stores/drawingSession";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { DrawingOverlay, KeepDrawingHud } from "./DrawingOverlay";
import { switchEditorKind } from "../../chart/drawings/liveEditor";

const CELL_ID = windowId("chart-1");

function mockBox(el: HTMLElement, box: { left: number; top: number; width: number; height: number }) {
  Object.defineProperty(el, "clientWidth", { configurable: true, value: box.width });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: box.height });
  Object.defineProperty(el, "clientLeft", { configurable: true, value: 0 });
  Object.defineProperty(el, "clientTop", { configurable: true, value: 0 });
  el.getBoundingClientRect = () => ({
    x: box.left,
    y: box.top,
    left: box.left,
    top: box.top,
    right: box.left + box.width,
    bottom: box.top + box.height,
    width: box.width,
    height: box.height,
    toJSON: () => ({}),
  });
}

beforeEach(() => {
  installDomShims();
  useSelectionStore.setState({ activeCell: CELL_ID });
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useUiStore.getState().setDrawingPrefs({ keepDrawing: true });
  useDrawingSession.setState({ tool: "trendline", mode: null, pinnedTool: null, clip: null, cells: {} });
});

resetDomAfterEach();

describe("KeepDrawingHud", () => {
  test("공용 .ui-mode-bar 규격으로 드래그 핸들, 상태 문구, 구분선, Esc 키캡, 종료 × 버튼을 순서대로 렌더링한다", () => {
    render(
      <div className="drawing-overlay">
        <KeepDrawingHud cellId={CELL_ID} />
      </div>,
    );

    const hud = screen.getByTestId("keep-drawing-hud");
    const grip = screen.getByTestId("keep-drawing-drag-handle");
    const exit = screen.getByTestId("keep-drawing-exit");
    const kbd = hud.querySelector("kbd.ui-mode-bar-kbd");
    const sep = hud.querySelector(".ui-mode-bar-sep");

    expect(hud.classList.contains("ui-mode-bar")).toBe(true);
    expect(hud.getAttribute("role")).toBe("status");
    expect(hud.getAttribute("aria-label")).toBe("연속 그리기 상태");
    expect(hud.textContent).toContain("연속 그리기 · 추세선");
    expect(kbd?.textContent).toBe("Esc");
    expect(sep).not.toBeNull();
    expect(exit.getAttribute("aria-label")).toBe("연속 그리기 종료");
    expect(grip.compareDocumentPosition(sep!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(sep!.compareDocumentPosition(kbd!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(kbd!.compareDocumentPosition(exit) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  test("드래그 핸들로 옮기면 경계 안에 클램프되어 위치가 저장되고 도구를 바꿔도 유지된다", () => {
    const { container } = render(
      <div className="drawing-overlay">
        <KeepDrawingHud cellId={CELL_ID} />
      </div>,
    );

    const host = container.firstElementChild as HTMLElement;
    const hud = screen.getByTestId("keep-drawing-hud");
    const grip = screen.getByTestId("keep-drawing-drag-handle");

    mockBox(host, { left: 0, top: 0, width: 600, height: 400 });
    mockBox(hud, { left: 200, top: 8, width: 200, height: 32 });

    fireEvent.pointerDown(grip, { button: 0, pointerId: 1, clientX: 210, clientY: 20 });
    expect(hud.getAttribute("data-dragging")).toBe("true");

    fireEvent.pointerMove(hud, { pointerId: 1, clientX: 330, clientY: 140 });
    expect(cellDrawing(useDrawingSession.getState(), CELL_ID).keepHudAt).toEqual({ x: 320, y: 128 });
    expect(hud.style.left).toBe("320px");
    expect(hud.style.top).toBe("128px");
    expect(hud.style.transform).toBe("none");

    fireEvent.pointerMove(hud, { pointerId: 1, clientX: 900, clientY: 900 });
    expect(cellDrawing(useDrawingSession.getState(), CELL_ID).keepHudAt).toEqual({ x: 392, y: 360 });

    fireEvent.pointerMove(hud, { pointerId: 1, clientX: -500, clientY: -500 });
    expect(cellDrawing(useDrawingSession.getState(), CELL_ID).keepHudAt).toEqual({ x: 8, y: 8 });

    fireEvent.pointerMove(hud, { pointerId: 1, clientX: 280, clientY: 100 });
    fireEvent.pointerUp(hud, { pointerId: 1 });
    expect(hud.getAttribute("data-dragging")).toBe("false");
    expect(cellDrawing(useDrawingSession.getState(), CELL_ID).keepHudAt).toEqual({ x: 270, y: 88 });

    act(() => {
      useDrawingSession.getState().setTool(CELL_ID, "hline");
    });
    expect(screen.getByTestId("keep-drawing-hud").textContent).toContain("연속 그리기 · 수평선");
    expect(screen.getByTestId("keep-drawing-hud").style.left).toBe("270px");
    expect(screen.getByTestId("keep-drawing-hud").style.top).toBe("88px");
  });

  test("종료 × 버튼을 누르면 드래그를 시작하지 않고 연속 그리기를 해제한다", () => {
    render(
      <div className="drawing-overlay">
        <KeepDrawingHud cellId={CELL_ID} />
      </div>,
    );

    const exit = screen.getByTestId("keep-drawing-exit");
    fireEvent.pointerDown(exit, { button: 0, pointerId: 2, clientX: 10, clientY: 10 });
    expect(screen.getByTestId("keep-drawing-hud").getAttribute("data-dragging")).toBe("false");

    fireEvent.click(exit);
    expect(useDrawingSession.getState().tool).toBeNull();
    expect(useUiStore.getState().prefs.drawing.keepDrawing).toBe(false);
    expect(screen.queryByTestId("keep-drawing-hud")).toBeNull();
  });
});

describe("DrawingOverlay 에디터 해제 회귀", () => {
  let desktopMatches = true;
  const mediaListeners = new Set<(event: MediaQueryListEvent) => void>();
  let surface: DrawingSurface | null = null;
  let hostWrap: HTMLDivElement | null = null;

  function setDesktop(next: boolean) {
    desktopMatches = next;
    const event = { matches: next, media: DESKTOP_QUERY } as MediaQueryListEvent;
    for (const listener of [...mediaListeners]) listener(event);
  }

  function makeDrawing(id = "d-1"): DrawingBody {
    const defaults = hlineDefaults();
    return {
      id,
      symbol: "005930",
      tool: "hline",
      points: [{ t: 1_762_646_400, price: 70_000 }],
      text: "메모",
      style: { ...defaults, line: { ...defaults.line, color: "$draw", width: 2 } },
      locked: false,
      hidden: false,
      periods: null,
      z: 1,
      group: null,
      scope: { kind: "symbol" },
      revision: 1,
    };
  }

  function mountOverlay(initial = makeDrawing()) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["book-replay", "access"], { available: false });
    queryClient.setQueryData(["drawings", initial.symbol], [initial]);

    hostWrap = document.createElement("div");
    hostWrap.tabIndex = -1;
    const el = document.createElement("div");
    mockBox(el, { left: 0, top: 0, width: 600, height: 400 });
    hostWrap.append(el);
    document.body.append(hostWrap);

    const series = {
      attachPrimitive: () => {},
      detachPrimitive: () => {},
      priceToCoordinate: () => 100,
      coordinateToPrice: () => 70_000,
      priceScale: () => ({ applyOptions: () => {} }),
    };
    const host: ChartHost = {
      el,
      chart: {
        panes: () => [{ getHeight: () => 400 }],
        options: () => ({ handleScroll: true, handleScale: true }),
        applyOptions: () => {},
        timeScale: () => ({
          width: () => 600,
          height: () => 24,
          options: () => ({ barSpacing: 8 }),
          logicalToCoordinate: () => 100,
          coordinateToLogical: () => 0,
          timeToCoordinate: () => 100,
          coordinateToTime: () => null,
          timeToIndex: () => 0,
        }),
      } as unknown as ChartHost["chart"],
      series: () => series as unknown as ReturnType<ChartHost["series"]>,
      bars: () => [{ t: 1_762_646_400, o: 70_000, h: 71_000, l: 69_000, c: 70_500, v: 100 }],
      view: () => ({ symbol: "005930", venue: null, period: "D", settings: SAVED_CHART_BASE_SETTINGS, info: undefined }),
      fineBars: { subscribe: () => () => {}, demand: () => {}, barsIn: () => ({ kind: "empty" }) } as unknown as ChartHost["fineBars"],
      drawingTargets: () => [{
        key: "price",
        indicator: null,
        scale: null,
        paneIndex: 0,
        series: series as unknown as ReturnType<ChartHost["series"]>,
        bounds: { top: 0, height: 400 },
        state: "shown",
        format: (v: number) => String(v),
        magnet: () => [],
        label: "가격",
      }],
      onDrawingTargets: () => () => {},
    };

    surface = new DrawingSurface(host, CELL_ID, drawingSync(queryClient, layoutReceipt));
    useUiStore.getState().setDrawingPrefs({ keepDrawing: false, hideAll: false });
    useDrawingSession.setState({ tool: null, mode: null, pinnedTool: null, clip: null, cells: {} });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <DrawingOverlay cellId={CELL_ID} />
      </QueryClientProvider>,
    );
    return { surface, hostWrap, queryClient, drawing: initial, ...view };
  }

  beforeEach(() => {
    desktopMatches = true;
    mediaListeners.clear();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({
      font: "",
      measureText: (text: string) => ({ width: text.length * 7 }),
    }) as unknown as CanvasRenderingContext2D);
    vi.stubGlobal("matchMedia", (query: string) => ({
      get matches() {
        return query === DESKTOP_QUERY ? desktopMatches : false;
      },
      media: query,
      onchange: null,
      addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        if (query === DESKTOP_QUERY && typeof listener === "function") {
          mediaListeners.add(listener as (event: MediaQueryListEvent) => void);
        }
      },
      removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        if (typeof listener === "function") {
          mediaListeners.delete(listener as (event: MediaQueryListEvent) => void);
        }
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }));
  });

  afterEach(() => {
    surface?.dispose();
    surface = null;
    hostWrap?.remove();
    hostWrap = null;
    vi.unstubAllGlobals();
  });

  test("DrawingSurface.reset은 열린 editor를 해제해 이후 단축키 입력을 잠그지 않는다", () => {
    const h = mountOverlay();
    act(() => {
      h.surface.openEditor(h.drawing.id, "settings");
    });
    expect(cellDrawing(useDrawingSession.getState(), CELL_ID).editor?.kind).toBe("settings");

    act(() => {
      useDrawingSession.getState().select(CELL_ID, []);
      h.surface.reset();
    });
    expect(cellDrawing(useDrawingSession.getState(), CELL_ID).editor).toBeNull();

    h.hostWrap.focus();
    fireEvent.keyDown(h.hostWrap, { code: "KeyT", key: "t" });
    expect(useDrawingSession.getState().tool).toBe("trendline");
  });

  test("hideAll, hiddenIds, !desktop 전환 시 열린 editor를 해제하고 text와 settings 전환은 유지한다", () => {
    const h = mountOverlay();

    act(() => {
      h.surface.openEditor(h.drawing.id, "text");
    });
    expect(cellDrawing(useDrawingSession.getState(), CELL_ID).editor?.kind).toBe("text");

    act(() => {
      switchEditorKind(CELL_ID, "settings");
    });
    expect(cellDrawing(useDrawingSession.getState(), CELL_ID).editor?.kind).toBe("settings");

    act(() => {
      switchEditorKind(CELL_ID, "text");
    });
    expect(cellDrawing(useDrawingSession.getState(), CELL_ID).editor?.kind).toBe("text");

    act(() => {
      switchEditorKind(CELL_ID, "settings");
    });
    act(() => {
      useUiStore.getState().setDrawingPrefs({ hideAll: true });
    });
    expect(cellDrawing(useDrawingSession.getState(), CELL_ID).editor).toBeNull();

    act(() => {
      useUiStore.getState().setDrawingPrefs({ hideAll: false });
      h.surface.openEditor(h.drawing.id, "settings");
    });
    expect(cellDrawing(useDrawingSession.getState(), CELL_ID).editor?.kind).toBe("settings");

    act(() => {
      useDrawingSession.getState().patchCell(CELL_ID, { hiddenIds: [h.drawing.id] });
    });
    expect(cellDrawing(useDrawingSession.getState(), CELL_ID).editor).toBeNull();

    act(() => {
      useDrawingSession.getState().patchCell(CELL_ID, { hiddenIds: [] });
      h.surface.openEditor(h.drawing.id, "settings");
    });
    expect(cellDrawing(useDrawingSession.getState(), CELL_ID).editor?.kind).toBe("settings");

    act(() => {
      setDesktop(false);
    });
    expect(cellDrawing(useDrawingSession.getState(), CELL_ID).editor).toBeNull();

    act(() => {
      setDesktop(true);
    });
    h.hostWrap.focus();
    fireEvent.keyDown(h.hostWrap, { code: "KeyT", key: "t" });
    expect(useDrawingSession.getState().tool).toBe("trendline");
  });
});
