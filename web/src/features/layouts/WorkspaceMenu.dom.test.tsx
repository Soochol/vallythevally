// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { workArea } from "../../layout/canvas/geometry";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, DEFAULT_LAYOUT_ID, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useUiStore } from "../../stores/ui";
import { useLayoutsStore } from "./controller";
import { LayoutPreview, previewBoxes } from "./LayoutPreview";
import { useLayoutMenuPresentation } from "./presentation";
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
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, layoutMode: "canvas" } }));
  useLayoutStore.getState().load(DEFAULT_LAYOUT);
  useLayoutStore.getState().setCanvasArea(workArea(1280, 720));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useLayoutMenuPresentation.setState({ surface: { kind: "closed" }, focus: null });
});

test("레이아웃 팝오버 배치 묶음은 도킹 전환과 도킹 전용 항목을 숨기고 정리·되돌리기·다시 하기만 보인다", async () => {
  render(
    <div>
      <WorkspaceMenu />
      <button type="button">바깥 버튼</button>
    </div>,
  );
  fireEvent.click(screen.getByRole("button", { name: "레이아웃: 기본" }));
  const menu = await screen.findByRole("menu", { name: "레이아웃" });
  const arrangeGroup = within(menu).getByRole("group", { name: "배치" });
  const items = within(arrangeGroup).getAllByRole("menuitem");
  expect(items).toHaveLength(3);
  expect(within(arrangeGroup).getByRole("menuitem", { name: /^가지런히/ })).toBe(items[0]);
  expect(within(arrangeGroup).getByRole("menuitem", { name: "배치 되돌리기" })).toBe(items[1]);
  expect(within(arrangeGroup).getByRole("menuitem", { name: "배치 다시 하기" })).toBe(items[2]);
  expect(items[1]?.hasAttribute("disabled")).toBe(true);
  expect(items[2]?.hasAttribute("disabled")).toBe(true);
  expect(screen.queryByRole("group", { name: "창 배치 방식" })).toBeNull();
  expect(screen.queryByRole("button", { name: "도킹" })).toBeNull();
  expect(screen.queryByRole("button", { name: "캔버스" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "크기 모두 고르게" })).toBeNull();
  expect(screen.queryByRole("group", { name: "십자선 연동" })).toBeNull();
  expect(menu.contains(document.activeElement)).toBe(true);
});

test("겹친 창이 있으면 상단 바에는 겹침 칩이 없고 메뉴의 가지런히 옆에 겹침 수를 보인다", async () => {
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          [windowId("cell-0")]: { x: 0.05, y: 0.05, w: 0.5, h: 0.6 },
          [windowId("watchlist")]: { x: 0.2, y: 0.15, w: 0.4, h: 0.6 },
          [windowId("screener")]: { x: 0.72, y: 0.05, w: 0.25, h: 0.6 },
        },
        order: [windowId("cell-0"), windowId("watchlist"), windowId("screener")],
      },
    },
  });

  render(<WorkspaceMenu />);
  expect(screen.queryByRole("button", { name: /^겹침 \d+, 가지런히$/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "레이아웃: 기본" }));
  const menu = await screen.findByRole("menu", { name: "레이아웃" });
  const tidy = within(menu).getByRole("menuitem", { name: /^가지런히/ });
  expect(tidy.textContent).toContain("겹침 1");
  fireEvent.click(tidy);
  expect(useLayoutStore.getState().layout.placement.canvas).not.toBeNull();
});

