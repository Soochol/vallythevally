// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { VaultBlob } from "../api/generated/contract/VaultBlob";
import type { VaultBlobView } from "../api/generated/contract/VaultBlobView";
import { readWizardProgress, writeWizardProgress } from "../vault-client/keyFlow";
import { useWizardOpening, useWizardStore } from "../stores/setupWizardOpen";
import * as ticketModule from "../feed/ticket";
import { useAccountStore } from "../stores/account";
import { useKeyPresenceStore } from "../stores/keyPresence";
import { installDirectControls } from "../feed/direct/controls";
import { useSelectionStore } from "../stores/selection";
import { renderWithProviders, stubFetch } from "../test/domHarness";
import { resetDomAfterEach } from "../test/domSetup";
import type { VaultReply } from "../vault/protocol";
import { SyncResetDialog } from "../vault-client/SyncResetDialog";
import { VAULT_READY_TIMEOUT_MS, VAULT_UNAVAILABLE_TEXT } from "../vault-client/vaultFrame";
import { PublicSetupWizard } from "./PublicSetupWizard";
import { PublicSystemSettings } from "./PublicSystemSettings";
import { useServerModeStore } from "../api/serverMode";

const VAULT_ORIGIN = "https://vault.tikk.test";

const SAMPLE_BLOB = (version: number): VaultBlob => ({
  format: 1,
  version,
  kdf: { kind: "pbkdf2_sha256", iterations: 600_000 },
  salt: "c2FsdA",
  iv: "aXY",
  ciphertext: "Y2lwaGVy",
});

const SAMPLE_VIEW = (version: number): VaultBlobView => ({
  blob: SAMPLE_BLOB(version),
  updatedAtMs: 1_762_650_000_000,
});

function installVaultMetas() {
  const vaultMeta = document.createElement("meta");
  vaultMeta.name = "tikk-vault";
  vaultMeta.content = `${VAULT_ORIGIN}/vault.html`;
  const directMeta = document.createElement("meta");
  directMeta.name = "tikk-direct";
  directMeta.content = "on";
  document.head.append(vaultMeta, directMeta);
  return () => {
    vaultMeta.remove();
    directMeta.remove();
  };
}

