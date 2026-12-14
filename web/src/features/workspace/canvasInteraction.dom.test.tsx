// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, test } from "vitest";
import { workArea } from "../../layout/canvas/geometry";
import type { CanvasPlacement } from "../../layout/placement";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { useCanvasInteraction } from "./canvasInteraction";
import { WindowFrame } from "./WindowFrame";
import { WindowHeader } from "./WindowHeader";

const CELL = windowId("cell-0");
const WATCH = windowId("watchlist");

const STAGE_AREA = workArea(1200, 800)!;

function CanvasHarness() {
  const layout = useLayoutStore((s) => s.layout);
  const canvas = layout.placement.canvas!;
  const refs = layout.windows.map((w) => ({ id: w.id, kind: w.kind }));
  const interaction = useCanvasInteraction(canvas, layout.windows, refs, STAGE_AREA);

  return (
    <div data-canvas-stage="" style={{ width: 1200, height: 800 }}>
      {layout.windows.map((win) => (
        <WindowFrame
          key={win.id}
          id={win.id}
          name={win.id}
          rect={{ x: 0, y: 0, w: 400, h: 300 }}
          layer={interaction.shown.order.indexOf(win.id) + 1}
          panelId={`panel-${win.id}`}
          overflow="hidden"
          maximized={interaction.maximized === win.id}
          active={win.id === CELL}
          alwaysOnTop={interaction.shown.alwaysOnTop?.includes(win.id) ?? false}
          bindings={interaction.bindings(win)}
          header={
            <WindowHeader
              window={win}
              maximized={interaction.maximized === win.id}
              onMaximize={() => interaction.toggleMaximize(win)}
              alwaysOnTop={interaction.shown.alwaysOnTop?.includes(win.id) ?? false}
              onToggleAlwaysOnTop={() => interaction.toggleAlwaysOnTop(win)}
            />
          }
        />
      ))}
    </div>
  );
}

beforeEach(() => {
  installDomShims();
  const base = structuredClone(DEFAULT_LAYOUT);
  const canvas: CanvasPlacement = {
    rects: {
      [CELL]: { x: 0, y: 0, w: 0.4, h: 0.5 },
      [WATCH]: { x: 0.1, y: 0.1, w: 0.4, h: 0.5 },
    },
    order: [CELL, WATCH],
  };
  useLayoutStore.setState({
    layout: {
      ...base,
      windows: base.windows.filter((w) => w.id === CELL || w.id === WATCH),
      placement: { v: 1, dock: null, canvas },
    },
    steps: [],
    canvasArea: STAGE_AREA,
  });
  useUiStore.setState((s) => ({ prefs: { ...s.prefs, placementMode: "canvas" } }));
});

resetDomAfterEach();

describe("canvasInteraction F16 항상 위 단일 언두", () => {
  test("비활성 캔버스 창의 항상 위 버튼 클릭은 단일 언두 단계로 기록되고 1회 되돌리기로 원래 z-order를 복원한다", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <CanvasHarness />
      </QueryClientProvider>,
    );
    const pinBtn = screen.getByRole("button", { name: /^차트( 1)? 항상 위$/ });

    act(() => {
      pinBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
      fireEvent.click(pinBtn);
    });

    const afterPin = useLayoutStore.getState();
    expect(afterPin.layout.placement.canvas?.alwaysOnTop).toEqual([CELL]);
    expect(afterPin.layout.placement.canvas?.order).toEqual([WATCH, CELL]);
    expect(afterPin.steps).toHaveLength(1);

    act(() => {
      useLayoutStore.getState().undoArrangement();
    });

    const afterUndo = useLayoutStore.getState();
    expect(afterUndo.layout.placement.canvas?.alwaysOnTop).toBeUndefined();
    expect(afterUndo.layout.placement.canvas?.order).toEqual([CELL, WATCH]);
    expect(afterUndo.steps).toHaveLength(0);
  });
});
