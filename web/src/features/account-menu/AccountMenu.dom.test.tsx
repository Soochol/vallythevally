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
  const confirm = screen.getByRole("alertdialog", { name: "로그아웃 확인" });
  expect(confirm.textContent).toContain("이 기기의 로그인이 끝납니다. 키는 브라우저 금고에 남습니다.");
  expect(confirm.textContent).not.toMatch(/게이트웨이|키움|한투|점검/);
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("menuitem", { name: "로그아웃" })).toBeTruthy();
});

test("로컬 모드 로그아웃 확인은 키체인 보관과 모순 없는 문구를 보인다", () => {
  useServerModeStore.setState({ kind: "local" });
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "로그아웃" }));
  const confirm = screen.getByRole("alertdialog", { name: "로그아웃 확인" });
  expect(confirm.textContent).toContain("이 기기의 로그인이 끝납니다. 키는 이 PC 키체인에 남습니다.");
  expect(confirm.textContent).not.toContain("브라우저 금고");
  expect(confirm.textContent).not.toMatch(/게이트웨이|키움|한투|점검/);
});

test("직접 정한 닉네임이 바뀌면 아바타 이니셜과 메뉴 제목이 갱신된다", () => {
  openMenu();
  expect(screen.getByTestId("account-menu-button").querySelector(".acct-avatar-text")).toBeNull();
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-label")).toBe("네이버 계정 계정 메뉴");
  act(() => {
    useUiStore.getState().setDisplayName("수진");
  });
  expect(screen.getByTestId("account-menu-button").querySelector(".acct-avatar-text")?.textContent).toBe("수");
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-label")).toBe("수진 계정 메뉴");
  expect(screen.getByRole("menu", { name: "계정 메뉴" }).textContent).toContain("수진");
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

test("F21: 메뉴가 열린 상태에서 disabled가 true였다가 다시 false가 돼도 메뉴가 저절로 다시 열리지 않는다", () => {
  const view = render(<AccountMenuButton disabled={false} />);
  fireEvent.click(screen.getByTestId("account-menu-button"));
  expect(screen.getByRole("menu", { name: "계정 메뉴" })).toBeTruthy();

  view.rerender(
    <MemoryRouter initialEntries={["/"]}>
      <AccountMenuButton disabled={true} />
      <Where />
    </MemoryRouter>,
  );
  expect(screen.queryByRole("menu")).toBeNull();

  view.rerender(
    <MemoryRouter initialEntries={["/"]}>
      <AccountMenuButton disabled={false} />
      <Where />
    </MemoryRouter>,
  );
  expect(screen.queryByRole("menu")).toBeNull();
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-expanded")).toBe("false");
});

test("F7: 메뉴가 열린 상태에서 로그아웃(view=null)을 거쳐 재로그인해도 메뉴가 저절로 다시 열리지 않는다", () => {
  render(<AccountMenuButton />);
  fireEvent.click(screen.getByTestId("account-menu-button"));
  expect(screen.getByRole("menu", { name: "계정 메뉴" })).toBeTruthy();

  act(() => {
    useAccountStore.setState({ status: { state: "signed_out" } });
  });
  expect(screen.queryByTestId("account-menu-button")).toBeNull();

  act(() => {
    useAccountStore.setState({ status: SIGNED_IN });
  });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-expanded")).toBe("false");
});
