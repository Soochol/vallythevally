// @vitest-environment happy-dom
import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { installDirectControls, type DirectControls } from "../../feed/direct/controls";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { ASKED_STORAGE, KeyOwnerDialog } from "./KeyOwnerDialog";
import { findPublicCopyViolations } from "../../lib/publicCopy";
import { FORBIDDEN_WORDS } from "../../vault-client/directFeedCopy";
import { OWNER_CHOICE_TEXTS } from "./keyOwnerCopy";

const enabled = vi.hoisted(() => ({ value: true }));
vi.mock("../../feed/direct/config", () => ({ readDirectEnabled: () => enabled.value }));

resetDomAfterEach();

const A = "A".repeat(43);
const B = "B".repeat(43);
const LIST = [{ id: A, broker: "kiwoom" as const, alias: "주계좌" }, { id: B, broker: "kiwoom" as const, alias: "보조" }];

const controls = () => {
  const calls: string[] = [];
  const value: DirectControls = {
    takeover: (id) => void calls.push(`takeover:${id}`),
    keepOff: (id) => void calls.push(`keepOff:${id}`),
    resume: () => undefined,
    retry: () => undefined,
    reconnect: () => undefined,
    checkIp: async () => null,
    clearKeys: async () => undefined,
  };
  installDirectControls(value);
  return calls;
};

const state = () => useKeyPresenceStore.getState();

beforeEach(() => {
  enabled.value = true;
  sessionStorage.clear();
  installDirectControls(null);
  state().setEngine("off");
  state().setEngine("ready");
  state().receiveKeys(LIST);
});

const dialog = () => screen.getByRole("alertdialog", { name: "이 키를 어디서 쓸까요" });
const choice = (name: string) => screen.getByRole("radio", { name });
const confirmWith = (name: string) => fireEvent.click(within(dialog()).getByRole("button", { name }));

test("키가 다른 곳에서 쓰이는 것으로 바뀐 순간 한 번만 묻고, 같은 계정이면 자리와 시각을 보인다", () => {
  controls();
  renderWithProviders(<KeyOwnerDialog />);
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();
  act(() => state().setOwner(A, "elsewhere", { place: "app", sinceMs: Date.parse("2026-12-06T10:05:00+09:00") }));
  const body = screen.getByTestId("key-owner-dialog").textContent ?? "";
  expect(body).toContain("이 키를 다른 곳에서 쓰고 있습니다(앱, 12월 6일 10:05 부터)");
  expect(body).toContain("주계좌");
  expect(body).not.toMatch(FORBIDDEN_WORDS);
  fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();
  act(() => state().setOwner(A, "pending"));
  act(() => state().setOwner(A, "elsewhere", { place: "app" }));
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();
  expect(JSON.parse(sessionStorage.getItem(ASKED_STORAGE)!)).toEqual([A]);
});

