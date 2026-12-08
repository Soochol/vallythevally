// @vitest-environment happy-dom
import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { AccountStatus } from "../api/generated/AccountStatus";
import { installDirectControls } from "../feed/direct/controls";
import { useAccountStore } from "../stores/account";
import { useKeyPresenceStore } from "../stores/keyPresence";
import { renderWithProviders, stubFetch } from "../test/domHarness";
import { resetDomAfterEach } from "../test/domSetup";
import type { VaultReply } from "../vault/protocol";
import { KeyConnectPanel, VAULT_READY_TIMEOUT_MS } from "./KeyConnectPanel";

resetDomAfterEach();

const VAULT_ORIGIN = "https://vault.tikk.test";
const signedIn: AccountStatus = {
  state: "signed_in",
  provider: "google",
  accountId: "acct-1",
  signedInAt: 1,
  sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
};

beforeEach(() => {
  localStorage.clear();
  useAccountStore.setState({ status: signedIn, pushes: 0 });
  stubFetch((call) => {
    if (call.pathname === "/v1/session") return { body: { provider: "google", createdAt: 1, account: "acct-1" } };
    if (call.pathname === "/v1/accumulate/lease") return { status: 404, body: { code: "not_found" } };
    return undefined;
  });
});

function deliver(source: unknown, reply: VaultReply) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: VAULT_ORIGIN, source: source as Window, data: reply }));
  });
}

test("KeyConnectPanel은 mode=manage iframe을 유지한 채 키·프롬프트 상태에 따라 높이와 마법사 버튼을 전환한다", () => {
  const { client } = renderWithProviders(<KeyConnectPanel vault={{ url: `${VAULT_ORIGIN}/vault.html`, origin: VAULT_ORIGIN }} />);
  const wrap = screen.getByTestId("vault-frame-wrap");
  const iframe = screen.getByTitle("증권사 키 금고") as HTMLIFrameElement;
  const fakeWindow = { postMessage: () => {} };
  Object.defineProperty(iframe, "contentWindow", { configurable: true, value: fakeWindow });

  expect(iframe.getAttribute("src")).toBe(`${VAULT_ORIGIN}/vault.html?mode=manage`);
  expect(iframe.getAttribute("allow")).toBe("clipboard-read");
  expect(wrap.className).toContain("h-0");
  expect(wrap.className).toContain("overflow-hidden");
  expect(wrap.className.split(/\s+/)).not.toContain("hidden");
  expect(iframe.className.split(/\s+/)).not.toContain("hidden");
  expect(iframe.getAttribute("tabindex")).toBe("-1");
  expect(getComputedStyle(iframe).display).not.toBe("none");
  expect(screen.getByRole("button", { name: "키 등록 마법사 열기" })).toBeTruthy();

  deliver(fakeWindow, { type: "ready", status: { keys: 0, brokers: [], connected: false } });
  expect(wrap.className).toContain("h-0");

  deliver(fakeWindow, { type: "prompt", open: true });
  expect(wrap.className).toBe("");
  expect(iframe.className).toContain("h-80");
  expect(iframe.getAttribute("tabindex")).toBeNull();

  deliver(fakeWindow, { type: "prompt", open: false });
  expect(wrap.className).toContain("h-0");
  expect(iframe.getAttribute("tabindex")).toBe("-1");

  deliver(fakeWindow, { type: "changed", reason: "key_saved", status: { keys: 1, brokers: ["kiwoom"], connected: false } });
  expect(wrap.className).toBe("");
  expect(iframe.className).toContain("h-40");
  expect(iframe.getAttribute("tabindex")).toBeNull();
  expect(screen.getByRole("button", { name: "키 추가 · 마법사 열기" })).toBeTruthy();

  deliver(fakeWindow, { type: "prompt", open: true });
  expect(wrap.className).toBe("");
  expect(iframe.className).toContain("h-96");

  deliver(fakeWindow, { type: "prompt", open: false });
  deliver(fakeWindow, { type: "changed", reason: "key_removed", status: { keys: 0, brokers: [], connected: false } });
  expect(wrap.className).toContain("h-0");
  expect(iframe.getAttribute("tabindex")).toBe("-1");
  expect(screen.getByRole("button", { name: "키 등록 마법사 열기" })).toBeTruthy();

  client.clear();
});

