// @vitest-environment happy-dom
import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { installDirectControls, type DirectControls } from "../../feed/direct/controls";
import { lightMode } from "../../feed/direct/lightMode";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { FORBIDDEN_WORDS } from "./copy";
import { DirectKeysPanel } from "./DirectKeysPanel";

const enabled = vi.hoisted(() => ({ value: true }));
vi.mock("../../feed/direct/config", () => ({ readDirectEnabled: () => enabled.value }));

resetDomAfterEach();

const A = "A".repeat(43);
const B = "B".repeat(43);
const C = "C".repeat(43);
const D = "D".repeat(43);
const E = "E".repeat(43);
const state = () => useKeyPresenceStore.getState();

const calls: string[] = [];
const controls: DirectControls = {
  takeover: (id) => void calls.push(`takeover:${id}`),
  keepOff: (id) => void calls.push(`keepOff:${id}`),
  resume: (id) => void calls.push(`resume:${id}`),
  retry: (id) => void calls.push(`retry:${id}`),
  reconnect: () => void calls.push("reconnect"),
  checkIp: async () => null,
};

function seed() {
  state().setEngine("off");
  state().setEngine("ready");
  state().receiveKeys([
    { id: A, broker: "kiwoom", alias: "주계좌" },
    { id: B, broker: "kiwoom", alias: "받는중" },
    { id: C, broker: "kiwoom", alias: "다른곳" },
    { id: D, broker: "kiwoom", alias: "재연결" },
    { id: E, broker: "kiwoom", alias: "끔", disabled: true },
  ]);
  state().receiveEvent({ type: "key", key: A, view: { type: "ready" } });
  state().receiveEvent({ type: "key", key: B, view: { type: "issuing" } });
  state().receiveEvent({ type: "key", key: C, view: { type: "blocked", reason: "in_use_elsewhere", sinceMs: 5 } });
  state().receiveEvent({ type: "key", key: D, view: { type: "blocked", reason: "token_rejected", sinceMs: 5 } });
  state().receiveEvent({ type: "key", key: E, view: { type: "disabled" } });
  state().setOwner(A, "owned");
  state().setOwner(B, "owned");
  state().setOwner(C, "elsewhere", { place: "app" });
  state().setOwner(D, "owned");
}

beforeEach(() => {
  enabled.value = true;
  calls.length = 0;
  installDirectControls(controls);
  lightMode.set(false);
  seed();
});

const rowOf = (alias: string) => screen.getByText(alias).closest("[data-testid='direct-key-row']") as HTMLElement;

test("키마다 상태 줄이 보이고, 머리 줄은 주인이고 쓰지 않기가 아닌 키 수로 198을 곱한다", () => {
  renderWithProviders(<DirectKeysPanel />);
  expect(within(rowOf("주계좌")).getByTestId("direct-key-state").textContent).toBe("쓰는 중");
  expect(within(rowOf("받는중")).getByTestId("direct-key-state").textContent).toBe("토큰 받는 중");
  expect(within(rowOf("다른곳")).getByTestId("direct-key-state").textContent).toBe("다른 곳에서 쓰는 중");
  expect(within(rowOf("재연결")).getByTestId("direct-key-state").textContent).toBe("다시 연결 필요");
  expect(within(rowOf("끔")).getByTestId("direct-key-state").textContent).toBe("이 기기에서 쓰지 않음");
  expect(screen.getByTestId("direct-keys-head").textContent).toBe("계좌 3개 · 실시간 198×3");
  expect(screen.getByTestId("direct-keys").textContent).toContain("실시간 종목을 늘리려면 계좌를 더하고 그 계좌의 키를 등록하세요");
});

test("스위치를 켜면 쓰지 않기, 끄면 다시 쓰기 명령을 부른다", () => {
  renderWithProviders(<DirectKeysPanel />);
  fireEvent.click(within(rowOf("주계좌")).getByRole("switch"));
  fireEvent.click(within(rowOf("끔")).getByRole("switch"));
  expect(calls).toEqual([`keepOff:${A}`, `resume:${E}`]);
});

test("다시 연결 필요인 키에만 다시 연결 단추가 있고, 누르면 retry_key 길로 간다", () => {
  renderWithProviders(<DirectKeysPanel />);
  expect(within(rowOf("주계좌")).queryByRole("button", { name: "다시 연결" })).toBeNull();
  fireEvent.click(within(rowOf("재연결")).getByRole("button", { name: "다시 연결" }));
  expect(calls).toEqual([`retry:${D}`]);
});

test("가벼운 모드 스위치는 기본 꺼짐이고 켜면 기기 설정이 바뀐다", () => {
  renderWithProviders(<DirectKeysPanel />);
  const light = screen.getByTestId("direct-light-mode-switch");
  expect(light.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(light);
  expect(lightMode.on()).toBe(true);
  expect(light.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByTestId("direct-light-mode").textContent).toContain("중계 실시간에는 종목 수 제한이 있습니다");
});

test("meta가 꺼져 있거나 키가 없으면 아무것도 그리지 않고, 증권사 표시 줄 말고는 낱말 규칙을 지킨다", () => {
  const { container, unmount } = renderWithProviders(<DirectKeysPanel />);
  const texts = [...container.querySelectorAll("*")].filter((node) => node.children.length === 0 && !node.closest("[data-testid='direct-key-row']")).map((node) => node.textContent ?? "");
  for (const text of texts) expect(text).not.toMatch(FORBIDDEN_WORDS);
  unmount();
  enabled.value = false;
  expect(renderWithProviders(<DirectKeysPanel />).container.textContent).toBe("");
  enabled.value = true;
  act(() => state().receiveKeys([]));
  expect(renderWithProviders(<DirectKeysPanel />).container.textContent).toBe("");
});