test("세 선택과 각각의 결과를 보이고, 열었을 때 초점은 고른 선택(처음은 가져오기)에 있다", () => {
  controls();
  renderWithProviders(<KeyOwnerDialog />);
  act(() => state().setOwner(A, "elsewhere", { place: "web" }));
  const group = within(dialog()).getByRole("radiogroup", { name: "키를 쓸 곳" });
  const names = within(group).getAllByRole("radio").map((radio) => radio.querySelector("b")?.textContent);
  expect(names).toEqual(["여기로 가져오기", "지금은 그대로 두기", "이 기기에서는 쓰지 않기"]);
  expect(group.textContent).toContain("설정에서 다시 켤 때까지");
  expect(choice("여기로 가져오기").getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(choice("여기로 가져오기"));
  expect(within(dialog()).getByRole("button", { name: "여기로 가져오기" }).className).toContain("btn-primary");
});

test("화살표로 고르면 아래 단추 이름이 따라 바뀌고 초점도 함께 옮겨진다", () => {
  controls();
  renderWithProviders(<KeyOwnerDialog />);
  act(() => state().setOwner(A, "elsewhere", { place: "web" }));
  fireEvent.keyDown(choice("여기로 가져오기"), { key: "ArrowDown" });
  expect(choice("지금은 그대로 두기").getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(choice("지금은 그대로 두기"));
  expect(within(dialog()).getByRole("button", { name: "지금은 그대로 두기" }).className).toContain("btn-primary");
  fireEvent.click(choice("이 기기에서는 쓰지 않기"));
  expect(within(dialog()).getByRole("button", { name: "이 기기에서는 쓰지 않기" })).toBeTruthy();
});

test("여기로 가져오기를 고른 채 누르면 takeover를 부르고 닫는다", () => {
  const calls = controls();
  renderWithProviders(<KeyOwnerDialog />);
  act(() => state().setOwner(A, "elsewhere", { place: "web" }));
  confirmWith("여기로 가져오기");
  expect(calls).toEqual([`takeover:${A}`]);
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();
});

test("다른 곳에서 가져간 키도 같은 선택을 묻고, 지금은 그대로 두기는 아무것도 부르지 않는다", () => {
  const calls = controls();
  renderWithProviders(<KeyOwnerDialog />);
  act(() => state().setOwner(B, "taken_over"));
  expect(screen.getByTestId("key-owner-dialog").textContent).toContain("다른 곳에서 이 키를 가져가 이 기기에서는 쓰지 않습니다");
  expect(choice("여기로 가져오기").getAttribute("aria-checked")).toBe("true");
  fireEvent.click(choice("지금은 그대로 두기"));
  confirmWith("지금은 그대로 두기");
  expect(calls).toEqual([]);
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();
});

test("이 기기에서는 쓰지 않기를 고른 채 누르면 keepOff를 부르고 닫는다", () => {
  const calls = controls();
  renderWithProviders(<KeyOwnerDialog />);
  act(() => state().setOwner(A, "elsewhere", { place: "app" }));
  fireEvent.click(choice("이 기기에서는 쓰지 않기"));
  confirmWith("이 기기에서는 쓰지 않기");
  expect(calls).toEqual([`keepOff:${A}`]);
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();
});

test("키가 둘이면 다음 키는 다시 가져오기를 고른 채, 그 선택에 초점을 두고 묻는다", () => {
  controls();
  renderWithProviders(<KeyOwnerDialog />);
  act(() => {
    state().setOwner(A, "elsewhere", { place: "web" });
    state().setOwner(B, "elsewhere", { place: "app" });
  });
  fireEvent.click(choice("이 기기에서는 쓰지 않기"));
  confirmWith("이 기기에서는 쓰지 않기");
  expect(screen.getByTestId("key-owner-dialog").textContent).toContain("보조");
  expect(choice("여기로 가져오기").getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(choice("여기로 가져오기"));
});

test("Esc는 지금은 그대로 두기와 같아 아무것도 부르지 않고 닫는다", () => {
  const calls = controls();
  renderWithProviders(<KeyOwnerDialog />);
  act(() => state().setOwner(A, "elsewhere", { place: "web" }));
  fireEvent.click(choice("이 기기에서는 쓰지 않기"));
  fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(calls).toEqual([]);
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();
});

test("키 소유 창의 새 문구에도 금지 낱말이 없다", () => {
  expect(findPublicCopyViolations([["키 소유 창", OWNER_CHOICE_TEXTS]])).toEqual([]);
});

test("다른 계정이면 자리를 보이지 않고, 닫기는 아무것도 부르지 않는다", () => {
  const calls = controls();
  renderWithProviders(<KeyOwnerDialog />);
  act(() => state().setOwner(A, "elsewhere"));
  expect(screen.getByTestId("key-owner-dialog").textContent).toContain("이 키를 다른 곳에서 쓰고 있습니다");
  expect(screen.getByTestId("key-owner-dialog").textContent).not.toContain("(");
  fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(calls).toEqual([]);
});

test("meta가 꺼져 있으면 아무것도 그리지 않는다", () => {
  enabled.value = false;
  controls();
  renderWithProviders(<KeyOwnerDialog />);
  act(() => state().setOwner(A, "elsewhere"));
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();
});