function renderPanel() {
  const view = renderWithProviders(<KeyConnectPanel vault={{ url: `${VAULT_ORIGIN}/vault.html`, origin: VAULT_ORIGIN }} />);
  const iframe = screen.getByTitle("증권사 키 금고") as HTMLIFrameElement;
  const fakeWindow: { postMessage: (message?: unknown) => void } = { postMessage: () => undefined };
  Object.defineProperty(iframe, "contentWindow", { configurable: true, value: fakeWindow });
  return { ...view, fakeWindow };
}

test("금고가 unavailable을 보내면 iframe을 펼치고 오류 문구를 보인다", () => {
  const { client, fakeWindow } = renderPanel();
  expect(screen.getByTestId("key-connect-status").textContent).toBe("금고를 여는 중");

  deliver(fakeWindow, { type: "unavailable" });

  expect(screen.getByTestId("vault-frame-wrap").className).toBe("");
  expect(screen.getByRole("alert").textContent).toContain("금고를 열지 못했습니다");
  expect(screen.getByTestId("key-connect-status").textContent).toBe("금고를 열지 못했습니다");
  client.clear();
});

test("ready가 끝내 오지 않으면 시간 제한 뒤 오류 문구를 보이고, 늦은 ready는 오류를 거둔다", () => {
  vi.useFakeTimers();
  try {
    const { client, fakeWindow } = renderPanel();
    expect(screen.queryByRole("alert")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(VAULT_READY_TIMEOUT_MS + 1);
    });
    expect(screen.getByRole("alert").textContent).toContain("금고를 열지 못했습니다");
    expect(screen.getByTestId("vault-frame-wrap").className).toBe("");

    deliver(fakeWindow, { type: "ready", status: { keys: 0, brokers: [], connected: false } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("vault-frame-wrap").className).toContain("h-0");
    client.clear();
  } finally {
    vi.useRealTimers();
  }
});

test("직결 모드에서 KeyConnectPanel은 게이트웨이에 연결 단추와 gw 입장권 호출 없이 엔진 상태를 보이고 다시 연결은 컨트롤을 부른다", () => {
  const direct = document.createElement("meta");
  direct.name = "tikk-direct";
  direct.content = "on";
  document.head.append(direct);
  const reconnect = vi.fn();
  installDirectControls({ reconnect, takeover: vi.fn(), retry: vi.fn(), keepOff: vi.fn(), resume: vi.fn(), checkIp: async () => null });
  const keyId = "C".repeat(43);
  useKeyPresenceStore.getState().setEngine("off");
  const api = stubFetch((call) => {
    if (call.pathname === "/v1/session") return { body: { provider: "google", createdAt: 1, account: "acct-1" } };
    return undefined;
  });
  try {
    const { client, fakeWindow } = renderPanel();
    const sent: unknown[] = [];
    fakeWindow.postMessage = (message: unknown) => sent.push(message);
    deliver(fakeWindow, { type: "ready", status: { keys: 1, brokers: ["kiwoom"], connected: false } });

    expect(screen.queryByRole("button", { name: "주문 서버에 연결" })).toBeNull();
    expect(document.body.textContent).not.toContain("게이트웨이");

    act(() => {
      useKeyPresenceStore.getState().setEngine("ready");
      useKeyPresenceStore.getState().receiveKeys([{ id: keyId, broker: "kiwoom", alias: "주계좌", disabled: false }]);
      useKeyPresenceStore.getState().receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "ip_registration_needed", sinceMs: 1 } });
    });
    expect(screen.getByTestId("key-connect-status").textContent).toBe("이 PC의 IP 등록 필요");
    fireEvent.click(screen.getByRole("button", { name: "다시 연결" }));
    expect(reconnect).toHaveBeenCalledTimes(1);

    act(() => {
      useKeyPresenceStore.getState().receiveEvent({ type: "seats", subscribe: [], release: [], overflow: [], pool: { type: "running" } });
      useKeyPresenceStore.getState().setOwner(keyId, "owned");
      useKeyPresenceStore.getState().receiveEvent({ type: "key", key: keyId, view: { type: "ready" } });
    });
    expect(screen.getByTestId("key-connect-status").textContent).toBe("연결됨");
    expect(sent.filter((message) => (message as { type?: string }).type === "connect")).toEqual([]);
    expect(api.callsTo("POST", "/v1/tickets")).toHaveLength(0);
    client.clear();
  } finally {
    installDirectControls(null);
    useKeyPresenceStore.getState().setEngine("off");
    direct.remove();
  }
});

