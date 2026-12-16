// @vitest-environment happy-dom
import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { FORBIDDEN_WORDS } from "../../vault-client/directFeedCopy";
import { DirectSeatChip } from "./DirectSeatChip";

const enabled = vi.hoisted(() => ({ value: true }));
vi.mock("../../feed/direct/config", () => ({ readDirectEnabled: () => enabled.value }));

resetDomAfterEach();

const A = "A".repeat(43);
const B = "B".repeat(43);
const state = () => useKeyPresenceStore.getState();
const seats = (subscribe: [string, string][], overflow: string[] = [], running = true) => ({ type: "seats" as const, subscribe, release: [], overflow, pool: running ? { type: "running" as const } : { type: "ip_registration_needed" as const, sinceMs: 5 } });

function ready(...ids: string[]) {
  state().setEngine("off");
  state().setEngine("ready");
  state().receiveKeys(ids.map((id) => ({ id, broker: "kiwoom" as const, alias: id.slice(0, 2) })));
  for (const id of ids) {
    state().receiveEvent({ type: "key", key: id, view: { type: "ready" } });
    state().setOwner(id, "owned");
  }
}

beforeEach(() => {
  enabled.value = true;
  state().setEngine("off");
});

test("직결을 쓸 수 있으면 계좌 수와 198×N을 칩에 보이고, 누르면 자리 사용 수를 보인다", () => {
  ready(A, B);
  act(() => state().receiveEvent(seats([["005930", A], ["000660", B]])));
  renderWithProviders(<DirectSeatChip />);
  expect(screen.getByTestId("direct-seat-chip").textContent).toBe("실시간 · 계좌 2개 · 198×2");
  expect(screen.queryByTestId("direct-seat-warning")).toBeNull();
  fireEvent.click(screen.getByTestId("direct-seat-chip"));
  expect(screen.getByTestId("direct-seat-usage").textContent).toBe("자리 2 / 396");
  expect(screen.queryByTestId("direct-seat-overflow")).toBeNull();
  expect(screen.getByTestId("direct-seat-popover").textContent).toContain("실시간 종목을 늘리려면 계좌를 더하고 그 계좌의 키를 등록하세요");
});

test("넘친 종목이 있으면 경고 점과 넘침 안내를 보인다", () => {
  ready(A);
  act(() => state().receiveEvent(seats([["005930", A]], ["000660", "035420", "068270"])));
  renderWithProviders(<DirectSeatChip />);
  expect(screen.getByTestId("direct-seat-warning")).toBeTruthy();
  fireEvent.click(screen.getByTestId("direct-seat-chip"));
  expect(screen.getByTestId("direct-seat-overflow").textContent).toBe("실시간은 198종목까지입니다. 같은 증권사 키를 더하면 늘어납니다");
  expect(screen.getByTestId("direct-seat-usage").textContent).toBe("자리 1 / 198 · 넘친 종목 3");
  expect(screen.getByTestId("direct-seat-popover").textContent).not.toMatch(FORBIDDEN_WORDS);
});

test("IP 등록이 필요하면 칩 대신 안내 칩이 뜨고 누르면 시스템 설정을 연다", () => {
  ready(A);
  act(() => state().receiveEvent(seats([], [], false)));
  renderWithProviders(<DirectSeatChip />);
  expect(screen.queryByTestId("direct-seat-chip")).toBeNull();
  const chip = screen.getByTestId("direct-ip-chip");
  expect(chip.textContent).toBe("이 PC에서는 직접 연결할 수 없습니다");
  fireEvent.click(chip);
  expect(useSelectionStore.getState().dialog).toEqual({ kind: "system-settings", place: { at: "detail", detail: { kind: "ip" } } });
});

test("직결을 쓸 수 없거나 meta가 꺼져 있으면 아무것도 그리지 않는다", () => {
  renderWithProviders(<DirectSeatChip />);
  expect(screen.queryByTestId("direct-seat-chip")).toBeNull();
  ready(A);
  act(() => state().receiveEvent(seats([])));
  enabled.value = false;
  const { container } = renderWithProviders(<DirectSeatChip />);
  expect(container.textContent).toBe("");
});

test("데스크톱에서 한투 키만 ready이면 칩을 그리지 않고, 키움 1개와 한투 1개이면 198×1만 보인다", () => {
  const prevTauri = (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true, writable: true });
  try {
    state().setEngine("ready");
    state().receiveKeys([{ id: A, broker: "kis", alias: "한투" }]);
    state().receiveEvent({ type: "key", key: A, view: { type: "ready" } });
    state().setOwner(A, "owned");
    const kisOnly = renderWithProviders(<DirectSeatChip />);
    expect(screen.queryByTestId("direct-seat-chip")).toBeNull();
    kisOnly.unmount();

    state().receiveKeys([
      { id: A, broker: "kis", alias: "한투" },
      { id: B, broker: "kiwoom", alias: "키움" },
    ]);
    state().receiveEvent({ type: "key", key: B, view: { type: "ready" } });
    state().setOwner(B, "owned");
    act(() => state().receiveEvent(seats([["005930", B]])));
    renderWithProviders(<DirectSeatChip />);
    expect(screen.getByTestId("direct-seat-chip").textContent).toBe("실시간 · 계좌 1개 · 198×1");
    fireEvent.click(screen.getByTestId("direct-seat-chip"));
    expect(screen.getByTestId("direct-seat-usage").textContent).toBe("자리 1 / 198");
  } finally {
    if (prevTauri === undefined) Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    else Object.defineProperty(window, "__TAURI_INTERNALS__", { value: prevTauri, configurable: true, writable: true });
  }
});
