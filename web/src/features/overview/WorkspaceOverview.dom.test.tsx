// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { workArea } from "../../layout/canvas/geometry";
import { MAX_WINDOWS, windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, DEFAULT_LAYOUT_ID, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { useLayoutsStore } from "../layouts/controller";
import { layoutMenu, useLayoutMenuPresentation } from "../layouts/presentation";
import { WINDOW_LIMIT_REASON } from "../workspace/manage";
import { WorkspaceOverview } from "./WorkspaceOverview";
import { WorkspaceRailButton } from "./WorkspaceRailButton";

const chart = windowId("cell-0");
const watchlist = windowId("watchlist");
const screener = windowId("screener");
const LAYOUTS = [{ id: DEFAULT_LAYOUT_ID, name: "기본", updatedAt: 1_762_650_000 }];
const same = { x: 0.05, y: 0.05, w: 0.5, h: 0.6 };

function seed(alwaysOnTop: readonly ReturnType<typeof windowId>[] = []) {
  useLayoutStore.getState().load({
    ...DEFAULT_LAYOUT,
    windows: DEFAULT_LAYOUT.windows.filter((window) => [chart, watchlist, screener].includes(window.id)),
    placement: { v: 1, dock: null, canvas: { rects: { [chart]: same, [watchlist]: same, [screener]: { x: 0.72, y: 0.05, w: 0.25, h: 0.6 } }, order: [chart, watchlist, screener], alwaysOnTop: [...alwaysOnTop] } },
  });
  useLayoutStore.getState().setCanvasArea(workArea(1280, 720));
}

function Shell() {
  const open = useLayoutMenuPresentation((s) => s.surface.kind === "menu");
  const stage = useRef<HTMLDivElement>(null);
  const plane = useRef<HTMLDivElement>(null);
  return (
    <>
      <WorkspaceRailButton />
      <div ref={stage}>
        <div ref={plane} />
        {open && <WorkspaceOverview stage={stage} plane={plane} />}
      </div>
    </>
  );
}

function open() {
  renderWithProviders(<Shell />);
  fireEvent.click(screen.getByRole("button", { name: "레이아웃: 기본" }));
  return within(screen.getByRole("dialog", { name: "작업 화면 펼쳐 보기" }));
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1500);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(860);
  stubFetch(() => undefined);
  usePersistStore.setState({ phase: { kind: "ready" }, saves: { layout: { kind: "idle" }, ui: { kind: "idle" }, watchlist: { kind: "idle" } } });
  useLayoutsStore.setState({ phase: "ready", layouts: LAYOUTS });
  useLayoutMenuPresentation.setState({ surface: { kind: "closed" }, focus: null });
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, placementMode: "canvas" } }));
  seed();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useLayoutMenuPresentation.setState({ surface: { kind: "closed" }, focus: null });
});

test("레일 단추가 이름과 열린 창·가려진 창 수를 말하고 가려진 창은 그림에서 뺀다", () => {
  renderWithProviders(<WorkspaceRailButton />);
  const button = screen.getByRole("button", { name: "레이아웃: 기본" });
  expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe("열린 창 3, 가려진 창 1");
  expect(button.querySelectorAll("rect")).toHaveLength(2);
});

