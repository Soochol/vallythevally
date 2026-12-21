// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { workArea } from "../../layout/canvas/geometry";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, DEFAULT_LAYOUT_ID, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useUiStore } from "../../stores/ui";
import { setPlacementMode } from "../workspace/canvasCommands";
import { formatKstClock } from "../../lib/time";
import { useLayoutsStore } from "./controller";
import { LayoutPreview, previewBoxes } from "./LayoutPreview";
import { layoutMenu, useLayoutMenuPresentation } from "./presentation";
import { WorkspaceMenu } from "./WorkspaceMenu";

const SAMPLE_LAYOUTS = [{ id: DEFAULT_LAYOUT_ID, name: "기본", updatedAt: 1_762_650_000 }];

beforeEach(() => {
  if (!HTMLElement.prototype.showPopover) {
    HTMLElement.prototype.showPopover = function () {
      this.setAttribute("data-popover-open", "");
    };
  }
  if (!HTMLElement.prototype.hidePopover) {
    HTMLElement.prototype.hidePopover = function () {
      this.removeAttribute("data-popover-open");
    };
  }
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(SAMPLE_LAYOUTS), { status: 200, headers: { "Content-Type": "application/json" } })));
  usePersistStore.setState({ phase: { kind: "ready" }, saves: { layout: { kind: "idle" }, ui: { kind: "idle" }, watchlist: { kind: "idle" } } });
  useLayoutsStore.setState({ phase: "ready", layouts: SAMPLE_LAYOUTS });
  useLayoutMenuPresentation.setState({ surface: { kind: "closed" }, focus: null });
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, placementMode: "canvas" } }));
  useLayoutStore.getState().load(DEFAULT_LAYOUT);
  useLayoutStore.getState().setCanvasArea(workArea(1280, 720));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useLayoutMenuPresentation.setState({ surface: { kind: "closed" }, focus: null });
});

test("레이아웃 팝오버에는 배치 명령과 창 배치 방식이 없고 첫 초점은 지금 레이아웃이다", async () => {
  render(<WorkspaceMenu />);
  fireEvent.click(screen.getByRole("button", { name: "레이아웃: 기본" }));
  const menu = await screen.findByRole("menu", { name: "레이아웃" });
  expect(within(menu).queryByRole("group", { name: "배치" })).toBeNull();
  expect(within(menu).queryByRole("menuitem", { name: /^가지런히|^배치/ })).toBeNull();
  expect(screen.queryByRole("group", { name: "십자선 연동" })).toBeNull();
  expect(within(menu).queryByRole("group", { name: "창 배치 방식" })).toBeNull();
  expect(menu.querySelector("[data-layout-preview]")?.textContent).not.toMatch(/창 \d/);
  expect(document.activeElement).toBe(within(menu).getByRole("menuitemradio", { name: "기본" }));
});

test("앱 전체 배치 방식이 바뀌면 열린 메뉴의 미리보기 DOM이 그 방식을 따른다", async () => {
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: [
      DEFAULT_LAYOUT.windows[0]!,
      DEFAULT_LAYOUT.windows[1]!,
    ],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          [windowId("cell-0")]: { x: 0.5, y: 0.1, w: 0.45, h: 0.6 },
          [windowId("watchlist")]: { x: 0.02, y: 0.1, w: 0.3, h: 0.6 },
        },
        order: [windowId("watchlist"), windowId("cell-0")],
      },
    },
  });
  render(<WorkspaceMenu />);
  fireEvent.click(screen.getByRole("button", { name: "레이아웃: 기본" }));
  const menu = await screen.findByRole("menu", { name: "레이아웃" });
  const preview = menu.querySelector("[data-layout-preview]")!;
  const chartBox = () => [...preview.querySelectorAll<HTMLElement>(".ws-mm-box")].find((box) => box.textContent === "차트")!;
  expect(Number.parseFloat(chartBox().style.left)).toBeCloseTo(50, 3);
  expect(Number.parseFloat(chartBox().style.top)).toBeCloseTo(10, 3);

  act(() => setPlacementMode("dock"));
  expect(useUiStore.getState().prefs.placementMode).toBe("dock");
  expect(screen.getByRole("menu", { name: "레이아웃" })).toBe(menu);
  expect(Number.parseFloat(chartBox().style.left)).toBe(0);
  expect(Number.parseFloat(chartBox().style.top)).toBe(0);

  act(() => setPlacementMode("canvas"));
  expect(useUiStore.getState().prefs.placementMode).toBe("canvas");
  expect(Number.parseFloat(chartBox().style.left)).toBeCloseTo(50, 3);
  expect(Number.parseFloat(chartBox().style.top)).toBeCloseTo(10, 3);
});