function withDirectMeta(run: () => void) {
  const direct = document.createElement("meta");
  direct.name = "tikk-direct";
  direct.content = "on";
  document.head.append(direct);
  try {
    run();
  } finally {
    useKeyPresenceStore.getState().setEngine("off");
    direct.remove();
  }
}

test("직결 모드에서 한투 키만 저장돼 있으면 연결 확인 중에 머물지 않고 앱에서 주문한다고 보인다", () => {
  withDirectMeta(() => {
    const { client, fakeWindow } = renderPanel();
    deliver(fakeWindow, { type: "ready", status: { keys: 1, brokers: [], connected: false } });
    act(() => {
      useKeyPresenceStore.getState().setEngine("ready");
      useKeyPresenceStore.getState().receiveKeys([], [{ broker: "kis", brokerAccount: "12345678-01", alias: "한투" }]);
    });
    expect(screen.getByTestId("key-connect-status").textContent).toBe("저장됨 · 데스크톱 앱에서 주문");
    client.clear();
  });
});

test("직결 모드에서 키움 키가 모두 비활성이면 연결 확인 중에 머물지 않는다", () => {
  withDirectMeta(() => {
    const { client, fakeWindow } = renderPanel();
    deliver(fakeWindow, { type: "ready", status: { keys: 1, brokers: [], connected: false } });
    act(() => {
      useKeyPresenceStore.getState().setEngine("ready");
      useKeyPresenceStore.getState().receiveKeys([{ id: "L".repeat(43), broker: "kiwoom", alias: "주계좌", disabled: true }]);
    });
    expect(screen.getByTestId("key-connect-status").textContent).toBe("사용 중지됨");
    client.clear();
  });
});

test("직결 모드에서 키움 키는 꺼져 있고 한투 키가 있으면 앱에서 주문한다고 보인다", () => {
  withDirectMeta(() => {
    const { client, fakeWindow } = renderPanel();
    deliver(fakeWindow, { type: "ready", status: { keys: 2, brokers: [], connected: false } });
    act(() => {
      useKeyPresenceStore.getState().setEngine("ready");
      useKeyPresenceStore.getState().receiveKeys([{ id: "L".repeat(43), broker: "kiwoom", alias: "주계좌", disabled: true }], [{ broker: "kis", brokerAccount: null, alias: "한투" }]);
    });
    expect(screen.getByTestId("key-connect-status").textContent).toBe("저장됨 · 데스크톱 앱에서 주문");
    client.clear();
  });
});

test("직결 모드의 마법사 안내에는 게이트웨이 시절의 출구 IP와 서버 저장 문구가 없다", () => {
  withDirectMeta(() => {
    const { client, fakeWindow } = renderPanel();
    expect(screen.getByTestId("public-wizard-callout").textContent).not.toContain("출구");
    deliver(fakeWindow, { type: "ready", status: { keys: 1, brokers: [], connected: false } });
    const callout = screen.getByTestId("public-wizard-callout").textContent ?? "";
    expect(callout).not.toContain("출구");
    expect(callout).not.toContain("서버 저장");
    client.clear();
  });
});
