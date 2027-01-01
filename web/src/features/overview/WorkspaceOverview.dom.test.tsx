// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { workArea } from "../../layout/canvas/geometry";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, DEFAULT_LAYOUT_ID, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { useLayoutsStore } from "../layouts/controller";
import { layoutMenu, useLayoutMenuPresentation } from "../layouts/presentation";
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

const SECOND = { id: "01900000-0000-7000-8000-000000000902", name: "단타", updatedAt: 1_762_650_000 };
const names = (overview: ReturnType<typeof open>) => [...overview.getByRole("group", { name: "레이아웃 목록" }).querySelectorAll(".ov-name")].map((element) => element.textContent);

test("저장된 레이아웃 이름만 보이고 창을 찾거나 더하는 칸은 없다", () => {
  useLayoutsStore.setState({ layouts: [...LAYOUTS, SECOND] });
  const overview = open();
  expect(names(overview)).toEqual(["기본", "단타"]);
  expect(overview.queryByRole("textbox")).toBeNull();
  expect(overview.queryByRole("button", { name: "창 더하기" })).toBeNull();
  expect(document.activeElement).toBe(overview.getByRole("button", { name: "기본" }));
});

test("방향키와 포인터로 고른 이름에 초점과 도구가 따라가고 끝에서 멈춘다", () => {
  useLayoutsStore.setState({ layouts: [...LAYOUTS, SECOND] });
  const overview = open();
  const second = overview.getByRole("button", { name: "단타" });
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(second);
  expect(overview.getByRole("button", { name: "사본 만들기" })).toBeTruthy();
  fireEvent.keyDown(second, { key: "ArrowDown" });
  expect(document.activeElement).toBe(second);
  fireEvent.pointerMove(overview.getByRole("button", { name: "기본" }));
  expect(document.activeElement).toBe(overview.getByRole("button", { name: "기본" }));
  expect(overview.getByRole("button", { name: "다른 이름으로 저장" })).toBeTruthy();
});

test("숫자 키는 그 차례의 레이아웃을 열고 없는 차례는 무시한다", async () => {
  const select = vi.spyOn(layoutMenu, "select").mockResolvedValue();
  useLayoutsStore.setState({ layouts: [...LAYOUTS, SECOND] });
  const overview = open();
  act(() => useLayoutsStore.setState({ phase: "ready", layouts: [...LAYOUTS, SECOND] }));
  await waitFor(() => expect(overview.getByRole("button", { name: "단타" }).getAttribute("aria-disabled")).toBeNull());
  fireEvent.keyDown(document.activeElement!, { key: "3" });
  expect(select).not.toHaveBeenCalled();
  fireEvent.keyDown(document.activeElement!, { key: "2" });
  expect(select).toHaveBeenCalledExactlyOnceWith(SECOND.id);
});

test("지금 레이아웃 이름을 누르면 펼쳐 보기만 닫힌다", () => {
  const overview = open();
  fireEvent.click(overview.getByRole("button", { name: "기본" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "레이아웃: 기본" }));
});

test("서버와 다를 때만 서버에서 불러오기와 서버에 저장이 보인다", () => {
  const overview = open();
  expect(overview.queryByRole("button", { name: "서버에 저장" })).toBeNull();
  expect(overview.getByText("이 PC와 서버에 모두 저장됨")).toBeTruthy();
  act(() => useLayoutStore.setState({ dirty: true }));
  expect(overview.getByRole("button", { name: "서버에 저장" })).toBeTruthy();
  expect(overview.getByRole("button", { name: "서버에서 불러오기" })).toBeTruthy();
  expect(overview.getByText("이 PC에는 자동으로 저장됩니다")).toBeTruthy();
  expect(overview.getByRole("img", { name: "이 PC에만 저장됨" })).toBeTruthy();
});

test("서버와 다르면 차트 단추 말풍선이 이 PC에만 저장됐다고 말한다", () => {
  renderWithProviders(<WorkspaceRailButton />);
  const button = screen.getByRole("button", { name: "레이아웃: 기본" });
  expect(button.title).toMatch(/^기본 · 작업 화면 펼쳐 보기/);
  act(() => useLayoutStore.setState({ dirty: true }));
  expect(button.title).toMatch(/^기본 · 이 PC에만 저장됨/);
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

test("페이지를 떠나며 닫으면 초점을 옮기지 않는다", () => {
  open();
  act(() => layoutMenu.dismissMenu());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(useLayoutMenuPresentation.getState().focus).toBeNull();
});