test("새 레이아웃 만들기 묶음에 기본 틀만 보이고 호버 시 미리보기가 유지된다", async () => {
  render(<WorkspaceMenu />);
  fireEvent.click(screen.getByRole("button", { name: "레이아웃: 기본" }));
  const menu = await screen.findByRole("menu", { name: "레이아웃" });
  const presetGroup = within(menu).getByRole("group", { name: "새 레이아웃 만들기" });
  const presetItems = within(presetGroup).getAllByRole("menuitem");
  expect(presetItems.map((item) => item.getAttribute("data-preset-id"))).toEqual(["default"]);
  expect(presetItems[0]?.getAttribute("aria-label")).toBeNull();
  expect(within(presetGroup).getByRole("menuitem", { name: /새 레이아웃.*기본 틀/ })).toBe(presetItems[0]);

  const preview = menu.querySelector("[data-layout-preview]");
  expect(preview?.textContent).toContain("기본");

  fireEvent.mouseEnter(presetItems[0]!);
  expect(preview?.textContent).toContain("기본");

  const listGroup = within(menu).getByRole("group", { name: "레이아웃 목록" });
  const currentRow = within(listGroup).getByRole("menuitemradio", { name: "기본" });
  currentRow.focus();
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(presetItems[0]);

  fireEvent.keyDown(menu, { key: "1" });
  expect(screen.queryByRole("menu", { name: "레이아웃" })).toBeNull();
});

test("레이아웃 메뉴 머리와 지금 레이아웃 칸, 저장 막대, 고정 새 레이아웃 줄을 규격대로 그린다", async () => {
  render(<WorkspaceMenu />);
  fireEvent.click(screen.getByRole("button", { name: "레이아웃: 기본" }));
  const menu = await screen.findByRole("menu", { name: "레이아웃" });

  expect(menu.querySelector(".pop-frame-head")?.textContent).toContain("레이아웃");
  expect(menu.querySelector(".pop-frame-head")?.textContent).toContain(`저장됨 · ${formatKstClock(SAMPLE_LAYOUTS[0]!.updatedAt)}`);

  const currentSection = menu.querySelector(".ws-cur");
  expect(currentSection?.textContent).toContain("지금 레이아웃");
  expect(currentSection?.querySelector(".ws-cur-name")?.tagName).not.toBe("BUTTON");
  expect(currentSection?.querySelector(".ws-cur-name")?.textContent).toBe("기본");

  const renameBtn = within(menu).getByRole("menuitem", { name: "이름 바꾸기" });
  const saveAsBtn = within(menu).getByRole("menuitem", { name: "다른 이름으로 저장" });
  const deleteBtn = within(menu).getByRole("menuitem", { name: "지우기" });
  const revertBtn = within(menu).getByRole("menuitem", { name: "되돌리기" }) as HTMLButtonElement;
  const saveBtn = within(menu).getByRole("menuitem", { name: "저장" }) as HTMLButtonElement;
  expect(renameBtn.textContent).toContain("이름 바꾸기");
  expect(saveAsBtn.textContent).toContain("다른 이름으로 저장");
  expect(deleteBtn.textContent).toContain("지우기");
  expect(revertBtn.disabled).toBe(true);
  expect(saveBtn.disabled).toBe(true);

  expect(menu.textContent).toContain("다른 레이아웃으로 바꾸기");
  const listGroup = within(menu).getByRole("group", { name: "레이아웃 목록" });
  const currentRow = within(listGroup).getByRole("menuitemradio", { name: "기본" });
  expect(currentRow.querySelector(".ws-row-chk svg")).not.toBeNull();

  const presetGroup = menu.querySelector("[data-layout-presets]");
  expect(presetGroup).not.toBeNull();
  expect(listGroup.contains(presetGroup)).toBe(false);
  expect(presetGroup?.textContent).toContain("새 레이아웃");
  expect(presetGroup?.textContent).toContain("기본 틀 · 창 3");

  fireEvent.click(saveAsBtn);
  expect(menu.querySelector(".ws-namer-label")?.textContent).toBe("다른 이름으로 저장");
});

