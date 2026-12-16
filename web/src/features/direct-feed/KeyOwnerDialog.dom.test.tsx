// @vitest-environment happy-dom
import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { installDirectControls, type DirectControls } from "../../feed/direct/controls";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { ASKED_STORAGE, KeyOwnerDialog } from "./KeyOwnerDialog";
import { FORBIDDEN_WORDS } from "../../vault-client/directFeedCopy";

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
    clearKeys: async () => ({ ok: true }),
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

test("키가 다른 곳에서 쓰이는 것으로 바뀐 순간 한 번만 묻고, 같은 계정이면 자리와 시각을 보인다", () => {
  controls();
  renderWithProviders(<KeyOwnerDialog />);
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();
  act(() => state().setOwner(A, "elsewhere", { place: "app", sinceMs: Date.parse("2026-12-06T10:05:00+09:00") }));
  const body = screen.getByTestId("key-owner-dialog").textContent ?? "";
  expect(body).toContain("이 키를 다른 곳에서 쓰고 있습니다(앱, 12월 6일 10:05 부터)");
  expect(body).toContain("주계좌");
  expect(body).not.toMatch(FORBIDDEN_WORDS);
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();
  act(() => state().setOwner(A, "pending"));
  act(() => state().setOwner(A, "elsewhere", { place: "app" }));
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();
  expect(JSON.parse(sessionStorage.getItem(ASKED_STORAGE)!)).toEqual([A]);
});

test("여기로 가져오기는 takeover를, 이 기기는 쓰지 않기는 keepOff를 부르고 닫는다", () => {
  const calls = controls();
  renderWithProviders(<KeyOwnerDialog />);
  act(() => state().setOwner(A, "elsewhere", { place: "web" }));
  fireEvent.click(screen.getByRole("button", { name: "여기로 가져오기" }));
  expect(calls).toEqual([`takeover:${A}`]);
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();
  act(() => state().setOwner(B, "taken_over"));
  expect(screen.getByTestId("key-owner-dialog").textContent).toContain("다른 곳에서 이 키를 가져가 이 기기에서는 쓰지 않습니다");
  fireEvent.click(screen.getByRole("button", { name: "이 기기는 이 키 쓰지 않기" }));
  expect(calls).toEqual([`takeover:${A}`, `keepOff:${B}`]);
});

test("다른 계정이면 자리를 보이지 않고, 닫기는 아무것도 부르지 않는다", () => {
  const calls = controls();
  renderWithProviders(<KeyOwnerDialog />);
  act(() => state().setOwner(A, "elsewhere"));
  expect(screen.getByTestId("key-owner-dialog").textContent).toContain("이 키를 다른 곳에서 쓰고 있습니다");
  expect(screen.getByTestId("key-owner-dialog").textContent).not.toContain("(");
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(calls).toEqual([]);
});

test("meta가 꺼져 있으면 아무것도 그리지 않는다", () => {
  enabled.value = false;
  controls();
  renderWithProviders(<KeyOwnerDialog />);
  act(() => state().setOwner(A, "elsewhere"));
  expect(screen.queryByTestId("key-owner-dialog")).toBeNull();
});
