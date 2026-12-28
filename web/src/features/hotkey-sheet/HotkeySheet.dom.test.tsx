// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, test } from "vitest";
import { windowId } from "../../layout/kinds";
import { useAccountStore } from "../../stores/account";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { createTestQueryClient } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { AccountMenuButton } from "../account-menu/AccountMenuButton";
import { PageRail } from "../page-rail/PageRail";
import { useHotkeys } from "../useHotkeys";
import { HotkeySheet } from "./HotkeySheet";

const SEARCH_TITLE = "종목 검색 (/)";
const queryClient = createTestQueryClient();

function WorkspaceKeys() {
  useHotkeys(true);
  return null;
}

function Harness() {
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <WorkspaceKeys />
        <PageRail page="workspace" />
        <AccountMenuButton />
        <button type="button" title={SEARCH_TITLE}>검색</button>
        <input aria-label="입력 칸" />
        <HotkeySheet />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const pressQuestion = (target: Element | Window = window) =>
  fireEvent.keyDown(target, { key: "?", code: "Slash", shiftKey: true });

beforeEach(() => {
  installDomShims();
  useLayoutStore.setState({ layout: structuredClone(DEFAULT_LAYOUT) });
  useSelectionStore.setState({ activeCell: windowId("cell-0"), dialog: null });
  useUiStore.getState().setHotkeys({});
  useAccountStore.setState({ status: { state: "local_only" } });
});

resetDomAfterEach();

const sheet = () => screen.queryByRole("dialog", { name: "단축키" });

test("작업 영역에서 ?를 누르면 단축키 판이 열리고 Esc로 닫히며 초점이 돌아온다", () => {
  render(<Harness />);
  expect(sheet()).toBeNull();
  const trigger = screen.getByTitle(SEARCH_TITLE);
  trigger.focus();
  pressQuestion();
  const dialog = sheet();
  expect(dialog).not.toBeNull();
  for (const label of ["어디서나", "차트", "창과 레이아웃", "그리기"]) {
    expect(screen.getByRole("region", { name: label })).toBeTruthy();
  }
  fireEvent.keyDown(window, { key: "Escape" });
  expect(sheet()).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test("차트 칸에서 ?를 눌러도 같은 판이 열리고 드로잉 조작이 함께 보인다", () => {
  render(<><Harness /><section aria-label="칸 1: 삼성전자" tabIndex={0} /></>);
  pressQuestion(screen.getByLabelText("칸 1: 삼성전자"));
  expect(sheet()).not.toBeNull();
  expect(within(screen.getByRole("region", { name: "그리기" })).getByText("시연 커서")).toBeTruthy();
});

test("찾기 입력 칸에 초점이 있으면 ?는 글자로 들어가고 판은 열리지 않는다", () => {
  render(<Harness />);
  const input = screen.getByLabelText("입력 칸") as HTMLInputElement;
  input.focus();
  pressQuestion(input);
  expect(sheet()).toBeNull();
});

test("판에서 배치 되돌리기로 찾으면 배치 되돌리기 줄만 남는다", () => {
  render(<Harness />);
  pressQuestion();
  const find = screen.getByRole("textbox", { name: "단축키 찾기" });
  fireEvent.change(find, { target: { value: "배치 되돌리기" } });
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(1);
  expect(items[0]!.textContent).toContain("배치 되돌리기");
  expect([...items[0]!.querySelectorAll("kbd")].map((k) => k.textContent)).toEqual(["Ctrl", "Z"]);
  fireEvent.change(find, { target: { value: "없는동작" } });
  expect(sheet()!.textContent).toContain("맞는 단축키가 없습니다");
});

test("시스템 설정에서 바꾼 키가 판에 보이고 설정에서 보기는 단축키 메뉴를 연다", () => {
  useUiStore.getState().setHotkeys({ search: ["Alt+KeyQ"] });
  render(<Harness />);
  pressQuestion();
  const line = screen.getAllByRole("listitem").find((el) => el.textContent?.includes("종목 검색"));
  expect(line).toBeTruthy();
  expect([...line!.querySelectorAll("kbd")].map((k) => k.textContent)).toEqual(["Alt", "Q"]);
  fireEvent.click(screen.getByRole("button", { name: "설정에서 보기" }));
  expect(sheet()).toBeNull();
  expect(useSelectionStore.getState().dialog).toEqual({ kind: "system-settings", place: { at: "menu", menu: "hotkeys" } });
});

test("판에서 바로 키를 넣고, 쓰는 키면 옮길지 묻고, 녹음 중 Esc는 판을 닫지 않는다", () => {
  render(<Harness />);
  pressQuestion();
  fireEvent.click(screen.getByRole("button", { name: "반직선 키 넣기" }));
  fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
  expect(sheet()).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "반직선 키 넣기" }));
  fireEvent.keyDown(window, { key: "q", code: "KeyQ", altKey: true });
  expect(useUiStore.getState().prefs.hotkeys["tool:ray"]).toEqual(["Alt+KeyQ"]);
  fireEvent.click(screen.getByRole("button", { name: "반직선 바꾸기" }));
  fireEvent.keyDown(window, { key: "t", code: "KeyT" });
  fireEvent.click(screen.getByRole("button", { name: "여기로 옮기기" }));
  expect(useUiStore.getState().prefs.hotkeys["tool:ray"]).toEqual(["KeyT"]);
});

test("레일에는 단축키 단추가 없다", () => {
  render(<Harness />);
  const rail = screen.getByRole("navigation", { name: "옆 막대" });
  expect(rail.querySelector("button[title='단축키 (?)']")).toBeNull();
});