test("미리보기 네모는 캔버스·도킹 묶음(+N)·떠 있는 창의 이름표를 싣고 불러오는 동안 빈 틀을 보인다", () => {
  const canvasBoxes = previewBoxes({
    windows: DEFAULT_LAYOUT.windows,
    placement: DEFAULT_LAYOUT.placement,
    mode: "canvas",
    canvasArea: workArea(1280, 720),
  });
  expect(canvasBoxes.map((box) => box.label)).toEqual(["차트", "스크리너", "관심종목"]);
  const [, screenerBox, watchlistBox] = canvasBoxes;
  expect(screenerBox!.x).toBe(watchlistBox!.x);
  expect(watchlistBox!.y + watchlistBox!.h).toBeLessThan(screenerBox!.y);

  const dockBoxes = previewBoxes({
    windows: [
      { id: windowId("cell-0"), kind: "chart" },
      { id: windowId("watchlist"), kind: "watchlist" },
      { id: windowId("screener"), kind: "screener" },
      { id: windowId("trades"), kind: "trades" },
    ],
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.7,
          first: { kind: "group", id: "g1", tabs: [windowId("cell-0")], active: windowId("cell-0") },
          second: { kind: "group", id: "g2", tabs: [windowId("watchlist"), windowId("screener")], active: windowId("screener") },
        },
        floats: [{ id: "f1", tabs: [windowId("trades")], active: windowId("trades"), rect: { x: 0.2, y: 0.2, w: 0.3, h: 0.3 } }],
      },
      canvas: null,
    },
    mode: "dock",
  });
  expect(dockBoxes.map((box) => box.label)).toEqual(["차트", "스크리너 +1", "체결"]);

  const { rerender, container } = render(
    <LayoutPreview name="수급 추적" mode="dock" />,
  );
  const loadingMm = container.querySelector(".ws-mm.ws-mm-empty");
  expect(loadingMm?.getAttribute("aria-hidden")).toBe("true");
  expect(loadingMm?.textContent).toBe("불러오는 중");

  rerender(
    <LayoutPreview name="수급 추적" loadState="error" mode="dock" />,
  );
  expect(container.querySelector(".ws-mm-empty")).toBeNull();
  expect(container.textContent).toContain("수급 추적");
  expect(container.textContent).not.toContain("불러오는 중");

  rerender(
    <LayoutPreview
      name="기본"
     
      windows={DEFAULT_LAYOUT.windows}
      placement={DEFAULT_LAYOUT.placement}
      mode="canvas"
      canvasArea={workArea(1280, 720)}
    />,
  );
  expect(container.querySelector(".ws-mm-empty")).toBeNull();
  const labels = [...container.querySelectorAll(".ws-mm-label")].map((el) => el.textContent);
  expect(labels).toEqual(["차트", "스크리너", "관심종목"]);

  const dockOnlyBoxes = previewBoxes({
    windows: [
      { id: windowId("cell-0"), kind: "chart" },
      { id: windowId("watchlist"), kind: "watchlist" },
    ],
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.35,
          first: { kind: "group", id: "g1", tabs: [windowId("cell-0")], active: windowId("cell-0") },
          second: { kind: "group", id: "g2", tabs: [windowId("watchlist")], active: windowId("watchlist") },
        },
        floats: [],
      },
      canvas: null,
    },
    mode: "canvas",
    canvasArea: workArea(1280, 720),
  });
  const dockChart = dockOnlyBoxes.find((box) => box.label === "차트")!;
  const dockWatchlist = dockOnlyBoxes.find((box) => box.label === "관심종목")!;
  expect(dockChart.w).toBeCloseTo(35, 0);
  expect(dockWatchlist.x + dockWatchlist.w).toBeCloseTo(100, 1);

  const fourChartBoxes = previewBoxes({
    windows: [
      { id: windowId("c1"), kind: "chart" },
      { id: windowId("c2"), kind: "chart" },
      { id: windowId("c3"), kind: "chart" },
      { id: windowId("c4"), kind: "chart" },
    ],
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          [windowId("c1")]: { x: 0, y: 0, w: 0.5, h: 0.5 },
          [windowId("c2")]: { x: 0.5, y: 0, w: 0.5, h: 0.5 },
          [windowId("c3")]: { x: 0, y: 0.5, w: 0.5, h: 0.5 },
          [windowId("c4")]: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
        },
        order: [windowId("c1"), windowId("c2"), windowId("c3"), windowId("c4")],
      },
    },
    mode: "dock",
  });
  expect(fourChartBoxes.map((box) => box.label)).toEqual(["차트", "차트 +2"]);
});

