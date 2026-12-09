// @vitest-environment happy-dom
import { act, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, test } from "vitest";
import { windowId } from "../../layout/kinds";
import { chartWindow, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { readDraggedSymbol, SYMBOL_DRAG_MIME, useSymbolDragStore, type SymbolDragPayload } from "../../stores/symbolDrag";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { TAPE_CELL_INDEX_ATTRIBUTE } from "../../stores/tapeMatrixDrop";
import { DockGroup } from "./DockGroup";
import { SymbolDragOverlay } from "./SymbolDragOverlay";
import { WindowFrame } from "./WindowFrame";

beforeEach(() => {
  installDomShims();
  useSymbolDragStore.getState().end();
});

resetDomAfterEach();

test("SymbolDragOverlay는 타깃 drop 핸들러가 Zustand payload를 읽은 뒤에 버블 단계에서 드래그 상태를 비운다", () => {
  const dragged: SymbolDragPayload = { code: "005930", name: "삼성전자", sourceWindow: windowId("watchlist") };
  let received: SymbolDragPayload | null = null;
  const view = render(
    <>
      <SymbolDragOverlay />
      <div data-testid="drop-target" />
    </>,
  );
  const target = view.getByTestId("drop-target");
  target.addEventListener("drop", (event) => {
    received = readDraggedSymbol((event as DragEvent).dataTransfer ?? null);
  });

  act(() => {
    useSymbolDragStore.getState().start(dragged);
  });
  act(() => {
    target.dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
  });

  expect(received).toEqual(dragged);
  expect(useSymbolDragStore.getState().payload).toBeNull();
});

test("SymbolDragOverlay는 드롭 대상 밖에서 drop 이벤트가 발생해도 버블 단계에서 드래그 상태를 비운다", () => {
  const dragged: SymbolDragPayload = { code: "000660", name: "SK하이닉스", sourceWindow: windowId("watchlist") };
  const view = render(
    <>
      <SymbolDragOverlay />
      <div data-testid="outside" />
    </>,
  );
  act(() => {
    useSymbolDragStore.getState().start(dragged);
  });
  act(() => {
    view.getByTestId("outside").dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
  });
  expect(useSymbolDragStore.getState().payload).toBeNull();
});

test("SymbolDragOverlay는 원본 도크 창 탭 바 영역 위에서는 드래그 칩을 숨기고 다른 창 위에서만 보인다", () => {
  const dragged: SymbolDragPayload = { code: "005930", name: "삼성전자", sourceWindow: windowId("ranking-1") };
  const view = render(
    <>
      <SymbolDragOverlay />
      <div data-dock-window="ranking-1">
        <div data-testid="source-tabs" />
      </div>
      <div data-dock-window="watchlist-1">
        <div data-testid="target-panel" />
      </div>
    </>,
  );

  act(() => {
    useSymbolDragStore.getState().start(dragged);
  });

  const overSource = new Event("dragover", { bubbles: true, cancelable: true });
  Object.defineProperty(overSource, "clientX", { value: 120 });
  Object.defineProperty(overSource, "clientY", { value: 40 });
  act(() => {
    view.getByTestId("source-tabs").dispatchEvent(overSource);
  });
  expect(view.container.querySelector("[data-symbol-drag-chip]")).toBeNull();

  const overTarget = new Event("dragover", { bubbles: true, cancelable: true });
  Object.defineProperty(overTarget, "clientX", { value: 320 });
  Object.defineProperty(overTarget, "clientY", { value: 140 });
  act(() => {
    view.getByTestId("target-panel").dispatchEvent(overTarget);
  });
  expect(view.container.querySelector("[data-symbol-drag-chip]")).not.toBeNull();
});

test("F17: WindowFrame과 DockGroup은 sourceWindow === id인 셀프 드래그에 드롭 오버레이와 셀프 드롭을 차단한다", () => {
  const cell0 = windowId("cell-0");
  useLayoutStore.setState({
    layout: {
      ...structuredClone(DEFAULT_LAYOUT),
      windows: structuredClone(DEFAULT_LAYOUT).windows.map((w) =>
        w.id === cell0 && w.kind === "chart" ? { ...w, symbol: "005930" } : w,
      ),
    },
    lockedWindows: [],
  });

  const selfPayload: SymbolDragPayload = { code: "000660", name: "SK하이닉스", sourceWindow: cell0 };
  const frameView = render(
    <WindowFrame
      id={cell0}
      name="차트 1"
      rect={{ x: 0, y: 0, w: 400, h: 300 }}
      layer={1}
      panelId="panel-0"
      overflow="hidden"
      header={<span>차트 1</span>}
      bindings={{ activate: () => {}, header: {}, resize: () => () => {} }}
      maximized={false}
      active
    />,
  );

  const section = frameView.container.querySelector(`section[data-canvas-window="${cell0}"]`)!;
  act(() => {
    useSymbolDragStore.getState().start(selfPayload);
  });

  const dragOverSelf = new Event("dragover", { bubbles: true, cancelable: true });
  Object.defineProperty(dragOverSelf, "dataTransfer", { value: { types: [SYMBOL_DRAG_MIME], dropEffect: "" } });
  act(() => {
    section.dispatchEvent(dragOverSelf);
  });
  expect(dragOverSelf.defaultPrevented).toBe(false);
  expect(section.hasAttribute("data-symbol-drop-active")).toBe(false);

  const dropSelf = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(dropSelf, "dataTransfer", { value: { getData: () => JSON.stringify(selfPayload) } });
  act(() => {
    section.dispatchEvent(dropSelf);
  });
  expect(dropSelf.defaultPrevented).toBe(false);
  expect(chartWindow(useLayoutStore.getState().layout, cell0).symbol).toBe("005930");
  frameView.unmount();

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const dockView = render(
    <QueryClientProvider client={client}>
      <DockGroup
        group={{ kind: "group", id: "g1", tabs: [cell0], active: cell0 }}
        rect={{ x: 0, y: 0, w: 400, h: 300 }}
        number={1}
        interaction={{
          selectTab: () => {},
          keyTab: () => false,
          pressTab: () => {},
          contextTab: () => {},
          grabbed: null,
        }}
        maximized={false}
        onToggleMaximize={() => {}}
      />
    </QueryClientProvider>,
  );
  const panel = dockView.container.querySelector(".dock-panel")!;
  const tabGroup = dockView.container.querySelector(".dock-tab-group")!;
  const dockGroup = dockView.container.querySelector(".dock-group")!;

  const panelOver = new Event("dragover", { bubbles: true, cancelable: true });
  Object.defineProperty(panelOver, "dataTransfer", { value: { types: [SYMBOL_DRAG_MIME], dropEffect: "" } });
  act(() => {
    panel.dispatchEvent(panelOver);
  });
  expect(panelOver.defaultPrevented).toBe(false);
  expect(dockGroup.hasAttribute("data-symbol-drop-active")).toBe(false);

  const tabOver = new Event("dragover", { bubbles: true, cancelable: true });
  Object.defineProperty(tabOver, "dataTransfer", { value: { types: [SYMBOL_DRAG_MIME], dropEffect: "" } });
  act(() => {
    tabGroup.dispatchEvent(tabOver);
  });
  expect(tabOver.defaultPrevented).toBe(false);
  expect(tabGroup.hasAttribute("data-symbol-drop-target")).toBe(false);
  dockView.unmount();
});

test("칸 대상이 없으면 미니 그리드 창은 지금처럼 전체 덮개로 더하기를 알린다", () => {
  const grid = windowId("tape-grid");
  useLayoutStore.setState({
    layout: { ...structuredClone(DEFAULT_LAYOUT), windows: [{ id: grid, link: null, kind: "tape_matrix", symbols: ["005930", "000660"] }] },
    lockedWindows: [],
  });
  const dragged: SymbolDragPayload = { code: "042660", name: "한화오션", sourceWindow: windowId("watchlist") };
  const view = render(
    <>
      <SymbolDragOverlay />
      <WindowFrame
        id={grid}
        name="호가 미니 그리드"
        rect={{ x: 0, y: 0, w: 400, h: 300 }}
        layer={1}
        panelId="panel-grid"
        overflow="hidden"
        header={<span>그리드</span>}
        bindings={{ activate: () => {}, header: {}, resize: () => () => {} }}
        maximized={false}
        active
      />
    </>,
  );
  const section = view.container.querySelector(`section[data-canvas-window="${grid}"]`)!;
  const over = new Event("dragover", { bubbles: true, cancelable: true });
  Object.defineProperty(over, "dataTransfer", { value: { types: [SYMBOL_DRAG_MIME], dropEffect: "" } });
  act(() => {
    useSymbolDragStore.getState().start(dragged);
  });
  act(() => {
    section.dispatchEvent(over);
  });
  expect(useSymbolDragStore.getState().cell).toBeNull();
  expect(section.hasAttribute("data-symbol-drop-active")).toBe(true);
  expect(view.container.querySelector("[data-symbol-drop-badge]")?.textContent).toBe("미니 그리드에 한화오션(042660) 추가");
});

test("칸 위에 끌면 전체 덮개를 끄고, 놓으면 그 칸의 종목이 바뀐다", () => {
  const grid = windowId("tape-grid");
  useLayoutStore.setState({
    layout: { ...structuredClone(DEFAULT_LAYOUT), windows: [{ id: grid, link: null, kind: "tape_matrix", symbols: ["005930", "000660"] }] },
    lockedWindows: [],
  });
  const dragged: SymbolDragPayload = { code: "042660", name: "한화오션", sourceWindow: windowId("watchlist") };
  const view = render(
    <>
      <SymbolDragOverlay />
      <WindowFrame
        id={grid}
        name="호가 미니 그리드"
        rect={{ x: 0, y: 0, w: 400, h: 300 }}
        layer={1}
        panelId="panel-grid"
        overflow="hidden"
        header={<span>그리드</span>}
        bindings={{ activate: () => {}, header: {}, resize: () => () => {} }}
        maximized={false}
        active
      />
    </>,
  );
  const section = view.container.querySelector(`section[data-canvas-window="${grid}"]`)!;
  const cell = document.createElement("div");
  cell.setAttribute(TAPE_CELL_INDEX_ATTRIBUTE, "1");
  section.appendChild(cell);

  act(() => {
    useSymbolDragStore.getState().start(dragged);
  });
  const over = new Event("dragover", { bubbles: true, cancelable: true });
  Object.defineProperty(over, "dataTransfer", { value: { types: [SYMBOL_DRAG_MIME], dropEffect: "" } });
  act(() => {
    cell.dispatchEvent(over);
  });
  expect(useSymbolDragStore.getState().cell).toEqual({ windowId: grid, index: 1 });
  expect(section.hasAttribute("data-symbol-drop-active")).toBe(false);
  expect(view.container.querySelector("[data-symbol-drop-badge]")).toBeNull();

  const drop = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", { value: { getData: () => JSON.stringify(dragged) } });
  act(() => {
    cell.dispatchEvent(drop);
  });
  const win = useLayoutStore.getState().layout.windows.find((w) => w.id === grid);
  expect(win && win.kind === "tape_matrix" ? win.symbols : null).toEqual(["005930", "042660"]);

  const outside = new Event("dragover", { bubbles: true, cancelable: true });
  act(() => {
    useSymbolDragStore.getState().start(dragged);
    section.dispatchEvent(outside);
  });
  expect(useSymbolDragStore.getState().cell).toBeNull();
});
