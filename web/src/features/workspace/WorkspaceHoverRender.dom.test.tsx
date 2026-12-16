// @vitest-environment happy-dom
import { Profiler } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { periodTargetCellId, useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

let dockGroupRenders = 0;

vi.mock("./DockGroup", () => ({
  DockGroup: ({ group }: { group: { id: string; active: string } }) => {
    dockGroupRenders += 1;
    return (
      <div data-dock-group={group.id} data-dock-window={group.active}>
        <div data-window-id={group.active}>
          <div data-chart-overlay-host="" data-testid={`host-${group.active}`} />
        </div>
      </div>
    );
  },
}));

vi.mock("./WindowHost", () => ({
  WindowHost: () => null,
}));

vi.mock("./SymbolDragOverlay", () => ({
  SymbolDragOverlay: () => null,
}));

import { Workspace } from "./Workspace";

const CELL_1 = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const CELL_2 = windowId("cell-1");

beforeEach(() => {
  installDomShims();
  dockGroupRenders = 0;
  const [first, ...others] = DEFAULT_LAYOUT.windows;
  const second = { ...chartWindows(DEFAULT_LAYOUT)[0]!, id: CELL_2, period: "15m" as const };
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [first!, second, ...others],
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "column",
          ratio: 0.5,
          first: { kind: "group", id: "g1", tabs: [CELL_1], active: CELL_1 },
          second: { kind: "group", id: "g2", tabs: [CELL_2], active: CELL_2 },
        },
        floats: [],
      },
      canvas: null,
    },
  });
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, placementMode: "dock" }, {});
  useSelectionStore.setState({ activeCell: CELL_1, hoveredCell: null });
});

resetDomAfterEach();

function renderWorkspace(onRender?: () => void) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <Profiler id="workspace" onRender={() => onRender?.()}>
        <Workspace />
      </Profiler>
    </QueryClientProvider>,
  );
}

const target = () => periodTargetCellId(useLayoutStore.getState().layout, useSelectionStore.getState());

test("hoveredCell이 바뀌어도 Workspace와 DockGroup은 다시 그려지지 않고 가려진 호버 차트는 정리된다", () => {
  let workspaceRenders = 0;
  renderWorkspace(() => { workspaceRenders += 1; });

  const rendersAfterMount = workspaceRenders;
  const dockRendersAfterMount = dockGroupRenders;

  act(() => useSelectionStore.getState().setHoveredCell(CELL_2));
  act(() => useSelectionStore.getState().setHoveredCell(CELL_1));
  act(() => useSelectionStore.getState().setHoveredCell(CELL_2));
  act(() => useSelectionStore.getState().clearHoveredCell());

  expect(workspaceRenders).toBe(rendersAfterMount);
  expect(dockGroupRenders).toBe(dockRendersAfterMount);

  act(() => {
    useSelectionStore.getState().setHoveredCell(windowId("hidden-chart"));
  });
  expect(useSelectionStore.getState().hoveredCell).toBeNull();
  expect(workspaceRenders).toBe(rendersAfterMount);
});

test("다른 창에서 pointerdown이 일어나면 호버 차트를 즉시 비운다", () => {
  renderWorkspace();
  act(() => useSelectionStore.getState().setHoveredCell(CELL_2));
  expect(target()).toBe(CELL_2);

  act(() => {
    screen.getByTestId(`host-${CELL_1}`).dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }));
  });
  expect(useSelectionStore.getState().hoveredCell).toBeNull();
  expect(target()).toBe(CELL_1);
});
