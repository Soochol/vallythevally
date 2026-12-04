// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { AccountStatus } from "../../api/generated/AccountStatus";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useAccountStore } from "../../stores/account";
import { useUiStore } from "../../stores/ui";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { AccountMenuButton } from "./AccountMenuButton";

const SIGNED_IN: AccountStatus = {
  state: "signed_in",
  provider: "naver",
  accountId: "0123456789abcdef",
  signedInAt: 1,
  sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
};

beforeEach(() => {
  installDomShims();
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

test("이름을 입력하면 아바타 글자가 바로 바뀐다", () => {
  openMenu();
  expect(screen.getByTestId("account-menu-button").querySelector(".acct-avatar-text")).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "이름 정하기" }));
  act(() => {
    fireEvent.change(screen.getByRole("textbox", { name: "표시 이름(선택)" }), { target: { value: "수진" } });
  });
  expect(screen.getByTestId("account-menu-button").querySelector(".acct-avatar-text")?.textContent).toBe("수");
  expect(useUiStore.getState().prefs.profile.displayName).toBe("수진");
});

test("local_only는 톱니 단추이고 로그아웃이 없다", () => {
  useAccountStore.setState({ status: { state: "local_only" } });
  openMenu();
  expect(screen.getByTestId("account-menu-button").getAttribute("aria-label")).toBe("설정");
  expect(screen.queryByRole("menuitem", { name: "로그아웃" })).toBeNull();
});