test("레이아웃 1~9는 Kbd로 표시하고 10번째부터는 빈 자리를 둔다", async () => {
  const manyLayouts = Array.from({ length: 11 }, (_, idx) => ({
    id: idx === 0 ? DEFAULT_LAYOUT_ID : `01900000-0000-7000-8000-0000000002${String(idx).padStart(2, "0")}`,
    name: idx === 0 ? "기본" : `레이아웃 ${idx + 1}`,
    updatedAt: 1_762_650_000,
  }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(manyLayouts), { status: 200, headers: { "Content-Type": "application/json" } })));
  useLayoutsStore.setState({ phase: "ready", layouts: manyLayouts });
  useLayoutMenuPresentation.setState({ surface: { kind: "closed" }, focus: null });

  render(<WorkspaceMenu />);
  fireEvent.click(screen.getByRole("button", { name: "레이아웃: 기본" }));
  const multiMenu = await screen.findByRole("menu", { name: "레이아웃" });

  const listGroup = within(multiMenu).getByRole("group", { name: "레이아웃 목록" });
  const rows = within(listGroup).getAllByRole("menuitemradio");
  expect(rows).toHaveLength(11);
  for (let i = 0; i < 9; i++) {
    const kbd = rows[i]!.querySelector("kbd.ui-kbd.ws-idx");
    expect(kbd?.textContent).toBe(String(i + 1));
    expect(kbd?.getAttribute("aria-hidden")).toBe("true");
    expect(kbd?.getAttribute("data-variant")).toBe("box");
  }
  for (let i = 9; i < 11; i++) {
    expect(rows[i]!.querySelector("kbd")).toBeNull();
    expect(rows[i]!.querySelector(".ws-idx-empty")).not.toBeNull();
  }

  const scrollSpy = vi.fn();
  rows[1]!.scrollIntoView = scrollSpy;
  rows[0]!.focus();
  fireEvent.keyDown(multiMenu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(rows[1]);
  expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest" });
});

test("위 막대 레이아웃 단추는 변경됨·저장 실패 칩과 저장 중 점을 상태에 맞게 보이고 메뉴 안 Ctrl+S로 저장을 부른다", async () => {
  render(<WorkspaceMenu />);
  const pill = screen.getByRole("button", { name: "레이아웃: 기본" });
  expect(pill.querySelector(".ws-dirty-chip")).toBeNull();
  expect(pill.querySelector(".ws-dot")).toBeNull();

  act(() => useLayoutStore.getState().setStyle(windowId("cell-0"), "line"));
  expect(pill.querySelector(".ws-dirty-chip")?.textContent).toContain("변경됨");
  expect(pill.getAttribute("data-layout-dirty")).toBe("true");

  fireEvent.click(pill);
  const menu = await screen.findByRole("menu", { name: "레이아웃" });
  expect(menu.querySelector(".pop-frame-head")?.textContent).toContain("변경됨");
  expect((within(menu).getByRole("menuitem", { name: "저장" }) as HTMLButtonElement).disabled).toBe(false);
  expect((within(menu).getByRole("menuitem", { name: "되돌리기" }) as HTMLButtonElement).disabled).toBe(false);

  const saveSpy = vi.spyOn(layoutMenu, "save").mockResolvedValue(undefined);
  fireEvent.keyDown(menu, { key: "s", code: "KeyS", ctrlKey: true });
  expect(saveSpy).toHaveBeenCalledOnce();
  saveSpy.mockRestore();

  act(() => usePersistStore.setState((s) => ({ saves: { ...s.saves, layout: { kind: "failed", reason: "error", message: "실패" } } })));
  expect(pill.querySelector(".ws-dirty-chip")?.textContent).toContain("저장 실패");
  expect(within(menu).getByRole("menuitem", { name: "다시 저장" })).toBeDefined();

  act(() => {
    useLayoutStore.getState().markSaved();
    usePersistStore.setState((s) => ({ saves: { ...s.saves, layout: { kind: "saving" } } }));
  });
  expect(pill.querySelector(".ws-dirty-chip")).toBeNull();
  expect(pill.querySelector(".ws-dot")?.getAttribute("title")).toBe("저장 중…");

  act(() => usePersistStore.setState((s) => ({ saves: { ...s.saves, layout: { kind: "idle" } } })));
  expect(pill.querySelector(".ws-dot")).toBeNull();
});