test("창을 누르면 맨 앞으로 오고 펼쳐 보기가 닫힌다", () => {
  const overview = open();
  fireEvent.click(overview.getByRole("button", { name: "차트" }));
  expect(useLayoutStore.getState().layout.placement.canvas?.order.at(-1)).toBe(chart);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("핀은 항상 위를 바꾸고 마지막 차트는 닫지 못한다", () => {
  const overview = open();
  fireEvent.click(overview.getByRole("button", { name: "관심종목 항상 위" }));
  expect(useLayoutStore.getState().layout.placement.canvas?.alwaysOnTop).toEqual([watchlist]);
  expect(overview.getByRole<HTMLButtonElement>("button", { name: "차트 닫기" }).disabled).toBe(true);
});

test("이름이 맞는 열린 창이 있으면 Enter로 그 창이 앞으로 온다", () => {
  const overview = open();
  const search = overview.getByRole("textbox", { name: "창 찾기·더하기" });
  fireEvent.change(search, { target: { value: "차트" } });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(useLayoutStore.getState().layout.windows).toHaveLength(3);
  expect(useLayoutStore.getState().layout.placement.canvas?.order.at(-1)).toBe(chart);
});

test("열린 창에 없으면 Enter로 새 창을 더하고 펼쳐 보기는 남는다", () => {
  const overview = open();
  const search = overview.getByRole("textbox", { name: "창 찾기·더하기" });
  fireEvent.change(search, { target: { value: "고래" } });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(useLayoutStore.getState().layout.windows.map((window) => window.kind)).toContain("whale");
  expect(overview.queryByRole("menu", { name: "창 더하기" })).toBeNull();
  expect(screen.getByRole("dialog", { name: "작업 화면 펼쳐 보기" })).toBeTruthy();
});

test("Shift를 누른 채 더하면 판이 열려 있다", () => {
  const overview = open();
  fireEvent.click(overview.getByRole("button", { name: "창 더하기" }));
  fireEvent.click(overview.getByRole("menuitem", { name: "체결" }), { shiftKey: true });
  fireEvent.click(overview.getByRole("menuitem", { name: "체결" }), { shiftKey: true });
  expect(useLayoutStore.getState().layout.windows.filter((window) => window.kind === "trades")).toHaveLength(2);
  expect(overview.getByRole("menu", { name: "창 더하기" })).toBeTruthy();
});

test("Esc는 판을 먼저 닫고 그다음 펼쳐 보기를 닫는다", () => {
  const overview = open();
  fireEvent.click(overview.getByRole("button", { name: "창 더하기" }));
  const search = overview.getByRole("textbox", { name: "창 찾기·더하기" });
  fireEvent.keyDown(search, { key: "Escape" });
  expect(overview.queryByRole("menu", { name: "창 더하기" })).toBeNull();
  fireEvent.keyDown(search, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "레이아웃: 기본" }));
});

test("맞는 창 종류가 없으면 그렇다고 말한다", () => {
  const overview = open();
  fireEvent.change(overview.getByRole("textbox", { name: "창 찾기·더하기" }), { target: { value: "없는이름" } });
  expect(overview.getByRole("status").textContent).toBe("“없는이름”에 맞는 창이 없습니다");
});

test("창 한도에 차면 이유를 말하고 더하지 않는다", () => {
  const base = structuredClone(useLayoutStore.getState().layout);
  while (base.windows.length < MAX_WINDOWS) base.windows.push({ id: windowId(`trades-${base.windows.length}`), kind: "trades", link: null });
  useLayoutStore.getState().load(base);
  const overview = open();
  fireEvent.click(overview.getByRole("button", { name: "창 더하기" }));
  expect(overview.getByRole("status").textContent).toBe(WINDOW_LIMIT_REASON);
  expect(overview.getByRole<HTMLButtonElement>("menuitem", { name: "체결" }).disabled).toBe(true);
});

test("저장하지 않은 변경이 있을 때만 되돌리기와 저장이 보인다", () => {
  const overview = open();
  expect(overview.queryByRole("button", { name: "저장" })).toBeNull();
  act(() => useLayoutStore.setState({ dirty: true }));
  expect(overview.getByRole("button", { name: "저장" })).toBeTruthy();
  expect(overview.getByRole("button", { name: "되돌리기" })).toBeTruthy();
});

test("이름 바꾸기 중 Esc는 이름 칸만 닫고 하나뿐인 레이아웃은 지우지 못한다", async () => {
  const overview = open();
  await waitFor(() => expect(overview.getByRole<HTMLButtonElement>("button", { name: "이름 바꾸기" }).disabled).toBe(false));
  expect(overview.getByRole<HTMLButtonElement>("button", { name: "지우기" }).disabled).toBe(true);
  fireEvent.click(overview.getByRole("button", { name: "이름 바꾸기" }));
  const name = overview.getByRole("textbox", { name: "레이아웃 이름" });
  fireEvent.keyDown(name, { key: "Escape" });
  expect(overview.queryByRole("textbox", { name: "레이아웃 이름" })).toBeNull();
  expect(screen.getByRole("dialog", { name: "작업 화면 펼쳐 보기" })).toBeTruthy();
});

test("도킹에서는 핀 단추가 없다", () => {
  useUiStore.setState((s) => ({ ...s, prefs: { ...s.prefs, placementMode: "dock" } }));
  useLayoutStore.getState().setCanvasArea(null);
  const overview = open();
  expect(overview.queryByRole("button", { name: /항상 위/ })).toBeNull();
});

test("페이지를 떠나며 닫으면 초점을 옮기지 않는다", () => {
  open();
  act(() => layoutMenu.dismissMenu());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(useLayoutMenuPresentation.getState().focus).toBeNull();
});
