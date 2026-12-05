// @vitest-environment happy-dom
import { act, fireEvent, render as renderElement, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { beforeEach, expect, test } from "vitest";
import type { AccountStatus } from "../../api/generated/AccountStatus";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useAccountStore } from "../../stores/account";
import { useUiStore } from "../../stores/ui";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { useCoachStore } from "../coach/coachStore";
import { AccountMenuBody } from "./AccountMenu";
import { AccountMenuButton } from "./AccountMenuButton";
import { accountMenuView } from "./accountMenuView";

const SIGNED_IN: AccountStatus = {
  state: "signed_in",
  provider: "naver",
  accountId: "0123456789abcdef",
  signedInAt: 1,
  sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
};

const Where = () => <output data-testid="where">{useLocation().pathname}</output>;
const render = (ui: ReactElement, path = "/") => renderElement(<MemoryRouter initialEntries={[path]}>{ui}<Where /></MemoryRouter>);

beforeEach(() => {
  installDomShims();
  useCoachStore.getState().reset();
  useServerModeStore.setState({ kind: "public" });
  useAccountStore.setState({ status: SIGNED_IN });
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
});

resetDomAfterEach();

const openMenu = () => {
  render(<AccountMenuButton />);
  fireEvent.click(screen.getByTestId("account-menu-button"));
};

test("단추는 aria-expanded로 열림을 알리고 role=menu를 연다", () => {
  render(<AccountMenuButton />);
  const button = screen.getByTestId("account-menu-button");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("menu", { name: "계정 메뉴" })).toBeTruthy();
});

test("↑↓로 항목 사이를 옮기고 Esc는 단추로 초점을 돌린다", () => {
  openMenu();
  const items = screen.getAllByRole("menuitem");
  items[0]!.focus();
  fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(items[1]);
  fireEvent.keyDown(items[1]!, { key: "ArrowUp" });
  expect(document.activeElement).toBe(items[0]);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(screen.getByTestId("account-menu-button"));
});

test("로그아웃은 한 단계 확인을 거치고 취소하면 메뉴로 돌아온다", () => {
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "로그아웃" }));
  expect(screen.getByRole("alertdialog", { name: "로그아웃 확인" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("menuitem", { name: "로그아웃" })).toBeTruthy();
});

test("이름은 Enter로 확정하면 아바타 글자가 바뀐다", () => {
  openMenu();
  expect(screen.getByTestId("account-menu-button").querySelector(".acct-avatar-text")).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "이름 정하기" }));
  const field = screen.getByRole("textbox", { name: "표시 이름(선택)" });
  act(() => {
    fireEvent.change(field, { target: { value: "수진" } });
  });
  expect(useUiStore.getState().prefs.profile.displayName).toBeNull();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(screen.getByTestId("account-menu-button").querySelector(".acct-avatar-text")?.textContent).toBe("수");
  expect(useUiStore.getState().prefs.profile.displayName).toBe("수진");
});

test("이름을 입력한 채 탭이 숨겨지면 저장 전송보다 먼저 이름을 확정한다", () => {
  const seenByFlush: (string | null)[] = [];
  const flush = () => { seenByFlush.push(useUiStore.getState().prefs.profile.displayName); };
  document.addEventListener("visibilitychange", flush);
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "이름 정하기" }));
  act(() => {
    fireEvent.change(screen.getByRole("textbox", { name: "표시 이름(선택)" }), { target: { value: "수진" } });
  });
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
  document.removeEventListener("visibilitychange", flush);
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  expect(seenByFlush).toEqual(["수진"]);
});

test("local_only는 톱니 단추이고 로그아웃이 없다", () => {
  useAccountStore.setState({ status: { state: "local_only" } });
  openMenu();
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-label")).toBe("설정");
  expect(screen.queryByRole("menuitem", { name: "로그아웃" })).toBeNull();
});

test("화면 안내 다시 보기는 전체 페이지에서 작업 영역으로 옮기고 안내를 요청한다", () => {
  render(<AccountMenuButton />, "/heatmap");
  fireEvent.click(screen.getByTestId("account-menu-button"));
  fireEvent.click(screen.getByRole("menuitem", { name: "화면 안내 다시 보기" }));
  expect(useCoachStore.getState().state.kind).toBe("pending-replay");
  expect(screen.getByTestId("where").textContent).toBe("/");
});

test("로그아웃 확인을 취소하면 로그아웃 항목으로 초점이 돌아온다", () => {
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "로그아웃" }));
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "로그아웃" }));
});

test("로그아웃 확인에서 Esc는 확인만 취소하고 메뉴는 남긴다", () => {
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "로그아웃" }));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("menu", { name: "계정 메뉴" })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "로그아웃" }));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
});

test("이름 바꾸기를 마치면 이름 단추로 초점이 돌아온다", () => {
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "이름 정하기" }));
  fireEvent.click(screen.getByRole("button", { name: "완료" }));
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "이름 정하기" }));
});

test("공백이 든 이름을 지워도 입력 중에는 공백이 사라지지 않는다", () => {
  useUiStore.setState({ prefs: { ...DEFAULT_UI_PREFS, profile: { displayName: "Kim L" } } });
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "이름 바꾸기" }));
  const field = screen.getByRole("textbox", { name: "표시 이름(선택)" }) as HTMLInputElement;
  act(() => {
    fireEvent.change(field, { target: { value: "Kim " } });
  });
  expect(field.value).toBe("Kim ");
});

test("Tab으로 메뉴 밖으로 나가면 메뉴가 닫힌다", () => {
  openMenu();
  const items = screen.getAllByRole("menuitem");
  fireEvent.keyDown(items[0]!, { key: "Tab" });
  expect(screen.queryByRole("menu")).toBeNull();
});

test("시트에서는 선택한 테마가 data-selected로 표시된다", () => {
  const view = accountMenuView({ status: SIGNED_IN, link: null, publicMode: true, displayName: null })!;
  render(<AccountMenuBody view={view} onDone={() => {}} sheet showReplay={false} />);
  const pressed = screen.getAllByRole("button").filter((button) => button.getAttribute("aria-pressed") === "true");
  expect(pressed).toHaveLength(1);
  expect(pressed[0]!.hasAttribute("data-selected")).toBe(true);
});

test("계정 상태를 모르면 설정 전용 메뉴가 나온다", () => {
  useAccountStore.setState({ status: null });
  openMenu();
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-label")).toBe("설정");
  expect(screen.getByRole("menuitem", { name: /증권사 · 계좌/ })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "로그아웃" })).toBeNull();
});

test("설정 단축키 힌트는 실제 바인딩에서 나온다", () => {
  openMenu();
  expect(screen.getByRole("menuitem", { name: /일반 · 화면 설정/ }).querySelector("kbd")?.textContent).toBe("Alt+,");
  expect(screen.getByRole("menuitem", { name: /증권사 · 계좌/ }).querySelector("kbd")).toBeNull();
});
