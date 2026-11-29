// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test } from "vitest";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { cellDrawing, useDrawingSession } from "../../stores/drawingSession";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { KeepDrawingHud } from "./DrawingOverlay";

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
