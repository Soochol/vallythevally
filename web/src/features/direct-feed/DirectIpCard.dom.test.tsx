// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { installDirectControls, type DirectControls } from "../../feed/direct/controls";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { FORBIDDEN_WORDS } from "../../vault-client/directFeedCopy";
import { DirectIpCard } from "./DirectIpCard";

const enabled = vi.hoisted(() => ({ value: true }));
vi.mock("../../feed/direct/config", () => ({ readDirectEnabled: () => enabled.value }));

resetDomAfterEach();

const state = () => useKeyPresenceStore.getState();
const seats = (running: boolean) => ({ type: "seats" as const, subscribe: [], release: [], overflow: [], pool: running ? { type: "running" as const } : { type: "ip_registration_needed" as const, sinceMs: 5 } });

const calls: string[] = [];
let ipAnswer: string | null = "203.0.113.7";
const controls: DirectControls = {
  takeover: () => undefined,
  keepOff: () => undefined,
  resume: () => undefined,
  retry: () => undefined,
  reconnect: () => void calls.push("reconnect"),
  checkIp: async () => {
    calls.push("checkIp");
    return ipAnswer;
  },
  clearKeys: async () => ({ ok: true }),
};

beforeEach(() => {
  enabled.value = true;
  calls.length = 0;
  ipAnswer = "203.0.113.7";
  installDirectControls(controls);
  state().setEngine("off");
  state().setEngine("ready");
});

test("풀이 IP 등록을 기다릴 때만 카드가 보이고, 문구에 증권사 이름·코드가 없다", () => {
  renderWithProviders(<DirectIpCard />);
  expect(screen.queryByTestId("direct-ip-card")).toBeNull();
  act(() => state().receiveEvent(seats(true)));
  expect(screen.queryByTestId("direct-ip-card")).toBeNull();
  act(() => state().receiveEvent(seats(false)));
  const text = screen.getByTestId("direct-ip-card").textContent ?? "";
  expect(text).toContain("이 PC에서는 직접 연결할 수 없습니다. 이 PC의 IP를 등록하면 모든 키에 적용됩니다");
  expect(text).toContain("다른 PC에서도 쓰려면 그 PC에서도 IP를 확인해 같은 목록에 더하세요");
  expect(text).toContain("외부 확인 서비스를 부릅니다");
  expect(text).not.toMatch(FORBIDDEN_WORDS);
});

test("IP 확인은 금고에 묻고 결과를 복사 칩으로 보인다", async () => {
  act(() => state().receiveEvent(seats(false)));
  renderWithProviders(<DirectIpCard />);
  fireEvent.click(screen.getByRole("button", { name: "IP 확인" }));
  await waitFor(() => expect(screen.getByText("203.0.113.7")).toBeTruthy());
  expect(calls).toEqual(["checkIp"]);
});

test("IP를 확인하지 못하면 중립 문구를 보인다", async () => {
  ipAnswer = null;
  act(() => state().receiveEvent(seats(false)));
  renderWithProviders(<DirectIpCard />);
  fireEvent.click(screen.getByRole("button", { name: "IP 확인" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("IP를 확인하지 못했습니다"));
});

test("다시 연결은 엔진에 reconnect를 한 번 보내고 카드는 풀이 돌아와야 사라진다", () => {
  act(() => state().receiveEvent(seats(false)));
  renderWithProviders(<DirectIpCard />);
  fireEvent.click(screen.getByRole("button", { name: "다시 연결" }));
  expect(calls).toEqual(["reconnect"]);
  expect(screen.getByTestId("direct-ip-card")).toBeTruthy();
  act(() => state().receiveEvent(seats(true)));
  expect(screen.queryByTestId("direct-ip-card")).toBeNull();
});

test("meta가 꺼져 있으면 카드를 그리지 않는다", () => {
  enabled.value = false;
  act(() => state().receiveEvent(seats(false)));
  renderWithProviders(<DirectIpCard />);
  expect(screen.queryByTestId("direct-ip-card")).toBeNull();
});