test("배치 되돌리기와 다시 하기는 팝오버를 유지하고 가지런히는 닫는다", async () => {
  useLayoutStore.getState().arrange({
    windows: DEFAULT_LAYOUT.windows,
    placement: {
      v: 1,
      dock: null,
      canvas: {
        rects: {
          [windowId("cell-0")]: { x: 0.1, y: 0.1, w: 0.45, h: 0.55 },
          [windowId("watchlist")]: { x: 0.2, y: 0.15, w: 0.35, h: 0.55 },
          [windowId("screener")]: { x: 0.6, y: 0.1, w: 0.3, h: 0.55 },
        },
        order: [windowId("cell-0"), windowId("watchlist"), windowId("screener")],
      },
    },
  });

  render(<WorkspaceMenu />);
  fireEvent.click(screen.getByRole("button", { name: "레이아웃: 기본" }));
  const menu = await screen.findByRole("menu", { name: "레이아웃" });
  const arrangeGroup = within(menu).getByRole("group", { name: "배치" });
  const undo = within(arrangeGroup).getByRole("menuitem", { name: "배치 되돌리기" });
  const redo = within(arrangeGroup).getByRole("menuitem", { name: "배치 다시 하기" });

  expect(undo.hasAttribute("disabled")).toBe(false);
  expect(redo.hasAttribute("disabled")).toBe(true);
  fireEvent.click(undo);
  expect(screen.getByRole("menu", { name: "레이아웃" }).isConnected).toBe(true);
  expect(undo.hasAttribute("disabled")).toBe(true);
  expect(redo.hasAttribute("disabled")).toBe(false);

  fireEvent.click(redo);
  expect(screen.getByRole("menu", { name: "레이아웃" }).isConnected).toBe(true);
  expect(undo.hasAttribute("disabled")).toBe(false);
  expect(redo.hasAttribute("disabled")).toBe(true);

  fireEvent.click(within(arrangeGroup).getByRole("menuitem", { name: /^가지런히/ }));
  expect(screen.queryByRole("menu", { name: "레이아웃" })).toBeNull();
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

test("레이아웃 메뉴 머리와 지금 레이아웃 칸, 고정 새 레이아웃 줄, 꼬리 문구를 규격대로 그린다", async () => {
  render(<WorkspaceMenu />);
  fireEvent.click(screen.getByRole("button", { name: "레이아웃: 기본" }));
  const menu = await screen.findByRole("menu", { name: "레이아웃" });

  expect(menu.querySelector(".ws-head")?.textContent).toContain("레이아웃");
  expect(menu.querySelector(".ws-head")?.textContent).toContain("자동 저장됨");

  const currentSection = menu.querySelector(".ws-cur");
  expect(currentSection?.textContent).toContain("지금 레이아웃");
  expect(currentSection?.querySelector(".ws-cur-name")?.tagName).not.toBe("BUTTON");
  expect(currentSection?.querySelector(".ws-cur-name")?.textContent).toBe("기본");

  const renameBtn = within(menu).getByRole("menuitem", { name: "이름 바꾸기" });
  const saveAsBtn = within(menu).getByRole("menuitem", { name: "새 이름으로 저장" });
  const deleteBtn = within(menu).getByRole("menuitem", { name: "지우기" });
  expect(renameBtn.textContent).toContain("이름 바꾸기");
  expect(saveAsBtn.textContent).toContain("복제");
  expect(deleteBtn.textContent).toContain("지우기");

  expect(menu.textContent).toContain("다른 레이아웃으로 바꾸기");
  const listGroup = within(menu).getByRole("group", { name: "레이아웃 목록" });
  const currentRow = within(listGroup).getByRole("menuitemradio", { name: "기본" });
  expect(currentRow.querySelector(".ws-row-chk svg")).not.toBeNull();

  const presetGroup = menu.querySelector("[data-layout-presets]");
  expect(presetGroup).not.toBeNull();
  expect(listGroup.contains(presetGroup)).toBe(false);
  expect(presetGroup?.textContent).toContain("새 레이아웃");
  expect(presetGroup?.textContent).toContain("기본 틀 · 창 3");

  const arrangeGroup = within(menu).getByRole("group", { name: "배치" });
  expect(arrangeGroup.textContent).toContain("창 배치");
  expect(within(arrangeGroup).getByRole("menuitem", { name: /^가지런히/ }).textContent).toContain("가지런히 놓기");

  fireEvent.click(saveAsBtn);
  expect(menu.querySelector(".ws-namer-label")?.textContent).toBe("복제 — 새 이름으로 저장");
});

test("미리보기 네모는 캔버스·도킹 묶음(+N)·떠 있는 창의 이름표를 싣고 불러오는 동안 빈 틀을 보인다", () => {
  const canvasBoxes = previewBoxes({
    windows: DEFAULT_LAYOUT.windows,
    placement: DEFAULT_LAYOUT.placement,
    mode: "canvas",
    canvasArea: workArea(1280, 720),
  });
  expect(canvasBoxes.map((box) => box.label)).toEqual(["차트", "관심종목", "스크리너"]);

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
        floats: [{ window: windowId("trades"), rect: { x: 0.2, y: 0.2, w: 0.3, h: 0.3 } }],
      },
      canvas: null,
    },
    mode: "dock",
  });
  expect(dockBoxes.map((box) => box.label)).toEqual(["차트", "스크리너 +1", "체결"]);

  const { rerender, container } = render(
    <LayoutPreview name="수급 추적" updatedLabel="어제 15:31" mode="dock" />,
  );
  const loadingMm = container.querySelector(".ws-mm.ws-mm-empty");
  expect(loadingMm?.getAttribute("aria-hidden")).toBe("true");
  expect(loadingMm?.textContent).toBe("불러오는 중");

  rerender(
    <LayoutPreview name="수급 추적" updatedLabel="어제 15:31" loadState="error" mode="dock" />,
  );
  expect(container.querySelector(".ws-mm-empty")).toBeNull();
  expect(container.textContent).toContain("수급 추적");
  expect(container.textContent).not.toContain("불러오는 중");

  rerender(
    <LayoutPreview
      name="기본"
      updatedLabel="지금"
      windows={DEFAULT_LAYOUT.windows}
      placement={DEFAULT_LAYOUT.placement}
      mode="canvas"
      canvasArea={workArea(1280, 720)}
    />,
  );
  expect(container.querySelector(".ws-mm-empty")).toBeNull();
  const labels = [...container.querySelectorAll(".ws-mm-label")].map((el) => el.textContent);
  expect(labels).toEqual(["차트", "관심종목", "스크리너"]);
});

test("레이아웃 1~9는 Kbd로 표시하고 10번째부터는 빈 자리를 두며 2개 이상일 때만 숫자 키 안내를 보인다", async () => {
  const { unmount } = render(<WorkspaceMenu />);
  fireEvent.click(screen.getByRole("button", { name: "레이아웃: 기본" }));
  const singleMenu = await screen.findByRole("menu", { name: "레이아웃" });
  expect(singleMenu.textContent).not.toContain("숫자 키로 바로 열기");
  unmount();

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
  expect(multiMenu.textContent).toContain("숫자 키로 바로 열기");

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
