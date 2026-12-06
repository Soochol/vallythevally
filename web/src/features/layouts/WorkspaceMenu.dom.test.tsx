// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { workArea } from "../../layout/canvas/geometry";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, DEFAULT_LAYOUT_ID, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useUiStore } from "../../stores/ui";
import { useLayoutsStore } from "./controller";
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

test("틀에서 새로 만들기 묶음에 기본 틀만 보이고 호버 시 미리보기가 유지된다", async () => {
  render(<WorkspaceMenu />);
  fireEvent.click(screen.getByRole("button", { name: "레이아웃: 기본" }));
  const menu = await screen.findByRole("menu", { name: "레이아웃" });
  const presetGroup = within(menu).getByRole("group", { name: "틀에서 새로 만들기" });
  const presetItems = within(presetGroup).getAllByRole("menuitem");
  expect(presetItems.map((item) => item.getAttribute("data-preset-id"))).toEqual(["default"]);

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
