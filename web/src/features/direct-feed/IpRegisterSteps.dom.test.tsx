// @vitest-environment happy-dom
import { fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { installDirectControls, type DirectControls } from "../../feed/direct/controls";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { useCheckedIp } from "./checkedIp";
import { IpRegisterSteps } from "./IpRegisterSteps";

resetDomAfterEach();

const KIWOOM_ID = "K".repeat(43);
const TOSS_ID = "T".repeat(43);
const state = () => useKeyPresenceStore.getState();

const controls: DirectControls = {
  takeover: () => undefined,
  keepOff: () => undefined,
  resume: () => undefined,
  retry: () => undefined,
  reconnect: () => undefined,
  checkIp: async () => "203.0.113.7",
  clearKeys: async () => undefined,
};

const hadTauri = () => "__TAURI_INTERNALS__" in window;
let prevTauri: unknown;
let existed = false;

beforeEach(() => {
  existed = hadTauri();
  prevTauri = window.__TAURI_INTERNALS__;
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true, writable: true });
  installDirectControls(controls);
  useCheckedIp.getState().setIp(null);
  state().setEngine("off");
  state().setEngine("ready");
  state().receiveKeys([
    { id: KIWOOM_ID, broker: "kiwoom", alias: "주계좌" },
    { id: TOSS_ID, broker: "toss", alias: "토스 1" },
  ]);
  state().receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "ip_registration_needed", sinceMs: 5 } });
});

afterEach(() => {
  if (existed) Object.defineProperty(window, "__TAURI_INTERNALS__", { value: prevTauri, configurable: true, writable: true });
  else Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
});

test("위 막대 IP 경고 판은 키움과 토스 키가 함께 있어도 IP를 거절한 키움 포털 단추만 보인다", async () => {
  const { container } = renderWithProviders(<IpRegisterSteps />);
  const view = within(container);

  const disabledButtons = view.getAllByRole("button").filter((button) => button.hasAttribute("disabled"));
  expect(disabledButtons.map((button) => button.textContent)).toEqual(["키움 등록하러 가기 ↗"]);

  fireEvent.click(view.getByRole("button", { name: "IP 확인" }));
  await waitFor(() => expect(view.getAllByRole("link")).toHaveLength(1));

  const links = view.getAllByRole("link");
  expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
    ["키움 등록하러 가기 ↗", BROKER_GUIDE.kiwoom.portalUrl],
  ]);
});