function attachFakeVault(iframe: HTMLIFrameElement) {
  const sent: Array<{ type: string; id: number; [key: string]: unknown }> = [];
  const fakeWindow = {
    postMessage(message: unknown) {
      sent.push(message as { type: string; id: number });
    },
  };
  Object.defineProperty(iframe, "contentWindow", { configurable: true, value: fakeWindow });
  const deliver = (reply: VaultReply) => {
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { origin: VAULT_ORIGIN, source: fakeWindow as unknown as Window, data: reply }));
    });
  };
  return { sent, deliver };
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.spyOn(ticketModule, "browserDeviceSigner").mockReturnValue({
    publicKey: async () => new Uint8Array(65).fill(1),
    sign: async () => new Uint8Array(64).fill(2),
  });
  useServerModeStore.setState({ kind: "public" });
  useSelectionStore.setState({ dialog: null, toasts: [], toast: null });
  useWizardStore.getState().show();
  useAccountStore.setState({
    status: {
      state: "signed_in",
      provider: "google",
      accountId: "user-pub-1",
      signedInAt: 1_762_650_000,
      sync: { state: "running", lastSuccessAt: 1_762_650_000, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

resetDomAfterEach();

test("token_rejected 뒤 키를 다시 저장하고 ready 상태가 되면 회복 카드가 사라지고 완료할 수 있다", async () => {
  const cleanupMetas = installVaultMetas();
  const keyId = "A".repeat(43);
  useKeyPresenceStore.getState().setEngine("off");
  try {
    stubFetch(({ pathname }) => {
      if (pathname === "/v1/vault-blob") return { status: 404, body: { code: "not_found" } };
      return { body: {} };
    });

    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });

    fireEvent.click(await screen.findByRole("button", { name: /^키움증권/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByRole("group", { name: "이 PC에서 직접 연결하는 IP" })).toBeTruthy();
    fireEvent.click(screen.getByLabelText("포털에 이 IP를 등록했습니다"));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    vault.deliver({ type: "changed", reason: "key_saved", status: { keys: 1, brokers: ["kiwoom"], connected: false } });
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    act(() => {
      useKeyPresenceStore.getState().setEngine("ready");
      useKeyPresenceStore.getState().receiveKeys([{ id: keyId, broker: "kiwoom", alias: "주계좌", disabled: false }]);
      useKeyPresenceStore.getState().setOwner(keyId, "owned");
      useKeyPresenceStore.getState().receiveEvent({ type: "key", key: keyId, view: { type: "blocked", reason: "token_rejected", sinceMs: Date.now() } });
    });

    expect(await screen.findByRole("heading", { name: "증권사가 앱키·시크릿을 받지 않았습니다" })).toBeTruthy();
    const stages = screen.getByRole("list", { name: "연결 단계" }).querySelectorAll("li");
    expect(stages[1]!.getAttribute("data-stage-state")).toBe("fail");
    fireEvent.click(screen.getByRole("button", { name: "키 다시 넣기" }));

    vault.deliver({ type: "changed", reason: "key_saved", status: { keys: 1, brokers: ["kiwoom"], connected: false } });
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    act(() => {
      useKeyPresenceStore.getState().receiveEvent({ type: "key", key: keyId, view: { type: "ready" } });
    });

    expect(await screen.findByRole("button", { name: "완료" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "증권사가 앱키·시크릿을 받지 않았습니다" })).toBeNull();

    client.clear();
  } finally {
    useKeyPresenceStore.getState().setEngine("off");
    cleanupMetas();
  }
});

test("완료 화면의 다른 기기에서도 쓰기는 금고를 비밀번호 창으로 바꿔 올리고, 대기 중 접으면 비밀번호 창을 취소한다", async () => {
  const cleanupMetas = installVaultMetas();
  const keyId = "C".repeat(43);
  useKeyPresenceStore.getState().setEngine("off");
  try {
    const api = stubFetch(({ pathname, method }) => {
      if (pathname === "/v1/session") return { body: { provider: "google", createdAt: 1, account: "user-pub-1" } };
      if (pathname === "/v1/vault-blob" && method === "PUT") return { status: 200, body: SAMPLE_VIEW(1) };
      return { body: {} };
    });

    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    const stored = { keys: 1, brokers: ["kiwoom" as const], connected: true };
    vault.deliver({ type: "ready", status: stored });
    act(() => {
      useKeyPresenceStore.getState().setEngine("ready");
      useKeyPresenceStore.getState().receiveKeys([{ id: keyId, broker: "kiwoom", alias: "주계좌", disabled: false }]);
      useKeyPresenceStore.getState().setOwner(keyId, "owned");
      useKeyPresenceStore.getState().receiveEvent({ type: "key", key: keyId, view: { type: "ready" } });
    });

    const toggle = await screen.findByRole("button", { name: "다른 기기에서도 쓰기" });
    expect(screen.queryByTestId("vault-sync")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(vault.sent.at(-1)).toMatchObject({ type: "view", view: "sync" });

    const upload = await screen.findByRole("button", { name: "서버에 저장" });
    await waitFor(() => expect((upload as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(upload);
    await waitFor(() => expect(vault.sent.some((m) => m.type === "sync_seal")).toBe(true));
    fireEvent.click(toggle);
    expect(screen.queryByTestId("vault-sync")).toBeNull();
    expect(vault.sent.at(-1)).toMatchObject({ type: "view", view: "list" });

    fireEvent.click(toggle);
    const again = await screen.findByRole("button", { name: "서버에 저장" });
    await waitFor(() => expect((again as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(again);
    await waitFor(() => expect(vault.sent.filter((m) => m.type === "sync_seal")).toHaveLength(2));
    vault.deliver({ type: "sync_sealed", id: vault.sent.at(-1)!.id, blob: SAMPLE_BLOB(1), status: stored });
    await waitFor(() => expect(screen.getByTestId("vault-sync-status").textContent).toBe("저장됨 · v1"));
    expect(api.callsTo("PUT", "/v1/vault-blob")).toHaveLength(1);
    client.clear();
  } finally {
    useKeyPresenceStore.getState().setEngine("off");
    cleanupMetas();
  }
});

test("비밀번호 오입력·취소 시 GET /v1/vault-blob을 재요청하지 않으며, 초기화 409 재시도는 최신 버전을 쓰고 오류를 모달 안에 표시한다", async () => {
  const cleanupMetas = installVaultMetas();
  try {
    const deleteVersions: number[] = [];
    let deleteAttempt = 0;
    const api = stubFetch(({ pathname, method, rawBody }) => {
      if (pathname === "/v1/vault-blob" && method === "GET") return { status: 200, body: SAMPLE_VIEW(2) };
      if (pathname === "/v1/vault-blob" && method === "DELETE") {
        deleteVersions.push((JSON.parse(rawBody ?? "{}") as { readVersion: number }).readVersion);
        deleteAttempt += 1;
        if (deleteAttempt <= 2) return { status: 409, body: { code: "version_conflict", latest: SAMPLE_VIEW(5) } };
        return { status: 204, body: "" };
      }
      return { body: {} };
    });

    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });

    fireEvent.click(await screen.findByRole("button", { name: /^키움증권/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByRole("group", { name: "이 PC에서 직접 연결하는 IP" })).toBeTruthy();
    fireEvent.click(screen.getByLabelText("포털에 이 IP를 등록했습니다"));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    expect(await screen.findByText("동기화한 금고가 있습니다")).toBeTruthy();
    expect(api.callsTo("GET", "/v1/vault-blob")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "비밀번호로 되살리기" }));
    await waitFor(() => expect(vault.sent.some((m) => m.type === "sync_open")).toBe(true));
    vault.deliver({ type: "failed", id: vault.sent.at(-1)!.id, code: "wrong_password", status: { keys: 0, brokers: [], connected: false } });

    expect(await screen.findByText(/동기화 비밀번호가 맞지 않습니다/)).toBeTruthy();
    expect(screen.getByText("동기화한 금고가 있습니다")).toBeTruthy();
    expect(api.callsTo("GET", "/v1/vault-blob")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "비밀번호로 되살리기" }));
    await waitFor(() => expect(vault.sent.filter((m) => m.type === "sync_open")).toHaveLength(2));
    vault.deliver({ type: "failed", id: vault.sent.at(-1)!.id, code: "reset_requested", status: { keys: 0, brokers: [], connected: false } });

    const resetModal = await screen.findByRole("alertdialog", { name: "서버 저장을 초기화할까요?" });
    fireEvent.click(within(resetModal).getByRole("button", { name: "초기화" }));
    await waitFor(() => expect(resetModal.textContent).toContain("다른 기기가 막 올려서 지우지 못했습니다"));
    expect(deleteVersions).toEqual([2, 5]);

    fireEvent.click(within(resetModal).getByRole("button", { name: "초기화" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(deleteVersions).toEqual([2, 5, 5]);

    client.clear();
  } finally {
    cleanupMetas();
  }
});

test("되살리기 성공 뒤에는 키 입력으로 돌아갔다 와도 완료할 수 있고, 완료 시 계정 진행 기록을 지운다", async () => {
  const cleanupMetas = installVaultMetas();
  const keyId = "D".repeat(43);
  useKeyPresenceStore.getState().setEngine("off");
  try {
    stubFetch(({ pathname, method }) => {
      if (pathname === "/v1/vault-blob" && method === "GET") return { status: 200, body: SAMPLE_VIEW(2) };
      return { body: {} };
    });

    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });

    fireEvent.click(await screen.findByRole("button", { name: /^키움증권/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByRole("group", { name: "이 PC에서 직접 연결하는 IP" })).toBeTruthy();
    fireEvent.click(screen.getByLabelText("포털에 이 IP를 등록했습니다"));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    expect(await screen.findByText("동기화한 금고가 있습니다")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "비밀번호로 되살리기" }));
    await waitFor(() => expect(vault.sent.some((m) => m.type === "sync_open")).toBe(true));
    vault.deliver({ type: "result", id: vault.sent.at(-1)!.id, status: { keys: 1, brokers: ["kiwoom"], connected: false } });

    expect(await screen.findByRole("list", { name: "연결 단계" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    expect(screen.queryByRole("list", { name: "연결 단계" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    act(() => {
      useKeyPresenceStore.getState().setEngine("ready");
      useKeyPresenceStore.getState().receiveKeys([{ id: keyId, broker: "kiwoom", alias: "주계좌", disabled: false }]);
      useKeyPresenceStore.getState().setOwner(keyId, "owned");
      useKeyPresenceStore.getState().receiveEvent({ type: "key", key: keyId, view: { type: "ready" } });
    });

    fireEvent.click(await screen.findByRole("button", { name: "완료" }));
    expect(readWizardProgress("user-pub-1")).toEqual({ broker: null, ipConfirmedAt: null });
    client.clear();
  } finally {
    useKeyPresenceStore.getState().setEngine("off");
    cleanupMetas();
  }
});

test("SyncResetDialog에서 Escape를 누르면 부모 PublicSystemSettings가 아니라 SyncResetDialog만 닫힌다", () => {
  stubFetch(() => ({ body: {} }));
  useSelectionStore.setState({ dialog: { kind: "system-settings", place: { at: "menu", menu: "account" } } });
  function Host() {
    const [resetOpen, setResetOpen] = useState(true);
    return (
      <>
        <PublicSystemSettings place={{ at: "menu", menu: "account" }} />
        <SyncResetDialog open={resetOpen} busy={false} error="오류 테스트" onCancel={() => setResetOpen(false)} onConfirm={() => {}} />
      </>
    );
  }
  const { client } = renderWithProviders(<Host />);

  const resetDialog = screen.getByRole("alertdialog", { name: "서버 저장을 초기화할까요?" });
  expect(resetDialog.textContent).toContain("오류 테스트");
  fireEvent.keyDown(resetDialog, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(useSelectionStore.getState().dialog).toEqual({ kind: "system-settings", place: { at: "menu", menu: "account" } });
  expect(screen.getByRole("dialog", { name: "시스템 설정" })).toBeTruthy();
  client.clear();
});

test("useWizardOpening은 공개 데스크톱 로그인 복귀에서 홈 콜백을 부르고, 모바일 공개는 아무것도 안 하며, 로컬 모드는 마법사를 연다", () => {
  const signedIn = useAccountStore.getState().status;
  const onHome = vi.fn();
  function Probe({ desktop }: { desktop: boolean }) {
    useWizardOpening(signedIn, { desktop, onHome });
    return null;
  }

  useWizardStore.getState().hide();
  sessionStorage.setItem("vv.login-started", "1");
  useServerModeStore.setState({ kind: "public" });
  const pubDesktop = renderWithProviders(<Probe desktop={true} />);
  expect(useWizardStore.getState().open).toBe(false);
  expect(onHome).toHaveBeenCalledTimes(1);
  expect(sessionStorage.getItem("vv.login-started")).toBeNull();
  pubDesktop.unmount();
  pubDesktop.client.clear();

  onHome.mockClear();
  useWizardStore.getState().hide();
  sessionStorage.setItem("vv.login-started", "1");
  useServerModeStore.setState({ kind: "public" });
  const pubMobile = renderWithProviders(<Probe desktop={false} />);
  expect(useWizardStore.getState().open).toBe(false);
  expect(onHome).not.toHaveBeenCalled();
  expect(sessionStorage.getItem("vv.login-started")).toBeNull();
  pubMobile.unmount();
  pubMobile.client.clear();

  onHome.mockClear();
  useWizardStore.getState().hide();
  sessionStorage.setItem("vv.login-started", "1");
  useServerModeStore.setState({ kind: "local" });
  const local = renderWithProviders(<Probe desktop={true} />);
  expect(useWizardStore.getState().open).toBe(true);
  expect(onHome).not.toHaveBeenCalled();
  expect(sessionStorage.getItem("vv.login-started")).toBeNull();
  local.unmount();
  local.client.clear();
});

test("직결 meta가 켜져 있으면 키움 준비 단계에서 게이트웨이 출구 IP를 묻지 않고 이 PC IP 칸만 보인다", async () => {
  const cleanupMetas = installVaultMetas();
  const direct = document.createElement("meta");
  direct.name = "tikk-direct";
  direct.content = "on";
  document.head.append(direct);
  try {
    const api = stubFetch(({ pathname }) => {
      if (pathname === "/v1/gateway-egress") return { body: { ips: ["203.0.113.24"], assignment: "register_all" } };
      if (pathname === "/v1/vault-blob") return { status: 404, body: { code: "not_found" } };
      return { body: {} };
    });
    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });
    fireEvent.click(await screen.findByRole("button", { name: /^키움증권/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByRole("group", { name: "이 PC에서 직접 연결하는 IP" })).toBeTruthy();
    expect(screen.queryByText("203.0.113.24")).toBeNull();
    expect(screen.queryByRole("button", { name: "IP 다시 불러오기" })).toBeNull();
    expect(document.body.textContent).not.toContain("게이트웨이 출구");
    expect(api.callsTo("GET", "/v1/gateway-egress")).toHaveLength(0);
    client.clear();
  } finally {
    direct.remove();
    cleanupMetas();
  }
});

test("직결 모드 마법사는 gw 입장권과 connect 명령을 보내지 않고 엔진 사건과 키 주인 상태로 결과를 보인다", async () => {
  const cleanupMetas = installVaultMetas();
  const direct = document.createElement("meta");
  direct.name = "tikk-direct";
  direct.content = "on";
  document.head.append(direct);
  const reconnect = vi.fn();
  const takeover = vi.fn();
  const retry = vi.fn();
  installDirectControls({ reconnect, takeover, retry, keepOff: vi.fn(), resume: vi.fn(), checkIp: async () => null, clearKeys: async () => undefined });
  const keyId = "B".repeat(43);
  useKeyPresenceStore.getState().setEngine("off");
  try {
    const api = stubFetch(({ pathname }) => {
      if (pathname === "/v1/vault-blob") return { status: 404, body: { code: "not_found" } };
      return { body: {} };
    });
    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });

    fireEvent.click(await screen.findByRole("button", { name: /^키움증권/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    fireEvent.click(screen.getByLabelText("포털에 이 IP를 등록했습니다"));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    vault.deliver({ type: "changed", reason: "key_saved", status: { keys: 1, brokers: ["kiwoom"], connected: false } });
    fireEvent.click(screen.getByRole("button", { name: "다음" }));

    expect(screen.queryByRole("button", { name: "주문 서버에 연결" })).toBeNull();
    expect(document.body.textContent).not.toContain("게이트웨이");

    act(() => {
      useKeyPresenceStore.getState().setEngine("ready");
      useKeyPresenceStore.getState().receiveKeys([{ id: keyId, broker: "kiwoom", alias: "주계좌", disabled: false }]);
      useKeyPresenceStore.getState().setOwner(keyId, "elsewhere", { place: "app", sinceMs: Date.now() });
    });
    expect(await screen.findByRole("heading", { name: "이 키를 다른 곳에서 쓰고 있습니다" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "이 기기로 가져오기" }));
    expect(takeover).toHaveBeenCalledWith(keyId);

    act(() => {
      useKeyPresenceStore.getState().setOwner(keyId, "owned");
      useKeyPresenceStore.getState().receiveEvent({ type: "key", key: keyId, view: { type: "ready" } });
      useKeyPresenceStore.getState().receiveEvent({ type: "key_account", key: keyId, account: "5000000100" });
    });
    expect(await screen.findByRole("button", { name: "완료" })).toBeTruthy();
    const connected = screen.getByRole("list", { name: "연결한 계좌" });
    expect(connected.textContent).toContain("주계좌");
    expect(connected.textContent).toContain("****-**01");
    expect(document.body.textContent).toContain("실시간 198종목 · 시세와 잔고를 이 브라우저에서 받습니다.");
    expect(document.body.textContent).not.toContain("5000000100");
    expect(document.body.textContent).not.toContain("게이트웨이");
    expect(vault.sent.filter((m) => m.type === "connect")).toEqual([]);
    expect(api.callsTo("POST", "/v1/tickets")).toHaveLength(0);
    expect(api.callsTo("GET", "/v1/gateway-egress")).toHaveLength(0);
    client.clear();
  } finally {
    installDirectControls(null);
    useKeyPresenceStore.getState().setEngine("off");
    direct.remove();
    cleanupMetas();
  }
});

test("직결 모드에서 한투를 고르면 준비 단계에 게이트웨이 문구·출구 IP 요청이 없고 이 PC IP 칸만 보인다", async () => {
  const cleanupMetas = installVaultMetas();
  const direct = document.createElement("meta");
  direct.name = "tikk-direct";
  direct.content = "on";
  document.head.append(direct);
  try {
    const api = stubFetch(({ pathname }) => {
      if (pathname === "/v1/vault-blob") return { status: 404, body: { code: "not_found" } };
      return { body: {} };
    });
    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });
    fireEvent.click(await screen.findByRole("button", { name: /^한국투자증권/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByRole("group", { name: "이 PC에서 직접 연결하는 IP" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("게이트웨이");
    expect(screen.queryByRole("button", { name: "IP 다시 불러오기" })).toBeNull();
    expect(api.callsTo("GET", "/v1/gateway-egress")).toHaveLength(0);
    client.clear();
  } finally {
    direct.remove();
    cleanupMetas();
  }
});

test("직결 모드에서 저장된 한투 키로 마법사를 다시 열면 증권사를 키에서 따라 완료 단추가 보인다", async () => {
  const cleanupMetas = installVaultMetas();
  const direct = document.createElement("meta");
  direct.name = "tikk-direct";
  direct.content = "on";
  document.head.append(direct);
  useKeyPresenceStore.getState().setEngine("off");
  try {
    stubFetch(({ pathname }) => {
      if (pathname === "/v1/vault-blob") return { status: 404, body: { code: "not_found" } };
      return { body: {} };
    });
    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: 1, brokers: [], connected: false } });
    act(() => {
      useKeyPresenceStore.getState().setEngine("ready");
      useKeyPresenceStore.getState().receiveKeys([], [{ id: "K".repeat(43), broker: "kis", brokerAccount: null, alias: "한투" }]);
    });
    if (screen.queryByRole("button", { name: "완료" }) === null) fireEvent.click(await screen.findByRole("button", { name: "다음" }));
    expect(await screen.findByRole("button", { name: "완료" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("게이트웨이");
    client.clear();
  } finally {
    useKeyPresenceStore.getState().setEngine("off");
    direct.remove();
    cleanupMetas();
  }
});

test.each([
  { name: "한투만 있으면 실시간 종목 수를 적지 않는다", brokers: ["kis"] as const, summary: "잔고를 이 앱에서 받습니다.", seats: null },
  { name: "키움과 한투가 하나씩이면 키움 종목 수만 센다", brokers: ["kiwoom", "kis"] as const, summary: "실시간 198종목 · 시세와 잔고를 이 앱에서 받습니다.", seats: "198" },
])("데스크톱 앱 완료 화면은 $name", async ({ brokers, summary, seats }) => {
  const cleanupMetas = installVaultMetas();
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true, writable: true });
  useKeyPresenceStore.getState().setEngine("off");
  try {
    stubFetch(({ pathname }) => (pathname === "/v1/vault-blob" ? { status: 404, body: { code: "not_found" } } : { body: {} }));
    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);
    vault.deliver({ type: "ready", status: { keys: brokers.length, brokers: [...brokers], connected: true } });
    act(() => {
      const presence = useKeyPresenceStore.getState();
      const keys = brokers.map((broker, index) => ({ id: String(index).repeat(43), broker, alias: broker, disabled: false }));
      presence.setEngine("ready");
      presence.receiveKeys(keys);
      for (const { id } of keys) {
        presence.setOwner(id, "owned");
        presence.receiveEvent({ type: "key", key: id, view: { type: "ready" } });
      }
    });
    const connected = await screen.findByRole("list", { name: "연결한 계좌" });
    expect(connected.querySelectorAll("li")).toHaveLength(brokers.length);
    expect(connected.nextElementSibling?.textContent).toBe(summary);
    expect(document.body.textContent?.match(/실시간 (\d+)종목/)?.[1] ?? null).toBe(seats);
    client.clear();
  } finally {
    useKeyPresenceStore.getState().setEngine("off");
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    cleanupMetas();
  }
});

function stubRestorableVault() {
  stubFetch(({ pathname, method }) => {
    if (pathname === "/v1/vault-blob" && method === "GET") return { status: 200, body: SAMPLE_VIEW(2) };
    return { body: {} };
  });
}

async function chooseKiwoomThenRestore(vault: ReturnType<typeof attachFakeVault>) {
  vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });
  fireEvent.click(await screen.findByRole("button", { name: /^키움증권/ }));
  fireEvent.click(screen.getByRole("button", { name: "다음" }));
  fireEvent.click(await screen.findByLabelText("포털에 이 IP를 등록했습니다"));
  fireEvent.click(screen.getByRole("button", { name: "다음" }));
  fireEvent.click(await screen.findByRole("button", { name: "비밀번호로 되살리기" }));
  await waitFor(() => expect(vault.sent.some((m) => m.type === "sync_open")).toBe(true));
  vault.deliver({ type: "result", id: vault.sent.findLast((m) => m.type === "sync_open")!.id, status: { keys: 1, brokers: [], connected: false } });
}

function receiveKisAppOnlyKey() {
  act(() => {
    useKeyPresenceStore.getState().setEngine("ready");
    useKeyPresenceStore.getState().receiveKeys([], [{ id: "K".repeat(43), broker: "kis", brokerAccount: null, alias: "한투" }]);
  });
}

test("직결 모드에서 키움을 고른 뒤 한투만 든 동기화 금고를 되살리면 한투로 완료까지 간다", async () => {
  const cleanupMetas = installVaultMetas();
  useKeyPresenceStore.getState().setEngine("off");
  try {
    stubRestorableVault();
    const { client } = renderWithProviders(<PublicSetupWizard />);
    await chooseKiwoomThenRestore(attachFakeVault(document.querySelector("iframe")!));
    receiveKisAppOnlyKey();

    expect(await screen.findByRole("button", { name: "완료" })).toBeTruthy();
    expect(screen.getByText("한국투자에 연결했습니다")).toBeTruthy();
    client.clear();
  } finally {
    useKeyPresenceStore.getState().setEngine("off");
    cleanupMetas();
  }
});

test.each([null, "kiwoom" as const])("직결 모드에서 한투 키만 있으면 저장된 진행의 증권사가 %s여도 재진입이 한투로 완료된다", async (stored) => {
  const cleanupMetas = installVaultMetas();
  writeWizardProgress("user-pub-1", { broker: stored, ipConfirmedAt: 1 });
  useKeyPresenceStore.getState().setEngine("off");
  try {
    stubRestorableVault();
    const { client } = renderWithProviders(<PublicSetupWizard />);
    attachFakeVault(document.querySelector("iframe")!).deliver({ type: "ready", status: { keys: 1, brokers: [], connected: false } });
    receiveKisAppOnlyKey();

    expect(await screen.findByRole("button", { name: "완료" })).toBeTruthy();
    expect(screen.getByText("한국투자에 연결했습니다")).toBeTruthy();
    client.clear();
  } finally {
    useKeyPresenceStore.getState().setEngine("off");
    cleanupMetas();
  }
});

test("금고가 unavailable을 보내면 VAULT_UNAVAILABLE_TEXT 경고를 표시하고 ready가 오면 사라진다", () => {
  const cleanupMetas = installVaultMetas();
  try {
    stubFetch(() => ({ body: {} }));
    const { client } = renderWithProviders(<PublicSetupWizard />);
    const vault = attachFakeVault(document.querySelector("iframe")!);

    expect(screen.queryByRole("alert")).toBeNull();
    vault.deliver({ type: "unavailable" });
    expect(screen.getByRole("alert").textContent).toBe(VAULT_UNAVAILABLE_TEXT);

    vault.deliver({ type: "ready", status: { keys: 0, brokers: [], connected: false } });
    expect(screen.queryByRole("alert")).toBeNull();
    client.clear();
  } finally {
    cleanupMetas();
  }
});

test("금고 초기화 시간이 초과되면 VAULT_UNAVAILABLE_TEXT 경고를 표시한다", () => {
  const cleanupMetas = installVaultMetas();
  vi.useFakeTimers();
  try {
    stubFetch(() => ({ body: {} }));
    const { client } = renderWithProviders(<PublicSetupWizard />);

    expect(screen.queryByRole("alert")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(VAULT_READY_TIMEOUT_MS + 1);
    });
    expect(screen.getByRole("alert").textContent).toBe(VAULT_UNAVAILABLE_TEXT);
    client.clear();
  } finally {
    vi.useRealTimers();
    cleanupMetas();
  }
});
